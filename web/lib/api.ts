import { translate } from '@/lib/i18n'

// Same-origin by default: in the integrated deployment nginx proxies
// /api/* to the backend. For local development set
// NEXT_PUBLIC_API_URL=http://127.0.0.1:8000 in .env.local
const API_URL = process.env.NEXT_PUBLIC_API_URL || ''

/** `fetch`, except that the maintenance notice is recognised: while
 * maintenance is on the API answers 503 with X-Maintenance-Mode, and a page
 * that was already open then says so in the visitor's language instead of
 * failing with a generic error. (A page loaded afterwards never gets that
 * far: nginx answers it with the maintenance page.) */
async function checkedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init)
  if (res.status === 503 && res.headers.get('x-maintenance-mode') === '1') {
    const error: any = new Error(translate('maintenance.notice'))
    error.status = 503
    throw error
  }
  return res
}

// A read that has no answer after this long has failed. Without a limit a
// stalled request kept the list "loading", the live switch breathing and the
// reading pane waiting, for as long as the tab stayed open (useInbox.ts).
const READ_TIMEOUT_MS = 20000
function readSignal(): AbortSignal | undefined {
  // Browsers without AbortSignal.timeout get no limit, as before.
  return typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function'
    ? AbortSignal.timeout(READ_TIMEOUT_MS)
    : undefined
}

// The error of a refused request, with the status on it: the pages tell "the
// mailbox is gone" (404) from a refusal, and rate limiting (429) from the
// rest, by it.
function refused(res: Response, message: string): Error {
  const error: any = new Error(message)
  error.status = res.status
  return error
}

export interface Domain {
  domains: string[]
}

export interface AddressCreate {
  username?: string
  domain?: string
}

export interface AddressResponse {
  id: string
  email: string
  token: string
  created_at: string
  expires_at: string
}

export interface EmailSummary {
  id: string
  subject: string | null
  from_address: string
  to_address: string
  received_at: string
  is_read: boolean
  has_attachments: boolean
  size_bytes: number
}

export interface EmailListResponse {
  emails: EmailSummary[]
  total: number
  page: number
  per_page: number
  has_next: boolean
  has_prev: boolean
}

export interface AttachmentInfo {
  id: string
  filename: string
  content_type: string
  size_bytes: number
}

export interface EmailDetail {
  id: string
  message_id: string | null
  subject: string | null
  from_address: string
  to_address: string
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
  attachments: AttachmentInfo[]
}

