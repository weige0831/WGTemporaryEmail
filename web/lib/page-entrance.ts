// How a page comes in when the page changes: from the side the visitor is
// going to. The three mailboxes are three tabs in a row - going on to the
// one at the end of the row, the page comes in from that side; coming back,
// from the other. A page that is not a mailbox lies past the three (the
// visitor goes on to it from any of them, and comes back from it).
//
// The page that is shown is kept here, in the page: the template that plays
// the entrance is made again at every change of page, and has no memory of
// its own. Asked again for the page it has answered for, it answers the same
// (React may ask twice while the page starts).
//
// What is answered is the way, not the class: the classes are written out
// in the template (app/(site)/template.tsx), where the build that writes the
// stylesheet looks for them - it does not look in this folder.
export type PageWay = "stay" | "next" | "prev"

const PLACE: Record<string, number> = { "/": 0, "/short": 1, "/mailbox": 2 }
const PAST_THE_MAILBOXES = 3

let shown: string | null = null
let answer: PageWay = "stay"

export function pageWay(pathname: string): PageWay {
  const page = pathname.replace(/\/+$/, "") || "/"
  if (shown === page) return answer
  // Where the visitor comes from: the page that was shown. Nothing, on the
  // first page of the visit: it only fades in.
  const from = shown === null ? null : PLACE[shown] ?? PAST_THE_MAILBOXES
  const to = PLACE[page] ?? PAST_THE_MAILBOXES
  shown = page
  answer = from === null || from === to ? "stay" : to > from ? "next" : "prev"
  return answer
}
