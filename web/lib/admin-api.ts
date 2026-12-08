// 管理面板 API 客户端：统一携带 Bearer 令牌，401 时清除本地令牌
// 错误文案走 i18n（translate），避免 16 种语言的面板里混入固定中文。

import { currentLang, translate } from '@/lib/i18n'
import { formatBytes } from '@/lib/utils'

export const API_URL = process.env.NEXT_PUBLIC_API_URL || ''

export class ApiError extends Error {
  status: number
  // What the server said, as it said it (when it said it in a string) - also
  // where the message shown is not that: a page that can tell one answer of
  // the server from another reads it here.
  said?: string
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const TOKEN_KEY = 'tempmail_admin_token'

// Where storage is refused (a private mode that allows none) there is no
// token to send; thrown as it was, it was a TypeError on the way to every
// request, which no page showed.
export function getAdminToken(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return localStorage.getItem(TOKEN_KEY)
  } catch (e) {
    console.error('Failed to read the admin token', e)
    return null
  }
}

export function setAdminToken(token: string) {
  try {
    localStorage.setItem(TOKEN_KEY, token)
  } catch (e) {
    console.error('Failed to keep the admin token', e)
  }
}

export function clearAdminToken() {
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch (e) {
    console.error('Failed to remove the admin token', e)
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getAdminToken()
  let res: Response
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    })
  } catch (e) {
    // Not arrived, or no answer: the network is down or the API is. An
    // ApiError as for any other failure, which every page shows - thrown as
    // it was (a TypeError), it was shown nowhere, and a button went on
    // spinning or nothing happened at all.
    throw new ApiError(0, translate('setup.networkError'))
  }

  if (res.status === 401) {
    clearAdminToken()
    if (typeof window !== "undefined") {
      // The layout listens for this and leaves any stale admin page, so an
      // expired token cannot keep already-fetched mailbox data on screen.
      window.dispatchEvent(new Event("tempmail-admin-unauthorized"))
    }
    throw new ApiError(401, translate('admin.sessionExpired'))
  }

  // The admin API itself stays open during maintenance; this is for a panel
  // call that hits a route closed to visitors.
  if (res.status === 503 && res.headers.get('x-maintenance-mode') === '1') {
    throw new ApiError(503, translate('maintenance.notice'))
  }

  if (!res.ok) {
    // 4xx 一般是后端返回的具体校验信息（如主机名格式），原样展示更有用；
    // 其余（限流、服务端错误）用本地化文案，避免出现固定中文。
    let detail = translate('admin.requestFailed', { status: res.status })
    let said: string | undefined
    try {
      const data = await res.json()
      if (typeof data.detail === 'string') said = data.detail
      if (typeof data.detail === 'string' && res.status >= 400 && res.status < 500 && res.status !== 429) {
        detail = data.detail
      } else if (res.status === 429) {
        detail = translate('admin.tooManyRequests')
      } else if (res.status >= 500) {
        detail = translate('admin.serverError')
      }
    } catch {
      // 忽略解析失败，使用默认错误信息
    }
    const error = new ApiError(res.status, detail)
    error.said = said
    throw error
  }

  if (res.status === 204) {
    return undefined as T
  }

  return res.json()
}

// ---------- 类型定义（与后端 schemas/admin.py 对应） ----------

// The short-domain module's share of the dashboard's numbers. The dashboard
// counts those mailboxes like any other; their bytes are listed apart because
// the module enforces a storage cap of its own.
export interface ShortDomainShare {
  addresses_total: number
  addresses_active: number
  emails_stored: number
  unread_emails: number
  attachments: number
  emails_24h: number
  storage_bytes: number
  attachment_bytes: number
  max_storage_mb: number
}

export interface AdminStats {
  domains: string[]
  total_addresses: number
  active_addresses: number
  total_emails: number
  unread_emails: number
  emails_24h: number
  total_attachments: number
  email_size_bytes: number
  attachment_size_bytes: number
  short_domain?: ShortDomainShare
  max_storage_mb: number
  db_ok: boolean
  uptime_seconds: number
  address_lifetime_hours: number
  cleanup_interval_hours: number
  permanent_email_retention_days: number
}

export interface AdminAddressSummary {
  id: string
  email: string
  address_type: string
  created_at: string
  expires_at: string | null
  is_expired: boolean
  email_count: number
  unread_count: number
  last_email_at: string | null
}

export interface AdminAddressList {
  items: AdminAddressSummary[]
  total: number
  page: number
  per_page: number
  has_next: boolean
}