export const api = {
  async getSetupStatus(): Promise<{
    initialized: boolean
    web_hostname?: string
    setup_key_required?: boolean
    permanent_email_retention_days?: number
  }> {
    const res = await checkedFetch(`${API_URL}/api/v1/setup/status`, { signal: readSignal() })
    if (!res.ok) throw refused(res, 'Failed to fetch setup status')
    return res.json()
  },

  async createPermanentAddress(data: {
    username: string
    domain?: string
  }): Promise<{ id: string; email: string; token: string; address_type: string; created_at: string }> {
    const res = await checkedFetch(`${API_URL}/api/v1/permanent-addresses`, {
      method: 'POST',
      // Only the bundled web panel sends this marker. When the operator
      // disables API creation, direct API/Swagger calls are rejected while the
      // web UI still works.
      headers: { 'Content-Type': 'application/json', 'X-Web-Client': '1' },
      body: JSON.stringify(data),
    })
    if (!res.ok) {
      const error: any = new Error('Failed to create permanent address')
      error.status = res.status
      try {
        const errorData = await res.json()
        error.message = errorData.detail || error.message
        error.detail = errorData.detail
      } catch (e) {
        // 解析失败时使用默认错误信息
      }
      throw error
    }
    return res.json()
  },

  async getAddressInfo(token: string): Promise<{ id: string; email: string; address_type: string; created_at: string; expires_at: string | null }> {
    const res = await checkedFetch(`${API_URL}/api/v1/${encodeURIComponent(token)}/info`, { signal: readSignal() })
    // With its status. useInbox asks for /info to tell a mailbox that is gone
    // from a mail that is; without the status every 404 read "still there",
    // and a mailbox the server no longer had was polled for ever.
    if (!res.ok) throw refused(res, 'Failed to fetch address info')
    return res.json()
  },

  async getDomains(): Promise<Domain> {
    const res = await checkedFetch(`${API_URL}/api/v1/domains`, { signal: readSignal() })
    if (!res.ok) throw refused(res, 'Failed to fetch domains')
    return res.json()
  },

  async createAddress(data: AddressCreate = {}): Promise<AddressResponse> {
    const res = await checkedFetch(`${API_URL}/api/v1/addresses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Web-Client': '1' },
      body: JSON.stringify(data),
    })
    if (!res.ok) {
      const error: any = new Error('Failed to create address')
      error.status = res.status
      try {
        const errorData = await res.json()
        error.message = errorData.detail || error.message
      } catch (e) {
        // If we can't parse the error response, use the default message
      }
      throw error
    }
    return res.json()
  },

  async listEmails(
    token: string,
    params: {
      page?: number
      per_page?: number
      unread_only?: boolean
      search?: string
      since?: string
    } = {}
  ): Promise<EmailListResponse> {
    const query = new URLSearchParams()
    if (params.page) query.set('page', params.page.toString())
    if (params.per_page) query.set('per_page', params.per_page.toString())
    if (params.unread_only) query.set('unread_only', 'true')
    if (params.search) query.set('search', params.search)
    if (params.since) query.set('since', params.since)

    const res = await checkedFetch(`${API_URL}/api/v1/${token}/emails?${query}`, { signal: readSignal() })
    if (!res.ok) {
      const error: any = new Error('Failed to fetch emails')
      error.status = res.status
      try {
        const errorData = await res.json()
        error.detail = errorData.detail
        error.message = errorData.detail || error.message
      } catch (e) {
        // If we can't parse the error response, use the default message
      }
      throw error
    }
    return res.json()
  },

  async getEmail(token: string, emailId: string, markRead = true): Promise<EmailDetail> {
    const query = markRead ? '' : '?mark_read=false'
    const res = await checkedFetch(`${API_URL}/api/v1/${token}/emails/${emailId}${query}`, { signal: readSignal() })
    if (!res.ok) {
      const error: any = new Error('Failed to fetch email')
      error.status = res.status
      try {
        const errorData = await res.json()
        error.detail = errorData.detail
        error.message = errorData.detail || error.message
      } catch (e) {
        // If we can't parse the error response, use the default message
      }
      throw error
    }
    return res.json()
  },

  async deleteEmail(token: string, emailId: string): Promise<void> {
    const res = await checkedFetch(`${API_URL}/api/v1/${token}/emails/${emailId}`, {
      method: 'DELETE',
    })
    if (!res.ok) {
      const error: any = new Error('Failed to delete email')
      error.status = res.status
      try {
        const errorData = await res.json()
        error.detail = errorData.detail
        error.message = errorData.detail || error.message
      } catch (e) {
        // If we can't parse the error response, use the default message
      }
      throw error
    }
  },

  getAttachmentUrl(token: string, emailId: string, attachmentId: string): string {
    return `${API_URL}/api/v1/${token}/emails/${emailId}/attachments/${attachmentId}`
  },

  getRawEmailUrl(token: string, emailId: string): string {
    return `${API_URL}/api/v1/${token}/emails/${emailId}/raw`
  },
}

// ---------------------------------------------------------------------------
// 短期域名临时邮箱模块（独立于上面的短效/长效邮箱）
// The queue hands the domain out; a request may only narrow it to a category,
// to a domain suffix or to the domains in no category (ShortChoice), never
// name one.
// ---------------------------------------------------------------------------

export interface ShortAddressResponse {
  id: string
  email: string
  token: string
  domain: string
  created_at: string
  expires_at: string
}

export interface ShortAddressInfo {
  id: string
  email: string
  address_type: string
  domain: string
  created_at: string
  expires_at: string
}

/** A category a visitor may ask a mailbox on, with the suffixes that have a
 * ready domain (GET /api/v1/short/status). */
export interface ShortPublicCategory {
  name: string
  suffixes: string[]
}

export interface ShortStatus {
  address_lifetime_hours: number
  categories: ShortPublicCategory[]
  /** A ready domain is in no category: the page may offer those too. */
  uncategorized: boolean
}

/** One of the three, or none for the whole pool. */
export interface ShortChoice {
  category?: string
  suffix?: string
  uncategorized?: boolean
}

/** The queue's own refusals, from the `detail` object of a 429 / 503. For a
 * request with a choice, `category`, `suffix` or `uncategorized` says which
 * one it was. */
export interface ShortRefusal {
  code: 'quota_exhausted' | 'pool_empty'
  retry_after: number
  message: string
  category?: string
  suffix?: string
  uncategorized?: boolean
}

/** Everything the shared inbox view needs from a mailbox API. */
export interface InboxApi {
  getAddressInfo(token: string): Promise<{ email: string }>
  listEmails(
    token: string,
    params?: {
      page?: number
      per_page?: number
      unread_only?: boolean
      search?: string
      since?: string
    }
  ): Promise<EmailListResponse>
  getEmail(token: string, emailId: string, markRead?: boolean): Promise<EmailDetail>
  deleteEmail(token: string, emailId: string): Promise<void>
  getAttachmentUrl(token: string, emailId: string, attachmentId: string): string
  getRawEmailUrl(token: string, emailId: string): string
}

async function shortFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  // A read waits for an answer as long as any other. A write is never cut
  // off: the server may have done what it was asked for.
  const read = !init.method || init.method === 'GET'
  const res = await checkedFetch(`${API_URL}/api/v1/short${path}`, read ? { ...init, signal: init.signal ?? readSignal() } : init)
  if (!res.ok) {
    const error: any = new Error('Short-domain request failed')
    error.status = res.status
    try {
      const body = await res.json()
      error.detail = body.detail
      // The queue answers 429/503 with a structured detail; keep it whole so
      // the page can show the seconds to wait instead of a generic message.
      error.refusal = body.detail && typeof body.detail === 'object' ? (body.detail as ShortRefusal) : undefined
      error.message =
        (typeof body.detail === 'string' ? body.detail : body.detail?.message) || error.message
    } catch (e) {
      // 响应不是 JSON 时保留默认错误信息
    }
    throw error
  }
  if (res.status === 204) return undefined as T
  return res.json()
}

export async function getShortAddressInfo(token: string): Promise<ShortAddressInfo> {
  return shortFetch(`/${encodeURIComponent(token)}/info`)
}

export const shortApi: InboxApi & {
  getStatus(): Promise<ShortStatus>
  createAddress(choice?: ShortChoice): Promise<ShortAddressResponse>
  deleteMailbox(token: string): Promise<void>
} = {
  getStatus() {
    return shortFetch('/status')
  },

  createAddress(choice = {}) {
    return shortFetch('/addresses', {
      method: 'POST',
      // The bundled panel's marker, as on the regular creation calls.
      headers: { 'Content-Type': 'application/json', 'X-Web-Client': '1' },
      // Without a choice the queue picks from the whole pool; with one, from
      // the ready domains of that category, ending with that suffix, or in no
      // category.
      body: JSON.stringify({ category: choice.category, suffix: choice.suffix, uncategorized: choice.uncategorized }),
    })
  },

  getAddressInfo(token: string) {
    return getShortAddressInfo(token)
  },

  listEmails(token, params = {}) {
    const query = new URLSearchParams()
    if (params.page) query.set('page', params.page.toString())
    if (params.per_page) query.set('per_page', params.per_page.toString())
    if (params.unread_only) query.set('unread_only', 'true')
    if (params.search) query.set('search', params.search)
    if (params.since) query.set('since', params.since)
    return shortFetch(`/${encodeURIComponent(token)}/emails?${query}`)
  },

  getEmail(token, emailId, markRead = true) {
    return shortFetch(`/${encodeURIComponent(token)}/emails/${emailId}${markRead ? '' : '?mark_read=false'}`)
  },

  deleteEmail(token, emailId) {
    return shortFetch(`/${encodeURIComponent(token)}/emails/${emailId}`, { method: 'DELETE' })
  },

  deleteMailbox(token: string) {
    return shortFetch(`/${encodeURIComponent(token)}`, { method: 'DELETE' })
  },

  getAttachmentUrl(token, emailId, attachmentId) {
    return `${API_URL}/api/v1/short/${encodeURIComponent(token)}/emails/${emailId}/attachments/${attachmentId}`
  },

  getRawEmailUrl(token, emailId) {
    return `${API_URL}/api/v1/short/${encodeURIComponent(token)}/emails/${emailId}/raw`
  },
}
