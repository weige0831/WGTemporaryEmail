package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// shutdownGrace is how long connections in flight get to finish when the
// server is told to stop. It fits the ten seconds a container is given
// before it is killed, with room for the daily counters to be written on
// the way out; a message not through by then is sent again.
const shutdownGrace = 8 * time.Second

func main() {
	log.Println("Tempmail Server MX Server starting...")

	// Get config path from environment or use default
	configPath := os.Getenv("CONFIG_PATH")
	if configPath == "" {
		configPath = "/config/config.yaml"
		// For local development, check if file exists
		if _, err := os.Stat(configPath); os.IsNotExist(err) {
			// Try relative path
			configPath = filepath.Join("..", "config.yaml")
		}
	}

	log.Printf("Loading configuration from: %s", configPath)
	cfg, err := LoadConfig(configPath)
	if err != nil {
		// A parser quoting a line back, or a driver naming the URL, would
		// put the database password into the log.
		log.Fatalf("Failed to load configuration: %s", hideSecrets(err.Error()))
	}
	SetCurrentConfig(cfg)

	log.Printf("Configuration loaded:")
	log.Printf("  Domains: %v", cfg.Domains)
	log.Printf("  MX Port: %d", cfg.Server.MXPort)
	log.Printf("  Hostname: %s", cfg.Server.Hostname)
	log.Printf("  Max message size: %d MB", cfg.Server.MaxMsgSizeMB)
	log.Printf("  Validation - DKIM: %v, SPF: %v, DMARC: %v",
		cfg.Validation.CheckDKIM, cfg.Validation.CheckSPF, cfg.Validation.CheckDMARC)

	// A copied example config usually still carries the placeholder password;
	// refusing to start is friendlier than running with a known credential.
	if strings.Contains(cfg.Database.URL, "CHANGE_THIS") ||
		strings.Contains(cfg.Database.URL, "change_this") {
		log.Fatalf("Database password is still the example placeholder - set a real one in config.yaml / .env")
	}

	// Connect to database
	db, err := NewDB(cfg.Database.URL, cfg.Database.PoolSize)
	if err != nil {
		log.Fatalf("Failed to connect to database: %s", hideSecrets(err.Error()))
	}
	defer db.Close()
	log.Println("Database connection established")

	// Create SMTP server
	server, err := NewSMTPServer(cfg, db)
	if err != nil {
		log.Fatalf("Failed to create SMTP server: %v", err)
	}

	// Start server in a goroutine
	errChan := make(chan error, 1)
	go func() {
		if err := server.Start(); err != nil {
			errChan <- err
		}
	}()

	// Watch config.yaml for hot-reloaded changes (e.g. domains from the admin panel)
	go watchConfig(configPath, hashFile(configPath), server.ReloadTLS)

	// Keep the in-memory set of the short-domain module's active domains in
	// step with the database. Regular delivery does not depend on it: while
	// the set is empty (or the module's tables do not exist yet) every
	// recipient takes the config-based path.
	go db.WatchShortDomains()

	// Wait for interrupt signal
	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, os.Interrupt, syscall.SIGTERM)

	log.Println("Tempmail Server MX Server is ready to receive emails")

	select {
	case err := <-errChan:
		log.Printf("Server error: %v", err)
		// Not log.Fatalf: the daily counters are flushed on the way out.
		_ = db.Close()
		os.Exit(1)
	case sig := <-sigChan:
		// Let the messages being received finish. Closing outright dropped
		// them midway, and the sender had to send them again.
		log.Printf("Received signal %v, shutting down gracefully...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), shutdownGrace)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			log.Printf("Connections still busy after %v: %v", shutdownGrace, err)
		}
	}

	log.Println("Tempmail Server MX Server stopped")
}