export interface AdminEmailSummary {
  id: string
  subject: string | null
  from_address: string
  to_address: string
  addresses: string[]
  received_at: string
  is_read: boolean
  has_attachments: boolean
  size_bytes: number
  spf_result: string | null
  dmarc_result: string | null
}

export interface AdminEmailList {
  items: AdminEmailSummary[]
  total: number
  page: number
  per_page: number
  has_next: boolean
}

export interface AdminEmailDetail {
  id: string
  message_id: string | null
  subject: string | null
  from_address: string
  to_address: string
  addresses: string[]
  raw_headers: string
  body_plain: string | null
  body_html: string | null
  size_bytes: number
  dkim_valid: boolean | null
  spf_result: string | null
  dmarc_result: string | null
  has_attachments: boolean
  received_at: string
  is_read: boolean
  attachments: { id: string; filename: string; content_type: string; size_bytes: number }[]
}

export interface AdminAddressDetail {
  id: string
  email: string
  address_type: string
  created_at: string
  expires_at: string | null
  is_expired: boolean
  emails: AdminEmailSummary[]
}

export type StatsWindow = '1d' | '7d' | '30d' | '365d' | 'all'

export interface StatsSeriesPoint {
  day: string
  to?: string
  addresses_created: number
  permanent_created: number
  emails_received: number
  permanent_emails_received: number
  bytes_received: number
  addresses_deleted: number
  emails_purged: number
}

export interface StatsOverview {
  window: StatsWindow
  days: number | null
  from: string | null
  to: string | null
  series_bucket_days: number
  created: { total: number; temporary: number; permanent: number }
  received: { total: number; permanent: number; bytes: number }
  purged: { addresses: number; emails: number }
  averages: { created_per_day: number; received_per_day: number }
  peak_day: { day: string; received: number } | null
  series: StatsSeriesPoint[]
  live: {
    addresses_total: number
    addresses_active: number
    addresses_permanent: number
    emails_stored: number
    emails_stored_permanent: number
    unread_emails: number
    attachments: number
    storage_bytes: number
    attachment_bytes: number
    emails_24h: number
    short_domain?: ShortDomainShare
    domains: string[]
    disabled_domains: string[]
    private_domains: string[]
    db_ok: boolean
    uptime_seconds: number
    max_storage_mb: number
  }
  config: {
    address_lifetime_hours: number
    cleanup_interval_hours: number
    permanent_email_retention_days: number
  }
}

export interface SystemUsage {
  server: {
    cpu_percent: number
    cpu_count: number
    load1: number
    load5: number
    load15: number
    uptime_seconds: number
    memory: {
      total_bytes: number
      used_bytes: number
      available_bytes: number
      percent: number
      swap_total_bytes: number
      swap_used_bytes: number
      swap_percent: number
    }
    disk: {
      total_bytes: number
      used_bytes: number
      free_bytes: number
      percent: number
    }
  }
  adaptive: {
    cpu_percent: number
    load1: number
    level: string
    active_requests: number
    policy: {
      rate_per_second: number
      burst: number
      max_active: number
    }
    browser_policy: {
      rate_per_second: number
      burst: number
      max_active: number
    }
    active_browser?: number
    active_other?: number
  }
  service: {
    api: {
      pid: number
      cpu_percent: number | null
      rss_bytes: number | null
      virtual_bytes: number | null
      threads: number | null
      uptime_seconds: number
    }
    database: {
      size_bytes: number | null
      connections: number | null
      active_connections: number | null
    }
  }
}

export interface DomainCheck {
  domain: string
  expected: string
  records: string[]
  matches: boolean
  error: string | null
}

export interface DomainStats {
  domain: string
  address_count: number
  email_count: number
  // A disabled domain cannot be used for new addresses; existing ones keep
  // working.
  enabled: boolean
  // A private domain is hidden from the public picker and requires a scoped
  // API token for new temporary and permanent mailboxes.
  private: boolean
}

export interface DomainBatchResult {
  added: string[]
  skipped: string[]
  invalid: string[]
  limited: string[]
  checks: DomainCheck[]
  domains: string[]
}

export interface CleanupResult {
  deleted_addresses: number
  deleted_emails: number
  retention_deleted_emails: number
  storage_bytes_before: number
  storage_bytes_after: number
}

export interface ApiTokenSummary {
  id: string
  name: string
  prefix: string
  scopes: string[]
  enabled: boolean
  created_at: string
  last_used_at: string | null
}

