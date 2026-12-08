"use client"

import { useEffect, useState } from "react"
import { ChevronRight, CircleCheck, CircleX, Copy, Play, TriangleAlert } from "lucide-react"
import { TextPageShell } from "@/components/text-page"
import { Alert } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { CodeBlock } from "@/components/ui/code-block"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { CopyButton } from "@/components/ui/copy-button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { copyToClipboard } from "@/lib/utils"
import { useI18n } from "@/lib/i18n"
import { toast } from "@/lib/notify"

const API_URL = process.env.NEXT_PUBLIC_API_URL || ""

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE"

interface ParamDef {
  name: string
  type: "path" | "query" | "body" | "bodyText" | "header"
  placeholder?: string
  defaultFrom?: "savedToken"
}

interface Endpoint {
  method: Method
  path: string
  descKey: string
  params: ParamDef[]
  curl: string
  destructive?: boolean
}

interface TestResult {
  status: number
  ok: boolean
  body: string
}

// A mailbox token or an API key typed into a test field is a credential: it
// is not shown as plain text on a screen someone else may be looking at.
const SECRET_PARAMS = new Set(["token", "X-API-Key", "setup_key", "admin_token"])

const USER_ENDPOINTS: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/domains",
    descKey: "api.descDomains",
    params: [],
    curl: 'curl -X GET "BASE/api/v1/domains"',
  },
  {
    method: "POST",
    path: "/api/v1/addresses",
    descKey: "api.descCreateAddress",
    params: [
      { name: "username", type: "body", placeholder: "username (optional)" },
      { name: "domain", type: "body", placeholder: "domain (optional, e.g. team.example.com)" },
    ],
    curl: 'curl -X POST "BASE/api/v1/addresses" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"username": "myemail", "domain": "example.com"}\'',
  },
  {
    method: "GET",
    path: "/api/v1/{token}/emails",
    descKey: "api.descListEmails",
    params: [
      { name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" },
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "unread_only", type: "query", placeholder: "unread_only (true/false)" },
      { name: "search", type: "query", placeholder: "search" },
      { name: "since", type: "query", placeholder: "since (ISO timestamp, for incremental polling)" },
    ],
    curl: 'curl "BASE/api/v1/{token}/emails?page=1&per_page=50&search=invoice"',
  },
  {
    method: "GET",
    path: "/api/v1/{token}/emails/{email_id}",
    descKey: "api.descGetEmail",
    params: [
      { name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" },
      { name: "email_id", type: "path", placeholder: "email_id" },
      { name: "mark_read", type: "query", placeholder: "mark_read (default true)" },
    ],
    curl: 'curl "BASE/api/v1/{token}/emails/{email_id}"',
  },
  {
    method: "DELETE",
    path: "/api/v1/{token}/emails/{email_id}",
    descKey: "api.descDeleteEmail",
    destructive: true,
    params: [
      { name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" },
      { name: "email_id", type: "path", placeholder: "email_id" },
    ],
    curl: 'curl -X DELETE "BASE/api/v1/{token}/emails/{email_id}"',
  },
  {
    method: "GET",
    path: "/api/v1/{token}/emails/{email_id}/raw",
    descKey: "api.descRawEmail",
    params: [
      { name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" },
      { name: "email_id", type: "path", placeholder: "email_id" },
    ],
    curl: 'curl "BASE/api/v1/{token}/emails/{email_id}/raw" -o message.eml',
  },
  {
    method: "GET",
    path: "/api/v1/health",
    descKey: "api.descHealth",
    params: [],
    curl: 'curl "BASE/api/v1/health"',
  },
  {
    method: "GET",
    path: "/api/v1/{token}/info",
    descKey: "api.descAddressInfo",
    params: [{ name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" }],
    curl: 'curl "BASE/api/v1/{token}/info"',
  },
  {
    method: "POST",
    path: "/api/v1/permanent-addresses",
    descKey: "api.descCreatePermanent",
    params: [
      { name: "username", type: "body", placeholder: "username (required)" },
      { name: "domain", type: "body", placeholder: "domain (optional, e.g. team.example.com)" },
    ],
    curl: 'curl -X POST "BASE/api/v1/permanent-addresses"',
  },
  {
    method: "POST",
    path: "/api/v1/api/addresses",
    descKey: "api.descCreatePermanentApi",
    params: [
      { name: "X-API-Key", type: "header", placeholder: "scoped API token (permanent.create)" },
      { name: "username", type: "body", placeholder: "username (required)" },
      { name: "domain", type: "body", placeholder: "domain (optional, e.g. team.example.com)" },
    ],
    curl: 'curl -X POST "BASE/api/v1/api/addresses" -H "X-API-Key: <token>"',
  },
  {
    method: "POST",
    path: "/api/v1/api/temp-addresses",
    descKey: "api.descCreateTempApi",
    params: [
      { name: "X-API-Key", type: "header", placeholder: "optional; required for private domains (temp.create)" },
      { name: "username", type: "body", placeholder: "username (optional)" },
      { name: "domain", type: "body", placeholder: "domain (optional; required token also unlocks private domains)" },
    ],
    curl: 'curl -X POST "BASE/api/v1/api/temp-addresses" -H "X-API-Key: <token>"',
  },
  {
    method: "GET",
    path: "/api/v1/{token}/emails/{email_id}/attachments/{attachment_id}",
    descKey: "api.descAttachment",
    params: [
      { name: "token", type: "path", placeholder: "token", defaultFrom: "savedToken" },
      { name: "email_id", type: "path", placeholder: "email_id" },
      { name: "attachment_id", type: "path", placeholder: "attachment_id" },
    ],
    curl: 'curl "BASE/api/v1/{token}/emails/{email_id}/attachments/{attachment_id}" -o file.bin',
  },

  // 短期域名临时邮箱模块（独立于上面的短效/长效邮箱接口）
  { method: "GET", path: "/api/v1/short/status", descKey: "api.descShortStatus", params: [], curl: 'curl "BASE/api/v1/short/status"' },
  {
    method: "POST",
    path: "/api/v1/short/addresses",
    descKey: "api.descShortCreate",
    // The body takes nothing, or one of category / suffix / uncategorized: the
    // queue picks among the ready domains that match.
    destructive: true,
    params: [
      { name: "X-API-Key", type: "header", placeholder: "optional (temp.create)" },
      { name: "category", type: "body", placeholder: "optional: a category, e.g. ipv64" },
      { name: "suffix", type: "body", placeholder: "optional: a domain suffix, e.g. home64.de" },
      { name: "uncategorized", type: "body", placeholder: "optional: true, for the domains in no category" },
    ],
    curl: 'curl -X POST "BASE/api/v1/short/addresses"',
  },
  {
    method: "GET",
    path: "/api/v1/short/{token}/info",
    descKey: "api.descShortInfo",
    params: [{ name: "token", type: "path", placeholder: "token" }],
    curl: 'curl "BASE/api/v1/short/{token}/info"',
  },
  {
    method: "GET",
    path: "/api/v1/short/{token}/emails",
    descKey: "api.descShortList",
    params: [
      { name: "token", type: "path", placeholder: "token" },
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
    ],
    curl: 'curl "BASE/api/v1/short/{token}/emails"',
  },
  {
    method: "GET",
    path: "/api/v1/short/{token}/emails/{email_id}",
    descKey: "api.descShortDetail",
    params: [
      { name: "token", type: "path", placeholder: "token" },
      { name: "email_id", type: "path", placeholder: "email_id" },
    ],
    curl: 'curl "BASE/api/v1/short/{token}/emails/{email_id}"',
  },
  {
    method: "DELETE",
    path: "/api/v1/short/{token}/emails/{email_id}",
    descKey: "api.descShortDeleteMail",
    destructive: true,
    params: [
      { name: "token", type: "path", placeholder: "token" },
      { name: "email_id", type: "path", placeholder: "email_id" },
    ],
    curl: 'curl -X DELETE "BASE/api/v1/short/{token}/emails/{email_id}"',
  },
  {
    method: "DELETE",
    path: "/api/v1/short/{token}",
    descKey: "api.descShortDeleteMailbox",
    destructive: true,
    params: [{ name: "token", type: "path", placeholder: "token" }],
    curl: 'curl -X DELETE "BASE/api/v1/short/{token}"',
  },
  {
    method: "POST",
    path: "/api/v1/short/domains",
    descKey: "api.descShortDomainsAdd",
    destructive: true,
    params: [
      { name: "X-API-Key", type: "header", placeholder: "scoped API token (short.domains.manage)" },
      { name: "body", type: "bodyText", placeholder: '{"domains": ["example.com", "example.net"]}' },
    ],
    curl: 'curl -X POST "BASE/api/v1/short/domains" -H "X-API-Key: <token>" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"domains": ["example.com"]}\'',
  },
  {
    method: "GET",
    path: "/api/v1/short/domains",
    descKey: "api.descShortDomainsList",
    params: [
      { name: "X-API-Key", type: "header", placeholder: "scoped API token (short.domains.manage)" },
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
      { name: "status", type: "query", placeholder: "status (ready | pending | mx_failed | disabled)" },
      { name: "category", type: "query", placeholder: "category (optional)" },
      { name: "suffix", type: "query", placeholder: "suffix (optional)" },
    ],
    curl: 'curl -H "X-API-Key: <token>" "BASE/api/v1/short/domains?page=1&per_page=20"',
  },
]

const ADMIN_ENDPOINTS: Endpoint[] = [
  { method: "GET", path: "/api/v1/admin/stats", descKey: "api.descAdminStats", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/stats"' },
  {
    method: "GET", path: "/api/v1/admin/addresses", descKey: "api.descAdminAddresses",
    params: [
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
    ],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/addresses?page=1&per_page=20"',
  },
  {
    method: "GET", path: "/api/v1/admin/addresses/{id}", descKey: "api.descAdminAddressDetail",
    params: [{ name: "id", type: "path", placeholder: "address id" }],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/addresses/{id}"',
  },
  {
    method: "DELETE", path: "/api/v1/admin/addresses/{id}", descKey: "api.descAdminDeleteAddress", destructive: true,
    params: [{ name: "id", type: "path", placeholder: "address id" }],
    curl: 'curl -X DELETE -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/addresses/{id}"',
  },
  {
    method: "GET", path: "/api/v1/admin/emails", descKey: "api.descAdminEmails",
    params: [
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
    ],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/emails?page=1&per_page=20"',
  },
  {
    method: "GET", path: "/api/v1/admin/emails/{id}", descKey: "api.descAdminEmailDetail",
    params: [{ name: "id", type: "path", placeholder: "email id" }],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/emails/{id}"',
  },
  {
    method: "DELETE", path: "/api/v1/admin/emails/{id}", descKey: "api.descAdminDeleteEmail", destructive: true,
    params: [{ name: "id", type: "path", placeholder: "email id" }],
    curl: 'curl -X DELETE -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/emails/{id}"',
  },
  { method: "GET", path: "/api/v1/admin/domains", descKey: "api.descAdminDomains", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/domains"' },
  {
    method: "POST", path: "/api/v1/admin/domains", descKey: "api.descAdminAddDomain", destructive: true,
    params: [{ name: "domain", type: "body", placeholder: "domain (e.g. example.com or *.example.com)" }],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"domain": "temp.example.com"}\' "BASE/api/v1/admin/domains"',
  },
  {
    method: "DELETE", path: "/api/v1/admin/domains/{domain}", descKey: "api.descAdminRemoveDomain", destructive: true,
    params: [{ name: "domain", type: "path", placeholder: "domain" }],
    curl: 'curl -X DELETE -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/domains/{domain}"',
  },
  { method: "GET", path: "/api/v1/admin/config", descKey: "api.descAdminConfig", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/config"' },
  {
    method: "PUT", path: "/api/v1/admin/config", descKey: "api.descAdminUpdateConfig", destructive: true,
    params: [{ name: "patch", type: "bodyText", placeholder: '{"tempmail": {"address_lifetime_hours": 48}}' }],
    curl: 'curl -X PUT -H "Authorization: Bearer <admin.token>" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"tempmail": {"address_lifetime_hours": 48}}\' "BASE/api/v1/admin/config"',
  },
  {
    method: "POST", path: "/api/v1/admin/cleanup/run", descKey: "api.descAdminCleanup", destructive: true,
    params: [],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/cleanup/run"',
  },
  // 短期域名模块
  { method: "GET", path: "/api/v1/admin/short/stats", descKey: "api.descAdminShortStats", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/short/stats"' },
  {
    method: "GET",
    path: "/api/v1/admin/short/domains",
    descKey: "api.descAdminShortDomains",
    params: [
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
      { name: "status", type: "query", placeholder: "status (ready | pending | mx_failed | disabled)" },
      { name: "category", type: "query", placeholder: "category (optional)" },
      { name: "suffix", type: "query", placeholder: "suffix (optional)" },
      { name: "retired", type: "query", placeholder: "retired (true | false, optional)" },
    ],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/short/domains?page=1&per_page=20"',
  },
  {
    // The ids of every domain the filters select: for a selection that spans pages.
    method: "GET",
    path: "/api/v1/admin/short/domains/ids",
    descKey: "api.descAdminShortDomains",
    params: [
      { name: "search", type: "query", placeholder: "search" },
      { name: "status", type: "query", placeholder: "status (ready | pending | mx_failed | disabled)" },
      { name: "retired", type: "query", placeholder: "retired (true | false, optional)" },
      { name: "category", type: "query", placeholder: "category (optional)" },
      { name: "suffix", type: "query", placeholder: "suffix (optional)" },
    ],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/short/domains/ids?status=disabled&retired=true"',
  },
  {
    method: "POST",
    path: "/api/v1/admin/short/domains",
    descKey: "api.descAdminShortDomains",
    destructive: true,
    params: [{ name: "body", type: "bodyText", placeholder: '{"domains": ["example.com", "example.net"]}' }],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"domains": ["example.com"]}\' "BASE/api/v1/admin/short/domains"',
  },
  {
    method: "GET",
    path: "/api/v1/admin/short/addresses",
    descKey: "api.descAdminShortMailboxes",
    params: [
      { name: "search", type: "query", placeholder: "address or domain" },
      { name: "page", type: "query", placeholder: "page (default 1)" },
    ],
    curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/short/addresses?search=example.com"',
  },
  {
    method: "POST",
    path: "/api/v1/admin/short/cleanup",
    descKey: "api.descAdminShortCleanup",
    destructive: true,
    params: [],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/short/cleanup"',
  },
  { method: "GET", path: "/api/v1/admin/tls/status", descKey: "api.descTlsStatus", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/tls/status"' },
  {
    method: "POST", path: "/api/v1/admin/tls/issue", descKey: "api.descTlsIssue", destructive: true,
    params: [{ name: "email", type: "body", placeholder: "email (Let's Encrypt contact)" }],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/tls/issue"',
  },
  { method: "GET", path: "/api/v1/admin/apikey/status", descKey: "api.descApiKeyStatus", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/apikey/status"' },
  { method: "GET", path: "/api/v1/admin/tokens", descKey: "api.descTokensList", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/tokens"' },
  {
    method: "POST", path: "/api/v1/admin/tokens", descKey: "api.descTokensCreate",
    params: [{ name: "body", type: "bodyText", placeholder: '{"name":"shop","scopes":["permanent.create"]}' }],
    curl: 'curl -X POST "BASE/api/v1/admin/tokens" -H "Authorization: Bearer <admin.token>" -H "Content-Type: application/json" -d \'{"name":"shop","scopes":["permanent.create"]}\'',
  },
  {
    method: "PATCH", path: "/api/v1/admin/tokens/{id}", descKey: "api.descTokensUpdate",
    params: [
      { name: "id", type: "path", placeholder: "token id" },
      { name: "body", type: "bodyText", placeholder: '{"enabled":false}' },
    ],
    curl: 'curl -X PATCH "BASE/api/v1/admin/tokens/{id}" -H "Authorization: Bearer <admin.token>" -H "Content-Type: application/json" -d \'{"enabled":false}\'',
  },
  { method: "DELETE", path: "/api/v1/admin/tokens/{id}", descKey: "api.descTokensDelete", destructive: true, params: [{ name: "id", type: "path", placeholder: "token id" }], curl: 'curl -X DELETE "BASE/api/v1/admin/tokens/{id}" -H "Authorization: Bearer <admin.token>"' },
  { method: "GET", path: "/api/v1/admin/permanent-addresses", descKey: "api.descAdminPermanentList", params: [
      { name: "page", type: "query", placeholder: "page (default 1)" },
      { name: "per_page", type: "query", placeholder: "per_page (max 100)" },
      { name: "search", type: "query", placeholder: "search" },
      { name: "sort", type: "query", placeholder: "sort: created | emails | email" },
    ], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/permanent-addresses?page=1&per_page=20"' },
  { method: "GET", path: "/api/v1/admin/permanent-addresses/stats", descKey: "api.descAdminPermanentStats", params: [], curl: 'curl -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/permanent-addresses/stats"' },
  {
    method: "POST", path: "/api/v1/admin/permanent-addresses", descKey: "api.descAdminPermanentCreate", destructive: true,
    params: [
      { name: "username", type: "body", placeholder: "username (required)" },
      { name: "domain", type: "body", placeholder: "domain (optional, e.g. team.example.com)" },
    ],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/permanent-addresses"',
  },
  { method: "POST", path: "/api/v1/admin/permanent-addresses/{id}/purge-emails", descKey: "api.descAdminPermanentPurge", destructive: true, params: [
      { name: "id", type: "path", placeholder: "address id" },
    ], curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/permanent-addresses/{id}/purge-emails"' },
  { method: "POST", path: "/api/v1/admin/permanent-addresses/run-retention", descKey: "api.descAdminPermanentRetention", destructive: true, params: [], curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/permanent-addresses/run-retention"' },
  {
    method: "POST", path: "/api/v1/admin/apikey/regenerate", descKey: "api.descApiKeyRegenerate", destructive: true,
    params: [],
    curl: 'curl -X POST -H "Authorization: Bearer <admin.token>" "BASE/api/v1/admin/apikey/regenerate"',
  },
]

const SETUP_ENDPOINTS: Endpoint[] = [
  { method: "GET", path: "/api/v1/setup/status", descKey: "api.descSetupStatus", params: [], curl: 'curl "BASE/api/v1/setup/status"' },
  {
    method: "POST", path: "/api/v1/setup/complete", descKey: "api.descSetupComplete", destructive: true,
    params: [
      { name: "domains", type: "body", placeholder: "domains (comma separated, e.g. example.com,temp.example.com)" },
      { name: "hostname", type: "body", placeholder: "hostname (e.g. mail.example.com)" },
      { name: "setup_key", type: "body", placeholder: "setup key (from the api container log)" },
      { name: "web_hostname", type: "body", placeholder: "web_hostname (optional panel domain)" },
      { name: "admin_token", type: "body", placeholder: "admin_token (optional, auto-generated)" },
      { name: "address_lifetime_hours", type: "body", placeholder: "address_lifetime_hours (default 24)" },
      { name: "max_storage_mb", type: "body", placeholder: "max_storage_mb (0 = unlimited)" },
      { name: "allow_custom_usernames", type: "body", placeholder: "allow_custom_usernames (true/false)" },
    ],
    curl: 'curl -X POST "BASE/api/v1/setup/complete" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"domains": ["example.com"], "hostname": "mail.example.com"}\'',
  },
]

// What says what a method does: reading is green, making is blue, changing is
// amber, removing is red.
const METHOD_VARIANT: Record<Method, "success" | "info" | "warning" | "destructive"> = {
  GET: "success",
  POST: "info",
  PUT: "warning",
  PATCH: "warning",
  DELETE: "destructive",
}

const SECTIONS = [
  { id: "api-public", titleKey: "api.publicSection", endpoints: USER_ENDPOINTS },
  { id: "api-admin", titleKey: "api.adminSection", endpoints: ADMIN_ENDPOINTS },
  { id: "api-setup", titleKey: "api.setupSection", endpoints: SETUP_ENDPOINTS },
]

export default function ApiDocsPage() {
  const { t } = useI18n()
  const [adminToken, setAdminToken] = useState("")
  const [values, setValues] = useState<Record<string, Record<string, string>>>({})
  const [results, setResults] = useState<Record<string, TestResult>>({})
  const [testingKey, setTestingKey] = useState<string | null>(null)
  // The endpoint whose "run" was pressed and that changes or removes
  // something: it goes on once the visitor has said so.
  const [confirming, setConfirming] = useState<Endpoint | null>(null)
  // The address of this site, and the token of the mailbox that is open:
  // both are only known in the browser, so they are read once it has
  // started (the prerendered page would carry other values).
  const [origin, setOrigin] = useState("")
  const [savedToken, setSavedToken] = useState("")

  useEffect(() => {
    setOrigin(window.location.origin)
    try {
      const raw = localStorage.getItem("mailbucket_address")
      setSavedToken(raw ? JSON.parse(raw)?.token || "" : "")
    } catch {
      setSavedToken("")
    }
  }, [])

  const baseUrl = API_URL || origin

  const epKey = (ep: Endpoint) => `${ep.method} ${ep.path}`

  const getParam = (ep: Endpoint, name: string): string => {
    const v = values[epKey(ep)]?.[name]
    if (v !== undefined) return v
    const def = ep.params.find((p) => p.name === name)
    if (def?.defaultFrom === "savedToken") return savedToken
    return ""
  }

  const setParam = (ep: Endpoint, name: string, value: string) => {
    setValues((prev) => ({
      ...prev,
      [epKey(ep)]: { ...(prev[epKey(ep)] || {}), [name]: value },
    }))
  }

  const buildUrl = (ep: Endpoint): string | null => {
    let path = ep.path
    for (const p of ep.params.filter((x) => x.type === "path")) {
      const v = getParam(ep, p.name).trim()
      if (!v) {
        toast.error(t("api.fillParams"))
        return null
      }
      path = path.replace(`{${p.name}}`, encodeURIComponent(v))
    }
    const query = ep.params.filter((x) => x.type === "query")
    const qs = query
      .map((p) => ({ name: p.name, value: getParam(ep, p.name).trim() }))
      .filter((x) => x.value)
    const qstr = qs.length
      ? "?" + qs.map((x) => `${encodeURIComponent(x.name)}=${encodeURIComponent(x.value)}`).join("&")
      : ""
    return `${API_URL}${path}${qstr}`
  }

  const buildBody = (ep: Endpoint): string | null => {
    const bodyFields = ep.params.filter((x) => x.type === "body")
    const bodyText = ep.params.find((x) => x.type === "bodyText")
    if (bodyText) {
      const raw = getParam(ep, bodyText.name).trim()
      if (!raw) {
        toast.error(t("api.fillParams"))
        return null
      }
      try {
        JSON.parse(raw)
      } catch {
        toast.error(t("api.invalidJson"))
        return null
      }
      return raw
    }
    if (bodyFields.length === 0) return undefined as unknown as null
    const body: Record<string, unknown> = {}
    for (const f of bodyFields) {
      const v = getParam(ep, f.name).trim()
      if (!v) continue
      if (f.name === "domains") {
        body[f.name] = v.split(",").map((s) => s.trim()).filter(Boolean)
      } else if (f.name === "allow_custom_usernames" || f.name === "uncategorized") {
        // Sent as a boolean, the only form the API takes.
        body[f.name] = v === "true"
      } else if (f.name === "address_lifetime_hours" || f.name === "max_storage_mb") {
        const n = Number(v)
        if (Number.isNaN(n)) continue
        body[f.name] = n
      } else {
        body[f.name] = v
      }
    }
    return JSON.stringify(body)
  }

  // What changes or removes something asks first; the rest runs at once.
  const runTest = (ep: Endpoint) => {
    if (ep.destructive) setConfirming(ep)
    else void execute(ep)
  }

  const execute = async (ep: Endpoint) => {
    const url = buildUrl(ep)
    if (url === null) return
    const body = buildBody(ep)
    if (body === null && ep.params.some((p) => p.type === "bodyText")) return

    setTestingKey(epKey(ep))
    setResults((prev) => ({ ...prev, [epKey(ep)]: undefined as unknown as TestResult }))
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" }
      if (ep.path.startsWith("/api/v1/admin")) {
        headers.Authorization = `Bearer ${adminToken.trim()}`
      }
      // Header parameters (e.g. the integration X-API-Key) are sent verbatim.
      for (const h of ep.params.filter((x) => x.type === "header")) {
        const v = getParam(ep, h.name).trim()
        if (!v) {
          toast.error(t("api.fillParams"))
          return
        }
        headers[h.name] = v
      }
      // A test that gets no answer is given up after a while (where the
      // browser can): every "test" button waits for the one on its way, and
      // one that stalled left them all waiting for good.
      const limit = typeof AbortSignal !== "undefined" && typeof (AbortSignal as unknown as { timeout?: unknown }).timeout === "function" ? AbortSignal.timeout(20000) : undefined
      const res = await fetch(url, {
        method: ep.method,
        headers,
        body: ["POST", "PUT", "PATCH"].includes(ep.method) && body ? body : undefined,
        signal: limit,
      })
      const contentType = res.headers.get("content-type") || ""
      const isTextual = /json|text|xml|rfc822|html/i.test(contentType)
      let display: string
      if (isTextual) {
        const text = await res.text()
        try {
          display = JSON.stringify(JSON.parse(text), null, 2)
        } catch {
          display = text
        }
      } else {
        const size = (await res.clone().blob()).size
        display = t("api.binaryResponse", { n: size })
      }
      setResults((prev) => ({ ...prev, [epKey(ep)]: { status: res.status, ok: res.ok, body: display } }))
    } catch {
      setResults((prev) => ({ ...prev, [epKey(ep)]: { status: 0, ok: false, body: t("api.testFailed") } }))
    } finally {
      setTestingKey(null)
    }
  }

  const copyResponse = async (text: string) => {
    try {
      await copyToClipboard(text)
      toast.success(t("common.copied"))
    } catch {
      // 剪贴板不可用时仍可手动选择复制
    }
  }

  const renderEndpoint = (ep: Endpoint) => {
    const key = epKey(ep)
    const result = results[key]
    const isTesting = testingKey === key

    return (
      <Card key={key} className="animate-fade-in">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={METHOD_VARIANT[ep.method]} className="font-mono font-semibold tracking-wide">
                  {ep.method}
                </Badge>
                <code dir="ltr" className="break-all font-mono text-sm">{ep.path}</code>
                {ep.destructive && (
                  <Badge variant="destructive" className="gap-1" title={t("api.confirmDestructive")}>
                    <TriangleAlert className="h-3 w-3" aria-hidden />
                    !
                  </Badge>
                )}
              </div>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t(ep.descKey)}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button size="sm" onClick={() => runTest(ep)} disabled={testingKey !== null} loading={isTesting}>
                {!isTesting && <Play className="h-3.5 w-3.5" aria-hidden />}
                {isTesting ? t("api.testing") : t("api.runTest")}
              </Button>
              <CopyButton
                size="sm"
                variant="outline"
                label={t("home.copy")}
                value={ep.curl.replaceAll("BASE", baseUrl)}
                announce={false}
              >
                {(copied) => (
                  <span aria-live="polite" className="font-mono text-xs">
                    {copied ? t("api.copied") : "curl"}
                  </span>
                )}
              </CopyButton>
            </div>
          </div>

          {/* 参数输入 */}
          {ep.params.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ep.params.map((p) =>
                p.type === "bodyText" ? (
                  <label key={p.name} className="space-y-1 sm:col-span-2">
                    <span className="font-mono text-xs text-muted-foreground">{p.name}</span>
                    <Textarea
                      value={getParam(ep, p.name)}
                      onChange={(e) => setParam(ep, p.name, e.target.value)}
                      placeholder={p.placeholder}
                      aria-label={p.name}
                      rows={3}
                      spellCheck={false}
                      dir="ltr"
                      className="font-mono text-start"
                    />
                  </label>
                ) : (
                  <label key={p.name} className="space-y-1">
                    <span className="font-mono text-xs text-muted-foreground">{p.name}</span>
                    <Input
                      type={SECRET_PARAMS.has(p.name) ? "password" : "text"}
                      value={getParam(ep, p.name)}
                      onChange={(e) => setParam(ep, p.name, e.target.value)}
                      placeholder={p.placeholder || p.name}
                      aria-label={p.name}
                      autoComplete="off"
                      spellCheck={false}
                      dir="ltr"
                      className="font-mono text-start"
                    />
                  </label>
                ),
              )}
            </div>
          )}

          <details className="group rounded-lg border bg-muted/30 dark:bg-muted/20">
            <summary className="flex cursor-pointer select-none list-none items-center gap-1.5 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors duration-fast hover:text-foreground focus-visible:outline-none focus-visible:ring-inset focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="h-3.5 w-3.5 transition-transform duration-fast group-open:rotate-90 rtl:rotate-180 rtl:group-open:rotate-0"
                aria-hidden
              />
              {t("api.example")}
            </summary>
            <div className="animate-fade-down border-t border-border/60 p-2">
              <CodeBlock language="bash" code={ep.curl.replaceAll("BASE", baseUrl)} />
            </div>
          </details>

          {/* 该条目自己的测试结果 */}
          {isTesting && <p className="animate-fade-in text-xs text-muted-foreground">{t("api.testing")}</p>}
          {result && (
            <div className="animate-scale-in overflow-hidden rounded-lg border">
              <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-3 py-2 text-sm">
                {result.ok ? (
                  <CircleCheck className="h-4 w-4 text-success" aria-hidden />
                ) : (
                  <CircleX className="h-4 w-4 text-destructive" aria-hidden />
                )}
                <span className={result.ok ? "text-success" : "text-destructive"}>
                  {result.ok ? t("api.testSuccess") : t("api.testFailed")}
                </span>
                <Badge variant="outline" className="font-mono">
                  HTTP {result.status}
                </Badge>
                <div className="ms-auto flex gap-1">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => copyResponse(result.body)}
                  >
                    <Copy className="h-3 w-3" aria-hidden />
                    {t("api.copyResponse")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={() => setResults((prev) => ({ ...prev, [key]: undefined as unknown as TestResult }))}
                  >
                    {t("api.closeResponse")}
                  </Button>
                </div>
              </div>
              <pre dir="ltr" className="max-h-[300px] overflow-auto bg-background p-3 text-left font-mono text-xs">{result.body}</pre>
            </div>
          )}
        </CardContent>
      </Card>
    )
  }

  return (
    <TextPageShell title={t("api.apiTitle")} description={t("api.apiDesc")} width="full">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="text-muted-foreground">{t("api.baseUrlLabel")}</span>
        <code dir="ltr" className="rounded-md border bg-card px-2 py-1 font-mono text-xs">{baseUrl}</code>
      </div>
      <Alert variant="info" className="mt-4">
        <p>{t("api.authUserNote")}</p>
        <p>{t("api.authAdminNote")}</p>
      </Alert>

      <div className="mt-8 lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-8">
        {/* The three parts of the reference, always at hand on a wide screen. */}
        <nav
          aria-label={t("api.apiTitle")}
          className="mb-6 lg:sticky lg:top-20 lg:mb-0 lg:self-start"
        >
          <ul className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:pb-0">
            {SECTIONS.map((section) => (
              <li key={section.id} className="shrink-0">
                <a
                  href={`#${section.id}`}
                  className="block whitespace-nowrap rounded-md px-3 py-1.5 text-sm text-muted-foreground transition-colors duration-fast hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {t(section.titleKey)}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 space-y-12">
          {SECTIONS.map((section) => (
            <section key={section.id} id={section.id} className="scroll-mt-20" aria-labelledby={`${section.id}-title`}>
              <h2 id={`${section.id}-title`} className="text-xl font-semibold tracking-tight">
                {t(section.titleKey)}
              </h2>
              <div className="mt-4 space-y-3">
                {section.id === "api-admin" && (
                  <Input
                    type="password"
                    aria-label={t("api.adminTokenPlaceholder")}
                    placeholder={t("api.adminTokenPlaceholder")}
                    value={adminToken}
                    onChange={(e) => setAdminToken(e.target.value)}
                    autoComplete="off"
                    className="max-w-md font-mono"
                  />
                )}
                {section.endpoints.map(renderEndpoint)}
              </div>
            </section>
          ))}
        </div>
      </div>

      <ConfirmDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open) setConfirming(null)
        }}
        title={confirming ? `${confirming.method} ${confirming.path}` : ""}
        description={t("api.confirmDestructive")}
        confirmLabel={t("api.runTest")}
        cancelLabel={t("common.cancel")}
        onConfirm={() => {
          if (confirming) void execute(confirming)
          setConfirming(null)
        }}
      />
    </TextPageShell>
  )
}
