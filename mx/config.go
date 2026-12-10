package main

import (
	"fmt"
	"log"
	"os"
	"regexp"
	"strings"
	"sync/atomic"

	"gopkg.in/yaml.v3"
)

// currentConfig holds the most recently loaded config. New SMTP sessions
// read it so config.yaml changes (e.g. domains added via the admin panel)
// take effect without a restart.
var currentConfig atomic.Value // stores *Config

// SetCurrentConfig stores a freshly loaded config for hot reload.
func SetCurrentConfig(cfg *Config) {
	currentConfig.Store(cfg)
}

// GetCurrentConfig returns the latest loaded config, or nil if none is set.
func GetCurrentConfig() *Config {
	v := currentConfig.Load()
	if v == nil {
		return nil
	}
	cfg, ok := v.(*Config)
	if !ok || cfg == nil {
		return nil
	}
	return cfg
}

// ServerConfig groups the [server] section. A named type (rather than an
// anonymous struct) keeps the struct literals in tests stable when a field is
// added.
type ServerConfig struct {
	APIPort      int    `yaml:"api_port"`
	MXPort       int    `yaml:"mx_port"`
	MaxMsgSizeMB int    `yaml:"max_message_size_mb"`
	Hostname     string `yaml:"hostname"`
	// Concurrency and abuse limits. 0 values fall back to the defaults below,
	// except the three pointer fields where a present 0 means "no limit".
	MaxConnections int `yaml:"max_connections"`
	// Per source IP, per hour. Absent -> 300. Present and 0 (or negative) ->
	// unlimited, which is what an operator running a high-volume sink wants.
	MaxMessagesPerHourIP *int `yaml:"max_messages_per_hour_per_ip"`
	// Per message. Absent -> 100. Present and 0 -> unlimited.
	MaxMIMEParts *int `yaml:"max_mime_parts"`
	// Connections at once, per source address. Absent or 0 -> no limit.
	// Only for a listener that sees the client addresses: behind a port
	// forwarder that does not pass them on (see the PROXY protocol) every
	// client has the same address, and a limit would apply to all of them.
	MaxConnectionsPerIP *int `yaml:"max_connections_per_ip"`
	// How long one connection may last in all, in seconds. Absent -> 1800.
	// Present and 0 (or negative) -> no limit. The idle time follows every
	// byte, so without it a connection that sent one byte now and then
	// never ended.
	MaxSessionSeconds *int `yaml:"max_session_seconds"`
}

// Config holds the MX server configuration loaded from YAML
type Config struct {
	Domains []string `yaml:"domains"`

	Database struct {
		URL      string `yaml:"url"`
		PoolSize int    `yaml:"pool_size"`
	} `yaml:"database"`

	Server ServerConfig `yaml:"server"`

	TLS struct {
		Enabled  bool   `yaml:"enabled"`
		CertFile string `yaml:"cert_file"`
		KeyFile  string `yaml:"key_file"`
	} `yaml:"tls"`

	Tempmail struct {
		AddressLifetimeHours int    `yaml:"address_lifetime_hours"`
		MaxEmailsPerAddress  int    `yaml:"max_emails_per_address"`
		MaxStorageMB         int    `yaml:"max_storage_mb"`
		CleanupIntervalHours int    `yaml:"cleanup_interval_hours"`
		AddressFormat        string `yaml:"address_format"`
	} `yaml:"tempmail"`

	Validation struct {
		CheckDKIM    bool `yaml:"check_dkim"`
		CheckSPF     bool `yaml:"check_spf"`
		CheckDMARC   bool `yaml:"check_dmarc"`
		StoreResults bool `yaml:"store_results"`
	} `yaml:"validation"`

	Logging struct {
		Level  string `yaml:"level"`
		Format string `yaml:"format"`
	} `yaml:"logging"`
}

// LoadConfig loads configuration from YAML file
func LoadConfig(configPath string) (*Config, error) {
	// Read YAML file
	data, err := os.ReadFile(configPath)
	if err != nil {
		return nil, fmt.Errorf("failed to read config file: %w", err)
	}

	// Parse YAML
	var cfg Config
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("failed to parse config file: %w", err)
	}

	// Validate required fields
	if cfg.Database.URL == "" {
		return nil, fmt.Errorf("database.url is required")
	}

	if len(cfg.Domains) == 0 {
		// A brand-new instance legitimately starts without domains (the first-run
		// wizard or the admin panel adds them). Keep running and reject every
		// recipient until then, instead of refusing to start.
		log.Printf("WARNING: no domains configured yet - the MX will refuse all recipients until one is added")
	}

	// Set defaults
	if cfg.Server.MXPort == 0 {
		cfg.Server.MXPort = 25
	}
	if cfg.Server.Hostname == "" {
		cfg.Server.Hostname = "mail.tempmail.local"
	}
	if cfg.Server.MaxMsgSizeMB == 0 {
		cfg.Server.MaxMsgSizeMB = 10
	}
	if cfg.Database.PoolSize == 0 {
		cfg.Database.PoolSize = 10
	}
	if cfg.Tempmail.MaxEmailsPerAddress == 0 {
		cfg.Tempmail.MaxEmailsPerAddress = 100
	}

	// A negative number is a typo, not a setting. Zero already means "the
	// default" for these, and for the message size a negative one would
	// switch the limit off altogether: the library and GetMaxMessageSize
	// take nothing above zero as a limit. (max_messages_per_hour_per_ip and
	// max_mime_parts are pointers on purpose: there a negative does mean
	// "unlimited".)
	for _, setting := range []struct {
		name  string
		value int
	}{
		{"server.mx_port", cfg.Server.MXPort},
		{"server.max_message_size_mb", cfg.Server.MaxMsgSizeMB},
		{"server.max_connections", cfg.Server.MaxConnections},
		{"database.pool_size", cfg.Database.PoolSize},
		{"tempmail.max_emails_per_address", cfg.Tempmail.MaxEmailsPerAddress},
		{"tempmail.max_storage_mb", cfg.Tempmail.MaxStorageMB},
	} {
		if setting.value < 0 {
			return nil, fmt.Errorf("%s must not be negative (got %d)", setting.name, setting.value)
		}
	}

	// Set TLS defaults
	if cfg.TLS.CertFile == "" {
		cfg.TLS.CertFile = "/config/certs/cert.pem"
	}
	if cfg.TLS.KeyFile == "" {
		cfg.TLS.KeyFile = "/config/certs/key.pem"
	}

	return &cfg, nil
}