export interface ApiTokenCreated extends ApiTokenSummary {
  // Returned exactly once by the create endpoint.
  token: string
}

export interface TlsStatus {
  enabled: boolean
  hostname: string
  web_hostname: string
  cert_exists: boolean
  not_after: string | null
  issuer: string | null
  cert_path: string
  job_pending: boolean
  job_result: { ok?: boolean; message?: string; issuedAt?: string } | null
  last_renew: { ok?: boolean; message?: string; lastRenew?: string } | null
}

// ---------- API 方法 ----------

export const adminApi = {
  getStats(): Promise<AdminStats> {
    return request('/api/v1/admin/stats')
  },

  getStatsOverview(window: StatsWindow = '7d'): Promise<StatsOverview> {
    return request(`/api/v1/admin/stats/overview?window=${window}`)
  },

  getSystemUsage(): Promise<SystemUsage> {
    return request('/api/v1/admin/system')
  },

  listAddresses(params: { page?: number; per_page?: number; search?: string } = {}): Promise<AdminAddressList> {
    const q = new URLSearchParams()
    if (params.page) q.set('page', String(params.page))
    if (params.per_page) q.set('per_page', String(params.per_page))
    if (params.search) q.set('search', params.search)
    return request(`/api/v1/admin/addresses?${q}`)
  },

  getAddress(id: string): Promise<AdminAddressDetail> {
    return request(`/api/v1/admin/addresses/${id}`)
  },

  deleteAddress(id: string): Promise<{ deleted: boolean; email: string }> {
    return request(`/api/v1/admin/addresses/${id}`, { method: 'DELETE' })
  },

  listEmails(params: { page?: number; per_page?: number; search?: string } = {}): Promise<AdminEmailList> {
    const q = new URLSearchParams()
    if (params.page) q.set('page', String(params.page))
    if (params.per_page) q.set('per_page', String(params.per_page))
    if (params.search) q.set('search', params.search)
    return request(`/api/v1/admin/emails?${q}`)
  },

  getEmail(id: string): Promise<AdminEmailDetail> {
    return request(`/api/v1/admin/emails/${id}`)
  },

  deleteEmail(id: string): Promise<{ deleted: boolean; id: string }> {
    return request(`/api/v1/admin/emails/${id}`, { method: 'DELETE' })
  },

  listDomains(includeCounts = true): Promise<{ domains: DomainStats[] }> {
    return request(`/api/v1/admin/domains${includeCounts ? '' : '?counts=false'}`)
  },

  getDomainCounts(): Promise<{ counts: Record<string, { address_count: number; email_count: number }> }> {
    return request('/api/v1/admin/domains/counts')
  },

  ping(): Promise<{ ok: boolean }> {
    return request('/api/v1/admin/ping')
  },

  setDomainEnabled(domain: string, enabled: boolean): Promise<{
    domain: string
    enabled: boolean
    private: boolean
    domains: string[]
    disabled_domains: string[]
    private_domains: string[]
  }> {
    return request(`/api/v1/admin/domains/${encodeURIComponent(domain)}`, {
      method: 'PATCH',
      body: JSON.stringify({ enabled }),
    })
  },

  setDomainPrivate(domain: string, isPrivate: boolean): Promise<{
    domain: string
    enabled: boolean
    private: boolean
    domains: string[]
    disabled_domains: string[]
    private_domains: string[]
  }> {
    return request(`/api/v1/admin/domains/${encodeURIComponent(domain)}`, {
      method: 'PATCH',
      body: JSON.stringify({ private: isPrivate }),
    })
  },

  checkDomain(domain: string): Promise<DomainCheck> {
    return request(`/api/v1/admin/domains/check?domain=${encodeURIComponent(domain)}`)
  },

  addDomain(domain: string): Promise<{ added: string; domains: string[]; check?: DomainCheck }> {
    return request('/api/v1/admin/domains', {
      method: 'POST',
      body: JSON.stringify({ domain }),
    })
  },

  // Bulk import: one domain per line. The backend is forgiving about pasted
  // URLs, wildcards and comma-separated input, and reports what it skipped.
  addDomainsBatch(domains: string, check = true): Promise<DomainBatchResult> {
    return request('/api/v1/admin/domains/batch', {
      method: 'POST',
      body: JSON.stringify({ domains, check }),
    })
  },

  removeDomain(domain: string): Promise<{ removed: string; affected_addresses: number; domains: string[] }> {
    return request(`/api/v1/admin/domains/${encodeURIComponent(domain)}`, { method: 'DELETE' })
  },

  // "defaults": the value in force for each editable boolean that config.yaml
  // does not set, by section. The panel shows it, and writes nothing for the
  // key until the visitor turns it.
  getConfig(): Promise<{ config: Record<string, unknown>; config_path: string; defaults?: Record<string, Record<string, boolean>> }> {
    return request('/api/v1/admin/config')
  },

  updateConfig(patch: Record<string, Record<string, unknown>>): Promise<{
    config: Record<string, unknown>
    config_path: string
    restart_required?: boolean
    defaults?: Record<string, Record<string, boolean>>
  }> {
    return request('/api/v1/admin/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    })
  },

  runCleanup(): Promise<CleanupResult> {
    return request('/api/v1/admin/cleanup/run', { method: 'POST' })
  },

  getTlsStatus(): Promise<TlsStatus> {
    return request('/api/v1/admin/tls/status')
  },

  issueCertificate(email: string): Promise<{ submitted: boolean; hostname: string }> {
    return request('/api/v1/admin/tls/issue', {
      method: 'POST',
      body: JSON.stringify({ email }),
    })
  },

  // 长效地址管理
  getPermanentStats(): Promise<AdminPermanentStats> {
    return request('/api/v1/admin/permanent-addresses/stats')
  },

  listPermanentAddresses(params: { page?: number; per_page?: number; search?: string; sort?: string } = {}): Promise<AdminPermanentAddressList> {
    const q = new URLSearchParams()
    q.set('page', String(params.page ?? 1))
    q.set('per_page', String(params.per_page ?? 20))
    if (params.search) q.set('search', params.search)
    if (params.sort) q.set('sort', params.sort)
    return request(`/api/v1/admin/permanent-addresses?${q.toString()}`)
  },

  createPermanentAddress(username: string, domain?: string): Promise<AdminPermanentCreated> {
    return request('/api/v1/admin/permanent-addresses', {
      method: 'POST',
      body: JSON.stringify({ username, domain: domain || null }),
    })
  },

  purgePermanentEmails(id: string): Promise<{ email: string; deleted_emails: number }> {
    return request(`/api/v1/admin/permanent-addresses/${id}/purge-emails`, { method: 'POST' })
  },

  runPermanentRetention(): Promise<{ email: string; deleted_emails: number; retention_deleted_emails: number }> {
    return request('/api/v1/admin/permanent-addresses/run-retention', { method: 'POST' })
  },

  getApiKeyStatus(): Promise<{ configured: boolean; masked: string }> {
    return request('/api/v1/admin/apikey/status')
  },

  regenerateApiKey(): Promise<{ api_key: string }> {
    return request('/api/v1/admin/apikey/regenerate', { method: 'POST' })
  },

  listTokens(): Promise<{ tokens: ApiTokenSummary[]; legacy_configured: boolean }> {
    return request('/api/v1/admin/tokens')
  },

  createToken(name: string, scopes: string[]): Promise<ApiTokenCreated> {
    return request('/api/v1/admin/tokens', {
      method: 'POST',
      body: JSON.stringify({ name, scopes }),
    })
  },

  updateToken(id: string, patch: { name?: string; scopes?: string[]; enabled?: boolean }): Promise<ApiTokenSummary> {
    return request(`/api/v1/admin/tokens/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
  },

  deleteToken(id: string): Promise<void> {
    return request(`/api/v1/admin/tokens/${id}`, { method: 'DELETE' })
  },
}

// ---------- 长效地址管理 ----------

export interface AdminPermanentAddress {
  id: string
  email: string
  created_at: string
  email_count: number
  unread_count: number
  size_bytes: number
  last_email_at: string | null
}

export interface AdminPermanentAddressList {
  items: AdminPermanentAddress[]
  total: number
  page: number
  per_page: number
  has_next: boolean
}

export interface AdminPermanentStats {
  total: number
  with_emails: number
  total_emails: number
  unread_emails: number
  size_bytes: number
  retention_days: number
  max_allowed: number
  oldest_created_at: string | null
  newest_created_at: string | null
}

export interface AdminPermanentCreated {
  id: string
  email: string
  token: string
  created_at: string
}

// ---------- 显示辅助 ----------

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-'
  const d = new Date(value)
  if (isNaN(d.getTime())) return '-'
  // Follow the language the panel is currently displayed in.
  return d.toLocaleString(currentLang(), { hour12: false })
}

export function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (d > 0) return translate('admin.uptimeDaysHours', { d, h })
  if (h > 0) return translate('admin.uptimeHoursMinutes', { h, m })
  return translate('admin.uptimeMinutes', { m })
}

// ---------- 短期域名模块（独立于短效/长效邮箱） ----------

export type ShortDomainStatus = 'ready' | 'pending' | 'mx_failed' | 'disabled'

export interface ShortDomain {
  id: number
  domain: string
  // The first category (shortmail.categories) a suffix of which the name
  // ends with; null for a domain in no category.
  category: string | null
  enabled: boolean
  // Switched off by the automatic MX check, not by the operator; the check
  // switches it back on once its MX records point here again.
  auto_disabled: boolean
  mx_ok: boolean
  status: ShortDomainStatus
  mx_records: string
  check_error: string
  checked_at: string | null
  next_check_at: string
  // How many checks in a row found no MX record (or no such domain); any
  // other answer starts it over.
  gone_streak: number
  // When the check disabled the domain for good (gone_streak reached the
  // limit); null while it did not.
  retired_at: string | null
  take_count: number
  taken_total: number
  created_at: string
}

export interface ShortDomainList {
  items: ShortDomain[]
  total: number
  page: number
  per_page: number
  has_next: boolean
}

/** The ids of every domain the list's filters select (the whole pool at
 * most), for a selection that spans pages. */
export interface ShortDomainIds {
  ids: number[]
  total: number
}

export interface ShortInvalidDomain {
  domain: string
  reason: string
}

export interface ShortAddResult {
  added: number
  duplicates: number
  limited: number
  invalid: ShortInvalidDomain[]
  invalid_count: number
}

export interface ShortSuffixCount {
  suffix: string
  // Domains of the category whose name ends with the suffix.
  total: number
}

export interface ShortCategoryStats {
  name: string
  suffixes: string[]
  total: number
  ready: number
  suffix_counts: ShortSuffixCount[]
}

export interface ShortStats {
  domains_total: number
  domains_ready: number
  domains_pending: number
  domains_mx_failed: number
  domains_disabled: number
  // Of the disabled ones: those the check disabled for good.
  domains_retired: number
  takes_limit: number
  takes_used: number
  takes_capacity: number
  mailboxes_active: number
  emails_last_hour: number
  address_lifetime_hours: number
  mx_check_minutes: number
  // After how many checks in a row without an MX record the check disables a
  // domain for good (0: never).
  mx_gone_disable_after: number
  // The pool by category, and the domains in none.
  categories: ShortCategoryStats[]
  uncategorized: number
}

export interface ShortMailbox {
  id: string
  email: string
  domain: string
  created_at: string
  expires_at: string
  email_count: number
}

export interface ShortMailboxList {
  items: ShortMailbox[]
  total: number
  page: number
  per_page: number
  has_next: boolean
}

export interface ShortBatchResult {
  action: 'enable' | 'disable' | 'delete' | 'check'
  affected: number
  affected_mailboxes: number
}

export interface ShortCleanupResult {
  mailboxes_deleted: number
  emails_deleted_over_storage: number
}

/** Defaults of the `shortmail` config section, for a config that predates it. */
export const SHORT_SETTINGS_DEFAULTS = {
  address_lifetime_hours: 12,
  mx_check_minutes: 480,
  mx_gone_disable_after: 15,
  takes_per_domain_per_minute: 2,
  // What the API has when config.yaml says nothing (config.py): 20. At 0 it
  // read as "no limit", and saving any other setting of the module wrote
  // that into the file.
  create_per_minute: 20,
  read_per_minute: 300,
  max_storage_mb: 51200,
  allow_api_creation: true,
}

/** One category of the pool as it is saved: a domain whose name ends with any
 * of the suffixes belongs to the category. */
export interface ShortCategory {
  name: string
  suffixes: string[]
}

/** The categories a config without `shortmail.categories` runs with. */
export const SHORT_DEFAULT_CATEGORIES: ShortCategory[] = [
  { name: 'ipv64', suffixes: ['ipv64.net', 'home64.de', 'ipv64.de'] },
  { name: 'dnshe', suffixes: ['us.ci', 'cc.cd', 'ccwu.cc', 'ddns.ge', 'kz.ci', 'xyz.ci', 'de5.net'] },
  {
    name: 'Dynu',
    suffixes: ['accesscam.org', 'camdvr.org', 'ddnsgeek.com', 'freeddns.org', 'gleeze.com', 'kozow.com', 'ooguy.com'],
  },
  { name: 'dynv6', suffixes: ['dynv6.net'] },
]

export interface ShortDomainFilter {
  page?: number
  per_page?: number
  // Domains whose name contains this text.
  search?: string
  // ... or that carry exactly this name (search is the whole domain).
  exact?: boolean
  // ... or whose name ends with this suffix.
  suffix?: string
  status?: ShortDomainStatus | ''
  // The name of a category, or uncategorized for the domains in none.
  category?: string
  uncategorized?: boolean
  // Only the domains the check disabled for good, or only the others.
  retired?: boolean
}

const SHORT_ROOT = '/api/v1/admin/short'

// One batch request takes this many ids at most (the server's limit); a
// selection that goes past it is sent in several requests.
export const SHORT_BATCH_CHUNK = 500

export const shortAdminApi = {
  stats(): Promise<ShortStats> {
    return request(SHORT_ROOT + '/stats')
  },

  listDomains(params: ShortDomainFilter = {}): Promise<ShortDomainList> {
    const query = new URLSearchParams()
    if (params.page) query.set('page', params.page.toString())
    if (params.per_page) query.set('per_page', params.per_page.toString())
    if (params.search) query.set('search', params.search)
    if (params.exact) query.set('exact', 'true')
    if (params.suffix) query.set('suffix', params.suffix)
    if (params.status) query.set('status', params.status)
    if (params.category) query.set('category', params.category)
    if (params.uncategorized) query.set('uncategorized', 'true')
    if (params.retired !== undefined) query.set('retired', params.retired ? 'true' : 'false')
    return request(`${SHORT_ROOT}/domains?${query}`)
  },

  // The ids of every domain the filters select, for a selection that spans
  // pages.
  domainIds(params: ShortDomainFilter = {}): Promise<ShortDomainIds> {
    const query = new URLSearchParams()
    if (params.search) query.set('search', params.search)
    if (params.exact) query.set('exact', 'true')
    if (params.suffix) query.set('suffix', params.suffix)
    if (params.status) query.set('status', params.status)
    if (params.category) query.set('category', params.category)
    if (params.uncategorized) query.set('uncategorized', 'true')
    if (params.retired !== undefined) query.set('retired', params.retired ? 'true' : 'false')
    return request(`${SHORT_ROOT}/domains/ids?${query}`)
  },

  addDomains(domains: string[]): Promise<ShortAddResult> {
    return request(SHORT_ROOT + '/domains', { method: 'POST', body: JSON.stringify({ domains }) })
  },

  setDomainEnabled(id: number, enabled: boolean): Promise<ShortDomain> {
    return request(`${SHORT_ROOT}/domains/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
  },

  // Without ids every enabled domain is checked.
  checkDomains(ids?: number[]): Promise<{ scheduled: number }> {
    return request(`${SHORT_ROOT}/domains/check`, { method: 'POST', body: JSON.stringify(ids ? { ids } : {}) })
  },

  batch(ids: number[], action: ShortBatchResult['action']): Promise<ShortBatchResult> {
    return request(`${SHORT_ROOT}/domains/batch`, { method: 'POST', body: JSON.stringify({ ids, action }) })
  },

  deleteDomain(id: number): Promise<{ removed: boolean; affected_mailboxes: number }> {
    return request(`${SHORT_ROOT}/domains/${id}`, { method: 'DELETE' })
  },

  cleanup(): Promise<ShortCleanupResult> {
    return request(SHORT_ROOT + '/cleanup', { method: 'POST' })
  },

  listMailboxes(params: { page?: number; per_page?: number; search?: string } = {}): Promise<ShortMailboxList> {
    const query = new URLSearchParams()
    if (params.page) query.set('page', params.page.toString())
    if (params.per_page) query.set('per_page', params.per_page.toString())
    if (params.search) query.set('search', params.search)
    return request(`${SHORT_ROOT}/addresses?${query}`)
  },

  getMailbox(id: string): Promise<AdminShortMailboxDetail> {
    return request(`${SHORT_ROOT}/addresses/${id}`)
  },

  deleteMailbox(id: number | string): Promise<void> {
    return request(`${SHORT_ROOT}/addresses/${id}`, { method: 'DELETE' })
  },
}

export interface AdminShortMailboxDetail extends ShortMailbox {
  emails: {
    id: string
    subject: string | null
    from_address: string
    received_at: string
    is_read: boolean
  }[]
}
