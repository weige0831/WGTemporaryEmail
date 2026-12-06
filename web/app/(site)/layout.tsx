import { SiteShell } from "@/components/site-shell"

// The layout of the public pages (the three mailboxes, About, the API
// reference, Privacy): the shell that stays while they change. The wizard
// and the admin panel have a shell of their own and are not in this group.
export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return <SiteShell>{children}</SiteShell>
}