// GetMaxMessageSize returns max message size in bytes
func (c *Config) GetMaxMessageSize() int64 {
	return int64(c.Server.MaxMsgSizeMB) * 1024 * 1024
}

// DomainSet holds the accepted recipient domains: exact names plus wildcard
// entries ("*.example.com"), which accept any sub-domain at any depth.
type DomainSet struct {
	exact     map[string]bool
	wildcards []string
}

// GetDomainSet builds the lookup structure used on every RCPT.
//
// Entries are trimmed and lowercased so a hand-edited config ("Example.com ",
// "Example.COM") still matches incoming RCPT domains, which are lowercased
// before the lookup.
func (c *Config) GetDomainSet() *DomainSet {
	set := &DomainSet{exact: make(map[string]bool)}
	for _, domain := range c.Domains {
		normalized := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(domain)), ".")
		if normalized == "" {
			continue
		}
		if strings.HasPrefix(normalized, "*.") {
			if base := strings.TrimPrefix(normalized, "*."); base != "" {
				set.wildcards = append(set.wildcards, base)
			}
			continue
		}
		set.exact[normalized] = true
	}
	return set
}

// Contains reports whether a recipient domain is accepted.
func (d *DomainSet) Contains(domain string) bool {
	if d == nil {
		return false
	}
	domain = strings.ToLower(strings.TrimSuffix(strings.TrimSpace(domain), "."))
	if domain == "" {
		return false
	}
	if d.exact[domain] {
		return true
	}
	for _, base := range d.wildcards {
		// At least one label in front of the base: *.jsip.us covers
		// "abc.jsip.us" but not "jsip.us" itself.
		if strings.HasSuffix(domain, "."+base) && len(domain) > len(base)+1 {
			return true
		}
	}
	return false
}

// GetMaxConnections caps concurrent SMTP connections (0 -> default 200).
// Without a cap a single host can hold thousands of idle sessions open.
func (c *Config) GetMaxConnections() int {
	if c.Server.MaxConnections > 0 {
		return c.Server.MaxConnections
	}
	return 200
}

// GetMaxMessagesPerHourIP caps accepted messages per source IP per hour.
//
// The key is absent -> 300 (a defensive default). The key is present and 0 or
// negative -> no limit, so an operator can switch the flood guard off without
// patching the binary (a mail sink fed by a large sender pool needs this).
func (c *Config) GetMaxMessagesPerHourIP() int {
	if c.Server.MaxMessagesPerHourIP == nil {
		return 300
	}
	return *c.Server.MaxMessagesPerHourIP
}

// GetMaxConnectionsPerIP caps the connections one source address may have
// open at once. Absent, 0 or negative -> no limit.
func (c *Config) GetMaxConnectionsPerIP() int {
	if c.Server.MaxConnectionsPerIP == nil || *c.Server.MaxConnectionsPerIP < 0 {
		return 0
	}
	return *c.Server.MaxConnectionsPerIP
}

// GetMaxMIMEParts caps the number of MIME parts parsed from one message.
// Absent -> 100; present and 0 -> unlimited.
func (c *Config) GetMaxMIMEParts() int {
	if c.Server.MaxMIMEParts == nil {
		return 100
	}
	return *c.Server.MaxMIMEParts
}

// GetMaxSessionSeconds is how long one connection may last, in seconds.
// Absent -> 1800; present and 0 or negative -> no limit.
func (c *Config) GetMaxSessionSeconds() int {
	if c.Server.MaxSessionSeconds == nil {
		return 1800
	}
	return *c.Server.MaxSessionSeconds
}

// hideSecrets masks the password of the database wherever a connection
// error or a line a YAML parser quotes back may carry it: before the host of
// a URL (up to the last @, whatever the password holds), or as a password=
// parameter (with or without blanks around the =).
var secretsInMessage = []struct {
	pattern     *regexp.Regexp
	replacement string
}{
	{regexp.MustCompile(`(?i)(://)[^\s]*@`), "${1}***@"},
	{regexp.MustCompile(`(?i)(password\s*=\s*)[^\s&;]*`), "${1}***"},
	// A line a YAML parser quotes back, naming what it could not read: the
	// value may be the password, put under a key of another type.
	{regexp.MustCompile("(!![a-z0-9]+\\s+`)[^`]*`"), "${1}***`"},
}

func hideSecrets(message string) string {
	for _, secret := range secretsInMessage {
		message = secret.pattern.ReplaceAllString(message, secret.replacement)
	}
	return message
}
