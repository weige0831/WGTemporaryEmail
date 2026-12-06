"use client"

import { DeleteDialog } from "@/components/inbox/delete-dialog"
import { EmailList } from "@/components/inbox/email-list"
import { EmailReader } from "@/components/inbox/email-reader"
import { InboxWindow } from "@/components/inbox/inbox-window"
import { useDeleteRequest } from "@/hooks/use-delete-request"
import type { useInbox } from "@/hooks/use-inbox"
import type { InboxApi } from "@/lib/api"
import { currentLang } from "@/lib/i18n"

export type Inbox = ReturnType<typeof useInbox>

// What is under the address of every mailbox: the list and the reading pane
// in one window, and the question before a mail is deleted. The page owns the
// inbox (useInbox), since it also tells the address bar and the tab title
// about it; this only shows it.
export function InboxPanel({
  label,
  inbox,
  mailApi,
  token,
  address,
  // The mailbox itself is still being made: the list waits for it.
  pending = false,
}: {
  label: string
  inbox: Inbox
  mailApi: InboxApi
  token: string | null
  // The address of the mailbox: with no mail yet, the list offers to copy it.
  address?: string
  pending?: boolean
}) {
  const deletion = useDeleteRequest()

  // Back from the reading pane to the list (a phone): the focus follows, to
  // the row of the mail that was read - the row is looked up before the
  // list forgets which mail was open.
  const backToList = () => {
    const row = document.querySelector<HTMLElement>('[role="listbox"] [role="option"][aria-selected="true"]')
    inbox.closeEmail()
    row?.focus()
  }

  return (
    <>
      <InboxWindow
        label={label}
        open={Boolean(inbox.selectedEmail)}
        list={
          <EmailList
            emails={inbox.emails}
            selectedId={inbox.selectedEmail?.id ?? null}
            arrivedIds={inbox.arrivedIds}
            staggerIds={inbox.staggerIds}
            loading={inbox.loading || pending}
            loadFailed={inbox.loadFailed && !pending}
            autoRefresh={inbox.autoRefresh}
            searchQuery={inbox.searchQuery}
            unreadCount={inbox.unreadCount}
            lastRefreshed={inbox.lastRefresh ? inbox.lastRefresh.toLocaleTimeString(currentLang()) : null}
            title={label}
            address={address}
            deleting={deletion.deleting}
            onDelete={(email) => inbox.deleteEmail(email.id)}
            onDeleted={deletion.done}
            onSearch={inbox.runSearch}
            onRefresh={inbox.refresh}
            onRetry={inbox.refresh}
            onOpen={inbox.openEmail}
            hasMore={inbox.hasMore}
            loadingMore={inbox.loadingMore}
            moreFailed={inbox.moreFailed}
            onLoadMore={inbox.loadMore}
          />
        }
        reader={
          <EmailReader
            email={inbox.selectedEmail}
            token={token}
            mailApi={mailApi}
            opening={inbox.opening}
            viewMode={inbox.viewMode}
            onViewMode={inbox.setViewMode}
            onDelete={deletion.ask}
            onDeleteIntent={DeleteDialog.preload}
            onBack={backToList}
            listEmpty={inbox.emails.length === 0 && !inbox.loading && !pending}
            listLoading={Boolean(inbox.loading && !pending && inbox.emails.length === 0)}
            autoRefresh={inbox.autoRefresh}
          />
        }
      />
      <DeleteDialog email={deletion.asked} onCancel={deletion.cancel} onConfirm={deletion.confirm} />
    </>
  )
}
