# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the
project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.10.2] - 2026-12-10

The rest of the audit of the mail server - the database access, the recipient
check, the MIME walk, the certificate loading and the hot reload, read to
their end after 1.10.1: nothing else was found to be wrong. One small thing
is closed here.

### Fixed

- **The log of a failed hot reload of config.yaml masked nothing.** When
  config.yaml cannot be read - a line broken by hand - the mail server says
  why in its log, every five seconds until it is repaired, and a YAML parser
  quotes the value it could not read back: a credential put under a key of
  another type reached the log in full when it was short, and by its first
  characters when it was long. The message is masked now, as it is at
  startup.

### Changed

- The startup log of the mail server names the session limit
  (`server.max_session_seconds`).

### Upgrade

- No migration. Rebuild the `mx` image; `api` only for the version it
  reports. The panel is as in 1.10.1.

## [1.10.1] - 2026-12-10

A security audit of the whole project - the API, the mail server, the panel,
nginx, the containers, the dependencies and the history of the repository -
and of two live deployments. Nothing was found that gives anyone access to
mail, to the admin panel or to the server. What it found, and this release
closes: ways around the rule that leaves images from other servers out of a
mail, a message that kept a core of the mail server busy for minutes, a
forged mail that was shown as one that passed DMARC, server errors any
visitor could trigger, and settings and files that took a value they should
not have taken.

### Fixed

- **Remote images in a mail: ways around the rule.** A style whose `url(` or
  `image-set(` was never closed, a font face whose block was never closed,
  and a `srcset` candidate written with a backslash (`/\host/x.png`, which
  the browser reads as `//host/x.png`) stayed in the mail and were loaded
  when it was opened - with no notice about left-out images, so the reader
  could not tell. All of them are taken out now. On top of the filters, the
  frame of a mail whose images are left out carries a content security policy
  of its own (`img-src data:`, nothing fetched from anywhere else): the
  browser itself keeps what a filter may not see.
- **The mail server: one message kept a core busy for minutes.** The DKIM
  check handed every message to the verifier, and the verifier joins each
  continuation line of a header field with a new string: a header folded
  into very many short lines cost time that grew with the square of its size
  - 13 seconds for 512 KiB, minutes for a few MiB - and it did so for a
  message that carried no signature at all. A message without a signature is
  no longer given to the verifier, and a header folded more than the verifier
  can afford is left unchecked ("not checked", not "invalid"). The message
  above costs a millisecond now.
- **A forged mail passed DMARC.** DMARC passed when any signature was valid
  or SPF passed for the envelope, for whichever domain, with the policy
  looked up for the domain of the envelope - which the sender chooses. A
  mail signed by its real sender passed whatever `From` it carried. It
  passes now only when SPF or DKIM passed for the domain in the message's
  `From` field or for one of the same organisation (RFC 7489, relaxed
  alignment), and the policy is looked up for that domain. The DKIM badge is
  as before: a valid signature is a valid signature, by whoever it was made.
- **Server errors any visitor could trigger** (a 500 and a line in the error
  log each): a search with a control character in it (the PostgreSQL driver
  refuses to bind it), a domain too long for the address column, and a
  domain on the configured list that an address validator does not consider
  deliverable. Each is answered with a 4xx now, before anything is stored.
- **A broken config.yaml could be replaced by one setting.** When the file
  could not be read as a configuration and there was no `config.yaml.bak`
  (the compose deployment cannot write one), the next save from the panel
  wrote that one change over the file: domains, admin token and database
  were gone. A read falls back to the last configuration the process read in
  full; when nothing is known, the save is refused (503) and the file is
  left as it is.
- **A short token or key written by hand worked.** An `admin.token` or an
  `integration.api_key` shorter than 16 characters in config.yaml (the
  wizard and the panel make none) was taken, with a warning in the log. Both
  are switched off at load now, as an example placeholder is: the API they
  open answers 503 until the file carries a longer one.

### Changed

- **Which names are configured could be told.** To a client without a token,
  a name that is not configured, one that is switched off and one that is
  private had three different answers, and one guess under a private
  wildcard told what the wildcard is. All three are one answer now, naming
  what was asked for and nothing of the configuration. A token that may use
  private domains is told the rest, as before.
- **The alias route counts.** `POST /api/v1/api/temp-addresses` called
  without a token is held to `rate_limits.address_create_per_minute` as well,
  like `POST /api/v1/addresses`: with only its own limit applied (off by
  default), a client that was over the creation limit kept creating through
  it.
- **Who changed the pool is in the log.** Each change through the token API
  of the short-domain module (add, switch, check, remove) writes a line with
  the name of the token, which the access log does not have. The key itself
  is never written.
- **Names of private networks are not taken into the pool**: those ending in
  `.local`, `.internal`, `.localhost`, `.home`, `.corp` and the like are
  refused as invalid, as a single label or an address is.
- **The mail server ends a session that has lasted**
  `server.max_session_seconds` (1800 by default, 0 = no limit). The idle
  time follows every byte, so one byte now and then kept a connection open
  for good, and a few idle sockets were enough to fill `max_connections`.
  A sender that reaches the limit gets the 421 of an idle connection and
  connects again.
- **`MAIL` inside a transaction is refused** (503, RFC 5321 4.1.4). It was
  taken: the library kept the recipients of the first transaction while the
  session's list was cleared, and `DATA` then read a whole message only to
  refuse it - outside the per-address message budget.
- **The startup log of the mail server masks the database password** also
  when it holds a `/`, when it stands after `password = `, and when a YAML
  error quotes the line back.
- `docs/security.md` says what the code does: the sandbox of the mail frame,
  the nginx edge limits, and that images from other servers are left out by
  default (it said they were loaded).

### Upgrade

- No migration. Rebuild the `api`, `web` and `mx` images; nothing else
  changes.
- A config.yaml whose `admin.token` or `integration.api_key` is shorter than
  16 characters loses the use of it: make it longer before the upgrade. The
  wizard and the panel have required 16 characters since 1.6.
- A mail whose header is folded far more than mail is has no DKIM result.
  A mail signed in a domain of another organisation than its `From` is shown
  as failing DMARC - which it does.
- `server.max_session_seconds` is read when the mail server starts. Set it
  to 0 where one session has to last longer than half an hour.

### Unchanged

- The mail sandbox, the DOMPurify configuration, the CSP of the pages, the
  nginx configuration and the access-log redaction; the queue and the
  mailboxes of the short-domain module; the database schema.

## [1.10.0] - 2026-12-08

A domain of the short-domain pool that can no longer receive mail here is
disabled for good by the check. A check that finds no MX record, or no such
domain, counts; once `shortmail.mx_gone_disable_after` checks in a row have
(15 unless the config says otherwise), the domain is switched off for good.
From then on it is what a domain switched off by hand is: listed and counted
under "Disabled", never looked at again, and back in only by hand. Until now
such a domain stayed "MX wrong" for good, was looked up at every round, and
was switched back on by the check the moment its records reappeared.

### Added

- **The count.** Each check that answers "no MX records" or "domain does
  not exist" counts, for one domain. Any other answer starts the count over:
  the records point here again (the domain is switched back on at once, as
  before), or they point somewhere else. A lookup that gets no answer at all
  is not a verdict - it neither counts nor starts the count over. The count
  is kept in the domain's row (`gone_streak`), so it survives a restart of
  the API.
- **The limit.** `shortmail.mx_gone_disable_after` (0-1000, 15 by default, 0
  = never), with the other settings of the module on its page. Once the
  count reaches it, the check switches the domain off for good and sets
  `retired_at`: the mark of the check goes with it, which is what takes the
  domain out of its rounds. "Check now" does not reach it either, and a
  repaired record does not switch it back on - only the operator's switch
  does, which clears the count and the time and sends the domain through
  the check first, like any domain switched on. With the default interval
  the first wrong answer is looked at again after three minutes, so 15 in a
  row take about four days and eight hours: the second three minutes after
  the first, the other thirteen one interval apart.
- **The panel says how far a domain is on its way.** Under "MX wrong", a
  domain the check keeps finding gone says "No MX for 7 checks in a row;
  disabled for good at 15" (a domain whose records point somewhere else
  keeps the line it had). Under "Disabled", a domain the check disabled for
  good says so, with when. The "Disabled" figure says how many of them the
  check disabled.
- **A selection that spans the pages** of the pool's list. With more domains
  than one page holds, "Select all 1436" selects every domain the list's
  filters select; when the check has disabled some for good, "Select the
  1000 disabled by the check" selects those. The batch actions - enable,
  disable, check now, delete - then work the selection in parts of 500 (the
  most one request takes), one after the other, and say how far they got
  ("Working: 500 of 1000 done"). A selection stays while the pages turn and
  while the list is read again; it goes once acted on; when a request is
  lost, what went before it is done, that is said ("500 were done; the rest
  were not"), and the selection becomes the rest, so that the same action
  can be asked for again for exactly those. "Clear selection" empties it.
- **`GET /api/v1/admin/short/domains/ids`**: the ids of every domain the
  list's filters select (the whole pool at most), with the count - what a
  selection that spans pages is made of. The list takes `retired=true|false` for the
  domains the check disabled for good, or the others; a domain's answer
  carries `gone_streak` and `retired_at`, and the stats carry
  `domains_retired` and `mx_gone_disable_after`.

### Changed

- **"Disabled" holds what the check disabled for good** as well as what the
  operator switched off; before, it was the operator's alone.
- On the page of the module the number fields of the settings stand on one
  line per row: a label that takes two lines used to put its field lower
  than the others of its row. The checkbox of that card stands under its
  label, as every other field does; it used to be glued to the end of the
  label.
- "Check now" on a selection makes several requests when it is more than
  500 domains, as the other batch actions do.

### Upgrade

- **Apply `db/migrations/012_short_domain_retire.sql` before the 1.10.0
  images.** Two columns (`gone_streak`, `retired_at`) and their comments;
  idempotent; on PostgreSQL 11+ a metadata change. It is safe to run before:
  1.9.2 ignores the columns. Without it the module of 1.10.0 answers 503 on
  its endpoints and says which migration is missing, and the check of the
  pool waits for it (one line in the log each time its text changes);
  everything else works.
- **What the migration does to a pool as it is:** a domain the check has
  switched off, whose last check found no MX record or no such domain, is
  given that one check on record - the count starts there. Nothing else
  changes, and no domain is disabled by it: the first ones disabled for good
  follow after 14 more such checks in a row.
- The mail server needs no rebuild: it reads the pool by the columns it
  always read. To roll back, retag the `pre-1.10.0` images; the two columns
  can stay (1.9.2 ignores them). A domain the check disabled for good is, to
  1.9.2, a domain the operator switched off, and stays off.

### Unchanged

- The queue, the mailboxes of the module and their mail, the regular
  mailboxes, the mail sandbox, the DOMPurify configuration, the rule that
  leaves out files from other servers, the CSP, the nginx configuration and
  the access-log redaction.

## [1.9.2] - 2026-12-08

The least there was, measured over the time the page moves. In 1.9.1 every
view was measured once; but the page has two soft spots of colour that
never stand still (in 26 and 34 seconds), so the views with the least room
left were photographed again at eight moments each. One of them moves: the
line that says a mailbox is not there any more lies straight on the page,
over one of the spots, and there it was 4.55:1 at its weakest - over the
4.5:1 asked, with nothing to spare. Everything else stands still over the
spots (4.87:1 and more). The reading pane of a phone and of a tablet,
which the measure had left out on its first pass, was measured as well:
5.3:1 and more.

### Changed

- **The red is one step deeper in the light theme** (40 % lightness, was
  43): that line is 5.1:1 at its weakest and 5.4:1 at its most; red on its
  tint over a white card 5.9:1, on white 7.0:1.

### Unchanged

- Nothing else: no text, no key, no request, no other colour. The dark
  theme is as it was.

## [1.9.1] - 2026-12-07

What a text is written on. On the About page the button "Back to the inbox"
had its name in the colour of the links, on a button of that same colour:
1.09:1 - it could not be read. The cause was one rule with more weight
than it should have had, which colours every link in a text; and a button
is a link there. The search for everything of that kind was made into a
measure. In a headless browser 149 views of the site were photographed -
every page in both themes at the width of a phone, a tablet and a desktop,
the dialogs, the menus, what the pointer is over; a copy just made, a list
that could not be loaded, a mailbox that is gone, the time left on a
mailbox that is nearly out, the two banners, the drawer of the admin panel,
a refused login, a message that says something went wrong - and in each,
every text and every icon was read out of the photograph (in its colour,
against what is under it) and set against what WCAG asks: 4.5:1 for a
text, 3:1 for a large text and an icon. In the colours of 1.9.0 some thirty
places were short of it, the least at 1.04:1; in ten more a control that
could not be used had a name that could not be read either. Now none is
short of it, and the least of them is 4.83:1.

### Fixed

- **The button "Back to the inbox" of the About page could not be read.**
  The links of a text that is read are in the colour of the accent; the
  rule that colours them was written on the block of the text
  (`[&_a]:text-primary`), which made it heavier than the button's own
  class - and the button is a link, so its white name was turned to indigo
  on an indigo button: 1.09:1 in the light theme, 1.04:1 in the dark one.
  The rule is of no weight at all now (`:where`): a link keeps the colour
  its own classes give it. The button is white on indigo again, 5.3:1;
  with the pointer on it, 4.97:1.
- **The amber was too light for a text** (4.2:1 to 4.5:1): the banner that
  says the site is opened under another name than its own, the line of the
  admin panel that says maintenance is on, and the time left on a mailbox
  that has under half an hour. It is one step deeper (30 % lightness, was
  35): 5.3:1 to 5.7:1.
- **The blue was too light for a text on a phone** (4.1:1): the two notes
  at the top of the API reference, where the tint of the page is strongest
  (28 % lightness, was 32): 4.9:1.
- **The red and the green had no room to spare on their own tint** (4.6:1
  and 4.5:1: the "Live" chip on an address, the badges of the admin panel
  and of the API page, what says a mailbox is not there any more, what
  says the list could not be loaded): a step deeper each (43 % lightness,
  was 47; 21 %, was 24). 4.8:1 and more.
- **Grey text on a tinted ground was too light** (4.24:1 to 4.49:1): the
  lines under the features of the About page, the time and the second line
  of the row that is open, the pages of the short and the permanent
  mailbox. The grey is one step deeper (40 % lightness, was 44): 4.9:1 on
  a tint, 5.9:1 on a card.
- **The names of the groups in the sidebar of the admin panel** ("Mail",
  "Domains", "System") were 3.42:1 in the light theme: written at 80 % of
  the grey. In the whole of it: 5.9:1.
- **The initials of a sender** were 4.3:1 to 4.7:1 on six of the eight
  colours (teal, sky, green, rose, orange, fuchsia). The lighter end of
  each of the eight is 4.9:1 at least now.
- **A button that cannot be used just now** was the main button at half:
  white on the light indigo that was left of it, 1.52:1 ("Add", "Import",
  "Create token" in the admin panel); the arrows of a pagination 2.03:1
  (2.72:1 in the dark theme), "Log in" with nothing typed 3.37:1. Such a
  button is grey now, with its name to be read: 5.6:1 and more.

### Changed

- **The chip of the tab in use is a little deeper** for the short mailbox
  (white on it 5.1:1, was 4.8) and the permanent one (5.0:1, was 4.6).
- **The main button, with the pointer on it, is let up by 6 %**, not 10:
  white next to its name was 4.64:1 there, now 4.97:1. The band of light
  that crosses it is as before.

### Unchanged

- No text, no key, no request: nothing of the behaviour, of the API, of the
  mail sandbox, of the DOMPurify configuration, of the rule that leaves out
  files from other servers, of the CSP, of the nginx configuration or of
  the access-log redaction. The colours of the dark theme are as they
  were, but for its buttons that cannot be used.

## [1.9.0] - 2026-12-07

Three things were said of 1.8.1: the switching of the tabs went only ever
from the left, there was little on the page, and there was still little
movement. The first had one cause - the header, the footer and the bar at
the bottom were made again at every change of page - and that is changed at
the root: they are now the layout of the public pages and stay while the
pages change, which is what lets the chip of the mailboxes glide from the
tab that is left. On that, the page comes in from the side the visitor is
going to; the list is in days, an empty mailbox says what to do and the
reading pane what there is to know; and the page moves where there is a
reason to. Each movement was measured as it happened (frame by frame, in a
headless browser), and each is still under "reduce motion" - measured the
same way.

### Added

- **The page comes in from the side the visitor is going to.** Going on to
  the next of the three mailboxes, the page comes in from the end of the row
  of tabs (40 pixels in 520ms, fading in as it comes); coming back, from the
  other side; in a page that reads from the right, the other way round.
  About, the API reference and Privacy lie past the three: gone on to from
  any of them, come back from. The header, the footer and the bar at the
  bottom do not move. On the first page of a visit the page only fades in,
  as before.
- **The list is in days.** "Today", "Yesterday", then the day of the week
  (up to six days back), then the date - in the language of the page, by the
  visitor's own clock. The name of the day stays at the top of the list
  while the mails of that day go under it, and goes to the next mail of the
  day when the first one is deleted.
- **An empty mailbox says what to do.** The list, under "No emails yet",
  offers "Copy" - the address, at hand where the first mail will come. The
  reading pane says how the mail gets there, in three steps with an arrow
  between them: copy the address, give it to the sender, read it here (the
  line under each step is left out from 1024 to 1280, where the pane is the
  narrow side of the window).
- **The reading pane, with mail in the list and none opened, says three
  things to know about reading here**: that the list refreshes by itself
  (when it does), that images from other servers stay hidden, and that the
  original of a mail can be downloaded - each on a chip.
- **A line under the address of the temporary mailbox** ("No sign-up needed.
  The mail goes when the address expires."), as the short and the permanent
  mailbox have: the card is as high on the three pages.
- **Movement, where there is a reason to it:**
  - *The chip of the header* glides from the tab that is left to the one
    that is chosen, 560ms with a small stretch on the way, and takes the
    colour of the one it comes to as it goes; on a page that is none of the
    three it fades out where it is, and comes back there.
  - *The bar at the bottom of a phone* has a wash of the colour of the
    mailbox under the name of the one in use, which glides the same way.
  - *The header lifts* once the page is scrolled under it: a shadow under
    it, its line whole.
  - *A mail opens in order*: its head, then its badges one after the other
    (50ms apart), its attachments, and the mail itself a little after.
  - *The bar of the row that is open* grows from its top edge; the picture
    of a sender grows a little under the pointer; the count of the list pops
    when it changes.
  - *The empty mailbox that listens*: every 5.2 seconds a letter comes in
    from the corner above the tile, and the tile takes it in - a dip, and
    back (the rings that spread out from it are as before).
  - *A breath of colour* behind the tile by the address (a cycle of 3.6
    seconds), and *two soft spots of colour* far apart in the background of the
    page that are never quite still (one in 26 seconds, the other in 34).
    Only their transform and opacity move.
  - *A band of light crosses the main button* once each time the pointer
    comes over it.
  - Under "reduce motion" all of that is still, or a fade of 100ms: with the
    setting on, the empty page has no animation running (seven with motion
    as usual), and a change of page is the fade alone.
- **Ten new texts**, in the sixteen languages.

### Fixed

- **The chip of the mailboxes could only ever come in from the left.** The
  header was made again at every change of page, so the chip had nowhere to
  come from: going from the third mailbox to the second, it came in from the
  first, from the left edge of the row. It glides from where it was.
- **The header, the footer and the bar at the bottom came up again at every
  change of page**, each fading in once more, the header with its chip.

### Changed

- **The footer stands at the bottom of the window** on a page shorter than
  the window (it stood right after what the page had, with the page's
  ground empty under it): on a desktop, on the pages of one who has no short
  or permanent mailbox yet.
- **The page is cut at its sides while a page comes in from one of them**
  (`overflow-x: clip` on what the page puts in the middle): for the moment
  of the slide it stood past the edge of the window, which was a scrollbar
  along the bottom of a phone.
- The line under "Emails you receive will show up here" ("Copy the address
  above…") is gone: the three steps say it.

### Unchanged

- Nothing of the API changes but its version; the mail sandbox, the DOMPurify
  configuration, the rule that leaves out files from other servers, the CSP,
  the nginx configuration and the access-log redaction are as they were.
- The admin panel and the setup wizard are not in the group of pages whose
  shell stays: they have a shell of their own, and are as they were.

## [1.8.1] - 2026-12-06

What stands beside what is on one line. An empty inbox showed its two empty
states at two heights and in two sizes; the search for everything of that
kind found the first lines of the two panes on four different ones, the time
of a mail at another place in the rows that were read than in those that
were not, the controls of the address in two heights and two shapes, the
mailboxes of the header anywhere but over the middle, and in the admin panel
a page title a little above its actions and the numbers of a row of cards
each on a line of their own. Each was measured in a headless browser before
it was changed - the header at seven widths in each of the sixteen
languages, every tile and every icon that stands beside a text, on every
page - and is measured the same way after.

### Fixed

- **The two empty states of an empty inbox were not on one line.** The list
  says "No emails yet" and the reading pane shows a tile of its own: the
  list's tile was 72 pixels and stood 168 above the pane's, which was 64 -
  each in the middle of its own half, the list's under its heading and its
  search field. Both are the same tile of 64 pixels, on the middle line of
  the window, with the same two lines of text under it. With a list that is
  empty the pane says what will come there ("Emails you receive will show up
  here") instead of asking for a mail to be chosen; on a phone, where the
  list is only as tall as what is in it, the list keeps a height for it.
- **The first line of the two panes was four.** The title of the list and its
  refresh button, the subject of the open mail, the picture of its sender and
  the controls at the end of the row (HTML / plain text, download, delete)
  were each on the middle of a line of their own: the subject 4 pixels above
  the title, the picture 4 below it, the controls 2 below it; on a phone the
  subject, the way back and the picture at 26, 30 and 34. They are one line,
  36 pixels from the top of each pane to its middle. The search field of the
  list and the download link of the pane are 36 pixels high like every other
  control in the window (they were 40).
- **The line under the head of the list and the line under the head of the
  mail**, across the divider between the two panes, were 18 pixels apart. The
  head of a mail is at least as tall as the head of the list, so that the two
  are one line where the subject is of one line, as most are; a longer
  subject makes the head higher, and its line says so.
- **The time of a mail in the list** ended 20 pixels further from the edge in
  a row that was read than in one that was not (the dot of an unread mail
  took its place only where there was one), stood 2 pixels lower in a row
  with an attachment, and the dot stood 3 pixels under the digits beside it.
  Every row has the place of the dot, the paperclip is part of the line of
  the time, and the dot is on the digits.
- **The controls of the address were of two heights and two shapes** (36 and
  40 pixels; corners of 8 beside two chips that are round). All are 36
  pixels and round.
- **The three mailboxes in the header stood wherever the room between the
  name of the site and the rest left them**: at a width of 1440, 114 pixels
  to the left of the middle of the window in Chinese and 96 in English, and
  140 to the right in Arabic, which mirrors the header. The header is three
  columns, the two at the sides of the same width: the mailboxes stand on
  the middle line of the window in all sixteen languages, and the name of
  the site is not cut short to make room. The three other pages come in
  where there is the room for them: from 1280 in the languages whose words
  are short, from 1440 in German, Spanish, French, Japanese, Portuguese,
  Turkish and Vietnamese, from 1536 in Russian, whose name of the language
  comes at 1920.
- **The picker of the short mailbox page** ("the domain of the new
  mailbox"): its name stood above it and the picker was 320 pixels wide at
  the left of a row with the rest empty. The name stands beside the picker,
  on its line (above it on a phone), and the picker is 36 pixels high like
  the controls above it.
- **The dialog of a new address was narrower than every other dialog** (448
  pixels against 512): the name of the domain was cut short in its picker
  ("tempmail.exam…"), and the line under the field ended with its last
  characters alone. It is as wide as the others, and the picker takes what
  the name of the domain needs - up to three fifths of the field, where it
  was two: on the permanent mailbox page's card the name was cut short too.
- **The box that shows the token of a permanent mailbox** was 34 pixels high
  beside a button of 36.
- **A tile beside a title was not on the line of the title**: the twelve
  features of the About page (the tile's middle 6 pixels under the line's),
  the six steps of the setup wizard (8), the three points under the title of
  the short and of the permanent mailbox page (a pixel and a half).
- **A subject of two lines was broken as it came** ("Your verification code
  is / 824193"), and a paragraph could end with a character and its bracket
  alone under a full line ("…（含短期域名邮 / 箱）。", under a title of the
  dashboard). Titles of two lines are broken in balance, and the last line of
  a paragraph is not left short - where the browser knows how; the others
  break the lines as they always did.
- **What is shown while the mail is on its way.** The rows that stand for
  the list while it loads were of another shape than the rows (65 pixels
  against 67, without a time or the place of the dot), and what stands for a
  mail that is being opened stood in the middle of the pane while the mail
  comes at the top. Both have the shape and the place of what they stand
  for, so that nothing moves when it is there. And while the list is loading
  for the first time the pane asks for no mail to be chosen (it asked, of a
  list that had none yet).

### Admin panel

- **The title of a page and what can be done from it.** The actions stood at
  the top of the title's box, their middle 2 pixels under the line of the
  title (4 on a phone). They are centred on that line; on a phone they stand
  under what the page is about.
- **The cards with a number.** The label of a card and the tile of its icon
  are centred on each other (the tile's middle was 8 pixels under the line
  of the label), and in a row of cards the labels begin on one line and the
  numbers stand on one line: a label that wraps to two lines makes the row
  of the labels higher for every card beside it. (Before, its number stood
  36 pixels lower than its neighbours - on a phone, where two cards share
  the width, and at 1024 in German, French and Russian.)
- **Two pages had an icon in the title of the page** (the rate limits and
  the permanent addresses) where the other eight have the title alone, and
  **the refresh button of the rate limits** was an outlined button where the
  other pages have the plain icon button.
- **"Run cleanup now" under the retention of a permanent mailbox** was of
  one line, and on a phone in German it stood 70 pixels out of its card. Its
  label wraps.

### Unchanged

- Nothing of the API changes but its version; the mail sandbox, the DOMPurify
  configuration, the rule that leaves out files from other servers, the CSP,
  the nginx configuration and the access-log redaction are as they were.
- No text was added in the sixteen languages but the two lines of the empty
  reading pane; both were translated by a machine and are worth a look.

## [1.8.0] - 2026-12-06

The admin panel is built as a panel: a navigation in four groups that folds
to a row of icons, a drawer on a phone, the same table, search and pages on
every list, and its seventeen questions asked in a dialog of its own instead
of the browser's. The list of mails goes past its first fifty, and what the
way through the code had left for later is done.

### Added

- **"Load older emails" at the end of the list.** The list was the newest
  fifty mails and no more: what was older could not be reached from the
  page. The page after what is on screen is taken on request, as often as
  there is one; a refresh or a search asks again for the pages that were
  asked for before.
- **The list of steps on the setup wizard.** The six things to fill in are
  in three steps - who may finish the setup, what takes mail here, and what
  can be left as it is - with the steps beside them (over them on a phone):
  each says when what it needs is there, and goes to its step.
- **The token of the panel can be shown as typed** on the page of the form:
  a key pasted in wrong is easier to see than to guess at behind dots.

### Fixed

- **Leaving a mailbox was not asked about.** "Sign out" of a permanent
  mailbox and "New mailbox" over an open short one drop the access token,
  and with it the way back in: each asks first.
- **On a phone the page under the reading pane was still reached by Tab.**
  The pane covers the screen, and the list, the address, the header and the
  bar at the bottom behind it took the focus and were read by a screen
  reader. Everything around the pane is inert while it is open; dialogs and
  messages are not.
- **The original of a mail was a window opened by script**, which the
  blocker of pop-ups stops unless it is a plain click. It is a link that
  downloads, named by the day the mail came; an attachment downloads with
  its own name.
- **The setup wizard**: a switch of language asked the server again whether
  the instance was set up; what the server found wrong with what was given
  came as raw JSON (it is a sentence now, field by field).
- **A test on the API page that got no answer left every "test" button
  waiting for good** (each waits for the one on its way). It is given up
  after twenty seconds, where the browser can.
- **In the admin panel:**
  - **A change could be asked for twice.** Two clicks on "add" added the
    domain twice, and the switches of a domain (on, private) could be sent
    in both directions at once. A change on its way is not asked for again
    until its answer is in.
  - **"Refresh" on the settings and on the rate limits threw away what was
    changed on the page**, without a word. It asks first when there is
    such a change.
  - **The rate limits**: a field that was refused was said in a line above
    the form; it is marked at the field, with the reason.
  - **"0 = unlimited" in a sentence that did not say so**: with no storage
    cap, the cleanup page said "the storage cap (0 MB)". It says that no
    cap is set.
  - **The categories of the short domains were told apart by their place**,
    so a row that was moved took what was typed in the row of its new
    place. Each row keeps a name of its own.
  - **On a narrow phone the column of a domain in the short domains was
    squeezed to a few pixels** wide, a letter on each line. It keeps a
    least width, and the table scrolls inside its frame.
  - **The page of the mails had a heading of the fourth level under one of
    the first**, and four tables had column heads that did not say they
    were.

### Changed

- **The admin panel has a shell of its own.** The pages stand in four groups
  (Overview, Mail, Domains, System) in a sidebar that folds to a row of
  icons - as it was left, it is remembered - and the bar above the page
  says which page it is. On a phone the navigation is a drawer from the side
  of the page that reads first, in place of the strip that scrolled
  sideways.
- **The seventeen questions of the panel** (delete this mail, this address,
  this token, this mailbox, these domains; disable; make private; run the
  cleanup; make the key again) are asked in the panel's own dialog, in the
  language of the page, to be left with Escape, and the focus goes back to
  what asked. They were the browser's `confirm()`.
- **One table, one search, one set of pages on every list**: the same frame,
  a head that stays over the rows, bars while the list is on its way, a way
  of saying that there is nothing; a search box whose Enter asks and whose
  cross clears; pages with chevrons. The browser's selects and checkboxes
  are the panel's own.
- **The dashboard**: the numbers roll to their values; the two charts are
  pictures (SVG) whose columns grow from the ground with round tops, are
  said by the pointer, by a finger and by the arrow keys, and read from the
  right in a language that does; the bars of the server's use have the
  colour of how full they are and say their share.
- **The short domains are in four parts**: the numbers, the settings and the
  categories, adding and the lookup of a mailbox, and the list of domains
  with its filters above it. The domains page has its forms beside its
  table from xl on.
- **The page of the maintenance notice** is in the colours of the panel, in
  both themes, with the sign on the tile of the brand; it asks nothing of
  anywhere.
- **Twenty-five new texts, in the sixteen languages.**

### Unchanged

- No request to the API changed, and none of the security properties (mail
  sandbox, HTML sanitizing, blocked remote images, CSP, nginx configuration,
  access-log redaction). The change is in `web/`, apart from the version.
- No per-IP limit and no `create_per_minute` limit is enabled on any
  installation by this release.

## [1.7.2] - 2026-12-06

The mail takes the room it has, the three mailboxes have a colour each, and
what was wrong on the way through every file of `web/` is put right. Two
things were seen on the live site: a mail was read in a small box with the
reading pane empty below it, and everything on the site was the same indigo.
The rest came out of going through the code and of checking each page in a
headless browser at window widths from 320 to 3840 pixels, in both themes,
in Arabic from the right, and in all sixteen languages.

### Fixed

- **The body of a mail did not take the room of the reading pane.** The frame
  that shows a mail's HTML was laid out by itself, and a frame on its own is
  150 pixels high: the mail was read in that box, scrolling inside it, with
  the pane empty below it - on every screen. The frame is now a column that
  fills the pane, and takes what the subject, the sender and the badges leave
  of its height. A mail in plain text is shown the same way.
- **A mailbox the server no longer had was asked for for ever.** Whether a
  404 meant "this mail is gone" or "the mailbox is gone" is told by one more
  request, to `/info`; the error of that request did not say what the server
  had answered, so every 404 read "the mailbox is still there". A mailbox
  that was removed is now left with a message, and the saved token goes. A
  mail that is gone (deleted elsewhere) is said too, and its row leaves the
  list.
- **A name the server refuses was reported as `[object Object]`.** On the
  permanent mailbox page a name of two letters, a reserved name or one with a
  character that is not allowed got the server's list of errors printed as
  an object. There is a sentence now, in every language.
- **What a form had to say was said at the top of the page.** On a phone the
  create and login forms of the permanent and of the short mailbox are a
  screen below the top: the message is shown in the form it is about.
- **Searches and open answers that arrived late.** A slow search landing
  under text that was changed since, a poll landing in the middle of a
  search, a second mail clicked before the first was shown: the answer that
  belongs to an earlier request is left alone now. A search is not left
  standing over a new mailbox either - the box and the list start empty.
- **The list was drawn again at every poll.** Each poll brought the newest
  mail back as a new object, and with it a new array: every row was rendered
  again every 15 seconds. Nothing changed means the same array now. And a
  mail that was read here, before the server was told, no longer comes back
  as unread.
- **The number of unseen mails in the tab title never went.** It went when
  the tab was hidden and shown again, and at no other time. It goes when the
  window is looked at again and when a mail is opened.
- **The Enter that ends an input in a Chinese, Japanese or Korean IME did
  what a plain Enter does.** It searched, or logged in, with what had only
  been typed so far. In the search box, in the token fields and in the admin
  panel's search fields.
- **The rotation of a mailbox whose time was up.** Two things asked for a new
  mailbox at once (the tick that found the time up, and the list that got a
  404). After a rotation that failed there was a request and an error message
  at every tick for as long as the tab stayed open: there is one attempt at a
  time, and after one that failed the next waits a minute, then twice as long
  each time, up to fifteen. A name half typed in the dialog of a new address,
  or a sub-domain that is not valid, is no longer taken along into the
  rotation.
- **A request with no answer kept the page waiting for good.** Reads are
  given up after 20 seconds (where the browser can), and the page says so.
  Nothing that changes anything is ever cut off.
- **Remote images: the ways around the rule are closed.** A remote image
  tells the sender that the mail was opened, and they are left out unless the
  site allows them or the visitor asks for them in one mail. These were not
  seen: a tab or a newline inside the scheme (`ht&#10;tps://…`), which the
  browser drops; a `srcset` with an image from the mail first and one from
  another server after it; an image with a relative address or a scheme the
  browser does not know; and in a style sheet or a `style` attribute, `url()`
  written with an escape in its name (`u\72 l(https://…)`), an `@import` or
  an `image-set()` written so, and a font face that points at another server.
  Each was asked for by the browser in a headless run; none is now. What is
  found is cut out of the sheet as written - the rest of the sheet is left in
  its own characters.
- **An image inside the mail, in quotes, was taken out.** `url("data:…")`, as
  mail templates write a background image, was dropped with its declaration:
  the rule looked for `data:` right after the parenthesis and found the quote.
  It stays now, as the one without quotes always did.
- **In Arabic the pieces of the address were laid out from the right.** The
  name, the `@` and the domain are three pieces side by side, and in a
  language that reads from the right they came out as `com.example@name`.
  They keep their order; the address stands at the right, where the text of
  the page begins.
- **In Arabic a sender or a subject that did not fit was cut at its
  beginning.** Latin text in a line that overflows to the left loses its
  start: a sender showed as `…eft out · images@tracker.example`. The name
  and the address are two pieces now, the address giving way first, and the
  subject is cut at its far end in whichever language it is written.
- **The date of a mail was in the language the browser was made in**, not the
  one chosen on the page; on a phone a long address cut it off. The date
  follows the page's language, and goes on to the next line when there is no
  room.
- **A failed SPF or DMARC check was not red.** Only a pass had a colour of
  its own; a fail looked like "none". A fail is red, "none" and the rest are
  grey.
- **On the pages that are not a tab (About, API, Privacy) the header showed
  an empty chip**: the first tab was taken as the open one. There is no chip
  there now.
- **The bar at the bottom of the screen on the narrowest phones.** In French,
  Russian and Japanese, at 320 and 360 pixels, the labels of the three
  mailboxes ran out of the bar. They go on to a second line inside it.
- **The notice about reaching the site by another name was cut short** on a
  phone, with the address to go to under the ellipsis. It wraps.
- **A copy that failed said nothing** (a token that is shown once was lost in
  silence): there is a message. And when the library of messages did not load
  once, every message of the page was dropped for good: it is tried again.
- **Where the browser refuses its storage** (a private mode that allows none)
  the reading of the saved address threw, and the page stood on its skeleton.
- **The short mailbox page showed the page of one who has no mailbox** until
  two answers had come, to one who has one. What was saved is read first.
- **Two requests in the same instant** (Enter twice, before the busy button
  was drawn): creating, logging in and rotating are refused the second time.
- **The token fields are typed in a monospace font, the titles of dialogs
  start at the side the page reads from and have room for a second line.**

### Admin panel

- **Settings that are switches showed "off" when `config.yaml` did not name
  them.** Five of them are on unless the file says otherwise (allowing
  custom usernames, the API documentation, the panel by IP, CORS with
  credentials, and creating addresses over the API): the page showed them
  off, and a save - of anything - wrote them as it showed them, turning each
  one off. Without `web.hostname` such a save was refused altogether, since
  the panel may not be reached by IP then. The server now tells with the
  file what is in force for each switch the file leaves out (`defaults`, an
  addition to the answer of `GET` and `PUT /api/v1/admin/config`), the page
  shows that, and a save sends only the switches that were changed.
- **The list of mails and the list of addresses.** The answer to an earlier
  request no longer lands over a later one; the detail dialog opens at once
  and says that the mail is on its way (there was nothing to see for the
  click until it had come); when the last row of the last page is deleted the
  page before is shown, not an empty one; "view in email management" on the
  addresses page arrives with the address to look for; the refresh buttons
  have a name; a network error is a message and not only a line in the
  console.
- **A page of the panel was blank until the server had answered**, on every
  page opened. Whether there is a token is known without asking; the page
  shows at once. The sidebar is as high as the screen with the banner above
  it, not a whole screen on its own.
- **`/admin` with a token that works goes on to the panel.** The page of the
  form was what one came to who was logged in already.
- **The dashboard** asks once per change and leaves late answers alone, stops
  asking for the usage while the tab is hidden, and its chart answers the
  arrow keys and the pointer in a language that reads from the right.
- **Short domains**: the form is not saved before its settings have come; the
  module being absent is told from a network error; a refusal is said on the
  page.
- **Domains**: a count that could not be made is said as such, not as 0; the
  pages have their roles, their column headers and names for the controls
  that have no text.

### Changed

- **A colour for each mailbox.** The temporary mailbox is indigo, the short
  mailbox teal, the permanent mailbox amber: in the tab of the header, on the
  tile of the address, on the selected row and the unread rows of the list,
  on the ring of the time left, on the empty state, and on the bar at the
  bottom of a phone.
- **Colours where they say something.** Every sender has an avatar in one of
  eight colours, the same for the same sender. The tiles of About, Privacy,
  the setup wizard and the lists under the titles of the mailboxes, and the
  statistics of the admin panel, are in the tint of what they say. An
  attachment's tile is in the colour of its kind (a PDF red, a sheet green, a
  picture violet, an archive orange). The primary button has a gradient, the
  tint at the top of the page three colours. Every pair of text and
  background was measured: 70 pairs, all at 4.5:1 or more, in both themes.
- **The footer lists the pages from the header's own list**, so that the two
  cannot differ.

### Unchanged

- The mail sandbox, the DOMPurify configuration, `target=_blank` with
  `noopener noreferrer`, the CSP, the nginx configuration and the access-log
  redaction are as they were. Remote images are left out more thoroughly,
  not less.
- No per-IP limit and no `create_per_minute` limit is enabled on any
  installation by this release: what a `config.yaml` says stays what is in
  force.

## [1.7.1] - 2026-12-05

Fixes of what 1.7.0 got wrong in the layout. Two were seen on the live site;
the rest came out of going through every page in headless Edge and Chrome at
window widths from 360 to 3840 pixels, heights down to 330, and in all
sixteen languages.

### Fixed

- **The language menu was covered.** It was laid out inside the header, and
  the reading pane of the inbox stood over it: from lg on the pane is an item
  of the grid, and `z-index` counts for a grid item even when it is not
  positioned - so the 40 it carries on a phone put it above the header and
  its menus. The menu is now carried to `<body>` and put on the screen by the
  place of its button. It hangs from the edge of the button, turns over when
  there is more room above, stays inside the screen, and takes no more height
  than there is - it scrolls inside that - while on a phone it leaves the bar
  at the bottom of the screen free. Tab goes on from the button, as it would
  have without the menu.
- **The list of mails could not be scrolled where it was.** The list was
  never shorter than the mails in it. On a desktop the window, and with it
  the page, grew with every mail instead of the list scrolling inside the
  window; on a phone the list was cut at 62vh and the mails past that could
  not be reached. Each side of the window is now kept out of the window's own
  size from lg on, and the list takes the height of its box and scrolls
  inside it. (The pane keeps no `z-index` there either, so it no longer
  stands over the header when the page is short.)
- **A row of the list wider than the list.** A row is a grid of one column,
  for the way it folds when a mail is deleted; left to size itself, the
  column was never narrower than what was in the row. A sender or a subject
  that does not break made the row wider than the list, on every screen: the
  time was pushed out of the row, the subject was cut off without an
  ellipsis, and the list had a scrollbar along its bottom. The column's
  least width is nothing now, and a long subject ends with an ellipsis.
- **A narrow column on a wide screen.** The page was pinned at 72rem: on a
  3440-pixel-wide screen it stood as a column a third of the width. The app -
  the header, the inbox, the footer - now takes the width of the screen with
  3rem off each side, up to 160rem. The list is wider the wider the screen is
  (up to 22rem, 25rem, 27rem and 30rem from lg, 1536px, 1920px and 2560px on);
  a mail is read in a column of at most 72rem in the middle of the reading
  pane; the API reference keeps to a column of 96rem; text pages are as they
  were.
- **The reading pane in Arabic.** The shift that keeps the pane off the
  screen under lg came after the open state and after the screen size, so in
  a language that reads from the right the pane stayed off the screen when a
  mail was opened on a phone, and was moved out of the window on a desktop.
  The shift is now set by one rule of the stylesheet, with a variable for the
  direction.
- **The header from 768 to 1023 pixels.** There was not the room for the tabs
  together with the rest, even in Chinese: the labels were broken into a word
  a line, and in Arabic the theme switch was off the screen. The bar at the
  bottom of the screen with the three mailboxes now stays up to lg, and the
  header has the tabs from lg on. The three other pages are in its "more"
  menu under xl and the name of the language shows from 2xl on: in Russian,
  German and Japanese there was not the room for them under that. Nothing
  spills from the header now in any of the sixteen languages from 360 to
  1920 pixels.
- **An address cut short on a phone.** A long address ended with an ellipsis
  on the short and on the permanent mailbox page. It goes on to a second
  line now - after its `@` or one of the dots of its domain, with the two
  lines about as long.
- **Admin panel: the list of mails.** The columns of the sender and of the
  recipient may take 18rem instead of 200px, so that an address is not cut
  short while the table has the room.

### Unchanged

- No request, no decision and no refusal changed, and none of the security
  properties (mail sandbox, HTML sanitizing, blocked remote images, CSP, nginx
  configuration, access-log redaction). The changes are in `web/`, apart from
  the version.

## [1.7.0] - 2026-12-05

The web panel is rebuilt. What a visitor does with it is what it was - every
request, every decision and every refusal is where it was - but it is no
longer a default template with three copies of the same page: there is a
design system, two complete themes, motion where it says something, and the
pages are built from shared components. The admin panel is re-skinned on the
same tokens; its layout and its own components come in 1.8.0.

### Added

- **Two themes, light and dark.** The panel follows the system until the
  visitor chooses, and remembers the choice. The switch spreads out of the
  button as a circle where the browser has the View Transitions API, and is
  instant elsewhere. The `theme-color` of the browser chrome follows.
- **Motion, 150–400 ms, and nothing that keeps running for decoration.** The
  page fades in, the cards rise, the rows of the list enter one after the
  other; dialogs, menus and the picker fade and zoom in and leave faster; a
  mail that arrives folds open and is washed with the accent for a moment, a
  mail that is deleted folds up; copying turns the icon into a check mark;
  the last page of the setup wizard draws its check mark. Under
  `prefers-reduced-motion` everything only fades, in 100 ms, and the two
  loops that remain (a spinner, the rings of an empty inbox that is
  listening) keep their meaning. It is CSS animations and transitions - no
  animation library.
- **The inbox as one window.** The list and the reading pane are one card,
  the address above it is the first thing on the page, with what is done to
  it next to it (copy, a new mailbox, the switch for automatic refresh, the
  time that is left as a ring). On a phone the list is the page and the
  reading pane covers the screen, with a way back. The window takes the
  height the page leaves it instead of a height worked out from the screen.
- **Toasts and confirm dialogs.** A native `alert()` is gone from the user
  side and from the admin panel, a native `confirm()` from the user side; the
  admin panel keeps its own `confirm()` until 1.8.0.
- **Pages that were missing:** a 404 page and an error page in the design of
  the panel, and a favicon. Every page sets the title of its tab, in the
  language of the page, with the mail that arrived unseen ("(2) Inbox").
- **For a keyboard:** a row of the list can be focused and opened with Enter,
  the arrow keys move between rows, Escape closes what is open. A dialog
  gives the focus back to what opened it - and after a mail is deleted, to
  the mail next to it. Every label names its input and every button that is
  only an icon has a name. Text keeps a contrast of 4.5:1 or more in both
  themes.
- **API documentation page:** every endpoint with its method, a button that
  runs it against this installation, a `curl` line with a copy button, and a
  list of the sections that stays in view. Code reads left to right in every
  language.
- **Loading on demand.** The dialogs, the domain picker and the toaster are
  fetched when they are first needed (or when what opens them is pointed at).
  When their files cannot be fetched - offline, or after a new release - a
  notice stands in their place with a button to reload.
- **CI builds the panel:** a `build-web` job runs `npm ci`,
  `tsc --noEmit` and `npm run build` on every push.

### Changed

- **Every colour is a token** (`success`, `warning`, `info`, the chart
  colours) in both themes; nothing in the pages says a colour of its own.
  The frame of a mail is dimmed a little in the dark theme, so that a white
  mail does not glare; a remote image left out is replaced by a notice that
  has the colours of the theme.
- **The setup wizard and the login of the admin panel** are in the design of
  the panel; the ten pages of the admin panel use its tokens, buttons,
  inputs and toasts, with their layout as it was.
- **Texts:** what was English in every language is translated now (Close,
  the name of the theme switch, the title of the mail frame, the units of
  the time left, the footer). The new strings are in the sixteen languages;
  the fourteen other than English and Simplified Chinese are machine
  translations and want a review.
- **The permanent mailbox confirms a 404** through `/info` before it gives
  up its address, as the temporary mailbox already did: a single answer of
  "not found" from one request is not proof that the address is gone.
- **Size:** the first load of the home page carries 297 KB of JavaScript
  (gzip), 30 KB more than 1.6.32, and 12 KB of CSS (5 KB more).
- **Dependencies:** `tailwindcss-animate`, `class-variance-authority`,
  `sonner`, `geist`, and the Radix packages for select, switch, checkbox,
  alert dialog, separator, avatar, label, toggle group and slot.

## [1.6.32] - 2026-12-05

### Fixed

- **nginx: a dotfile or a source map is refused under `/admin`, and by the
  address too.** The two refusal rules of 1.6.30 are regex locations, and
  nginx never looks at those when the location that matched is marked `^~` -
  as the admin panel's was: a file placed under `/admin` was served. The
  catch-all server, which answers a request by address when access by address
  is off, had no refusal rules at all. Nothing was exposed - the build puts no
  such file there - but the rule did not hold what it said. The admin panel's
  location is a plain prefix location now, the catch-all writes the rules as
  well, and `web/scripts/check_nginx_config.py` has the configuration
  generated in all eight modes and reads it back; it runs in CI.
- **The example `.env` file names `PROXY_PROTOCOL` and `REMOTE_IMAGES`.** The
  README and the compose file had them since 1.6.30; the file that is copied
  to `.env` did not.

## [1.6.31] - 2026-12-05

### Fixed

- **API: `opentelemetry-api` is pinned** (`1.45.2`, the version the running
  installations have). It is a dependency FastAPI 0.165 installs on its own
  and calls with positional arguments. 1.46.0, put online on 2026-12-04 at
  17:20 UTC, made them keyword-only, and until its 1.46.1 four hours later a
  fresh install answered every request with a `TypeError` - the CI run of
  the previous release went red over it with nothing changed in the tree. An
  installation built from the 1.6.30 package in those four hours does not
  work and has to be built again; the ones built before and after are not
  affected.

## [1.6.30] - 2026-12-05

A full audit of the service - what it does and where it can be broken - over
the mail server, the API, the web panel, the nginx configuration, the
installer and the release process. Everything below came out of it.

### Security

- **MX: the structure of a mail is walked before the MIME parser gets it.**
  The parser had no limits of its own. A message with more parts than
  `max_mime_parts` was counted only after every part had been allocated, one
  nested deeper than the limit was parsed to its end, and the stray bytes of
  a base64 part were collected one error per byte, without bound. A walk over
  the message (`mx/mime_walk.go`) now counts parts and nesting exactly as the
  parser will find them and caps both before anything is allocated; a message
  past the caps is refused with a 552 instead of being parsed anyway, and the
  stray bytes of a base64 part are replaced rather than collected. The walk
  refuses the rare message whose boundaries it cannot tell apart the way the
  parser will read them (554), rather than guessing. On the final code it was
  checked against the parser on 4 million generated messages in 100
  structured families and 60,000 random ones, and with stray bytes in base64
  parts on 240,000 more (about 100,000 of them cleaned by the walk, 3,000
  refused); every cleaned copy decodes to exactly what the parser finds in
  the original. Cost: a 25 MB message nested to the limit takes 0.7-0.9 s in
  the worst case, a realistic base64 attachment about 40 ms, and a message
  past the part cap is refused in about 50 ms.
- **MX: a message is no longer cut off for taking longer than 30 seconds.**
  The library's read timeout started when the DATA command arrived and was
  the whole message's time, so a large mail on a slow line was dropped midway
  and its sender retried until it gave up. The deadline now follows the
  bytes: a sender that keeps sending is never cut off, one that stops is,
  after the idle time.
- **MX: lines up to 256 KB are taken.** The library's own limit is 2000
  bytes and applied to message lines too, so mail that was merely
  long-lined - a signature not folded, an attachment sent as one base64 line
  - had its connection dropped. A line past the limit is a 552: the message
  can never be taken as it is, and the sender must not keep trying.
- **MX: every statement to the database has a timeout** (15 s; a transaction
  that stores a message gets three), so a lock, a bloated table or a server
  that stopped answering cannot pin a session and the message it holds in
  memory for good. The storage-cap check reads the total in one goroutine at
  a time; a flood arriving with the cache stale used to start one full-table
  scan per delivery.
- **MX: a mailbox that expired or was deleted between RCPT and DATA is a
  permanent answer** (550) for that recipient, not an error the sender
  retries for days. The other recipients of the message still get their copy.
- **MX: values the sender controls are stripped of control characters before
  they reach the log** - a MAIL FROM domain, a DKIM `d=` tag, a DNS record,
  or an error quoting any of them could forge log lines. A rejected recipient
  is no longer logged together with the list of all accepted domains.
- **MX: the database password is masked when a start fails**, both in the
  line a YAML parser quotes back and in the connection error of the driver.
- **MX: `server.max_connections_per_ip`** (new; absent or 0 = off) caps how
  many SMTP sessions one source address may have open at once. It is meant
  for a listener that sees the client addresses (see the PROXY protocol
  below): behind a forwarder that does not pass them on, every client has the
  same address and the limit would apply to all of them at once.
- **PROXY protocol, off unless `PROXY_PROTOCOL=1`** in `.env`. Behind a port
  forwarder (frp, a load balancer in TCP mode) every connection came from the
  forwarder's address: the logs named one sender for all mail, and every
  limit per IP counted everyone as one client. With the header, the `mx` and
  `web` containers take each client's own address - in the logs, in the
  per-IP limits, in the nginx buckets. The MX reads the header on a
  connection's first read, so a client that connects and says nothing holds
  nothing up, and a header is waited for only 5 seconds. The forwarder has to
  send the header: a connection without one is closed.
- **MX: negative numbers in config.yaml are refused at start** where a minus
  was taken silently - as "no limit" for the message size, or as a typo
  everywhere else.
- **MX: a clean stop.** On SIGTERM the messages in flight get up to 8
  seconds to finish instead of being dropped, and the daily counters are
  flushed on every way out, a failed start included.
- **Web: images from other servers are not loaded when a mail is shown**, on
  every page that shows one - loading one tells the sender that the mail was
  opened, and from where. A notice above the mail offers "Show images" for
  that one mail; `REMOTE_IMAGES=true` in `.env` loads them for every mail as
  before. An image that a style sheet points at is left out as well. Media
  elements are removed from a mail altogether, along with the forms that
  already were.
- **Web: links in a mail open a tab of their own** (with `noopener`), where
  before a click did nothing at all: the frame the mail is shown in allowed
  no popups.
- **nginx: the access log cannot be made to write a mailbox token.** A token
  path with the slash written as `%2F`, with a doubled leading slash or in
  upper case reached the API and was logged as it came. The rules are
  checked by `web/scripts/check_redaction.py` (13 spellings covered, 15
  ordinary paths kept readable), which also runs in CI.
- **nginx: the setup wizard and the admin API get the brute-force bucket in
  every configuration.** With the docs off (the default) or access limited
  to the panel, `/api/v1/setup/` and `/api/v1/admin/` fell through to the
  roomy `/api/` bucket.
- **nginx: `Permissions-Policy` is sent with every page**, and a dotfile or a
  source map under the static root is not served.
- **API: a configuration reload is all or nothing, and refuses the example
  credentials.** A hand-edited config.yaml that brought back the example
  admin token or the example database URL used to put that public token into
  the running process for good, because the watcher only logs a rejected
  reload. A file that cannot be read leaves every setting as it was; a
  section written empty is read as empty, not as missing.
- **API: the setup wizard runs under the configuration lock and cannot be
  replayed.** A request that had waited for the lock used to apply a
  completed setup's key once more and overwrite the configuration; the key
  of a completed setup is refused now.
- **API: numbers have ceilings.** An integer setting above its ceiling
  (`max_message_size_mb` 1024, rate limits 1,000,000 and so on) is refused
  rather than stored. The admin token must be one a browser can send.
- **API: rate limit buckets per client.** An IPv6 address counts by its /64,
  the smallest block a provider hands out, and an IPv4 address mapped into
  IPv6 is that IPv4 address: a host could otherwise take a fresh bucket with
  every request. The table of counters forgets clients that have been idle
  for a window and holds at most 50,000 keys, where a flood of new addresses
  could grow it without end; past the cap new clients share one bucket.
- **API: `shortmail.create_per_minute` defaults to 20** for a configuration
  that does not name it. The queue hands the pool out in order, so a script
  creating without a limit walks through every domain of the pool and uses up
  the take quota meant for everyone. An installation behind a port mapper,
  where every client shares one address, should set it to 0 as before.
- **API: a database password with an `@` in it is masked whole** in the
  panel's configuration view; only the part before the `@` used to be.
- **API: request bounds.** An absurd page number is a 422 instead of a 500;
  the import limit of the domain pool counts names, not list items, so 5,000
  names in one item are one import; the wizard refuses a token that could
  not be sent.
- **Release: the package is scanned for what no list knows** - private keys
  of every kind, credentials in assignments and in URLs, tokens of well-known
  services, public addresses - on top of the configured identifiers; every
  file is scanned and one that cannot be scanned is refused; file modes come
  from git, whatever the build platform; the report names the file and the
  line, never the value.
- **CI: the lint rule set is named** (`api/ruff.toml`). Newer ruff releases
  switch more rules on by default, and the lint job had been failing over
  hundreds of findings in code that was never written against them. The six
  real ones they were hiding are fixed. Workflows run with read-only
  access and no stored credentials, on Go 1.26 (the version `mx/go.mod`
  asks for), and check the web sources too.
- **Installer: everything it creates is private from its first line**
  (`umask 077`), where config.yaml and `.env` held the database password and
  the admin token world-readable for the moment before their `chmod`. The
  first characters of a secret are no longer echoed. The server IP, the
  Let's Encrypt address and the path the script runs from are checked; the
  web port has an upper bound.

### Fixed

- **Web: the home page refetches at once when the search is cleared** (the
  list used to keep showing the search results until the next refresh), and
  says on the page when the list could not be loaded, with a retry; it used
  to look like an empty inbox.
- **Web, admin panel**: storage sizes are shown in the right unit (megabytes
  and gigabytes instead of a five-digit number of kilobytes); the
  mailbox list returns to page 1 after an address is created; a retention of
  0 days reads "No limit (emails are kept)" on both pages that show it;
  running the retention cleanup, cleaning up the short-domain module and
  disabling the selected domains ask first; each trend chart names its own
  busiest day (both showed the day with the most mail, with a number from
  another day); a wildcard domain is not offered for a permanent mailbox (the
  server refuses the literal); the polling of an issued certificate stops
  when the operator leaves the page; the token and key fields of the `/api`
  page are password fields.
- **Installer: the documented defaults work again.** Pressing Enter for the
  web port, the address lifetime, the message size or the maximum number of
  emails was refused as "must be a number".
- **Installer: a path with spaces** no longer breaks the certificate renewal
  script and its cron line.
- **Migration 011 can be run a second time** (`idx_short_domains_due`).
- **API: listing short domains without a suffix no longer scans the pool**,
  and saving a configuration with a section written empty no longer fails.

## [1.6.29] - 2026-12-04

### Added

- **`shortmail.mx_nameservers`: the DNS resolvers the MX check asks**, up to
  three IP addresses, on the module's settings card and in config.yaml; empty
  for the server's own resolver. Every check is one cold lookup, so with a
  large pool the resolver decides how long a round takes. Measured from one
  cloud host in China, 100 lookups in flight, three rounds of 500 ready names
  each: the path a container takes by default (the Docker resolver, which
  forwards to a public resolver abroad when the host has only a loopback
  resolver) answered 67-96 lookups a second and lost up to a tenth of them to
  timeouts; a public resolver in the country (AliDNS) answered 174-201 a
  second without one lost. Only the MX check asks these resolvers; receiving
  mail does not.

### Changed

- **The pool holds up to 500,000 domains** (it was 50,000). The module was
  measured at that size on a throwaway database of half a million domains;
  the figures below are from there.
- **The MX check works through a backlog in slices of 5,000.** The domains
  that were never checked come first - a fresh import, a domain switched back
  on by hand - then the longest overdue, so an import does not wait behind a
  large backlog. An import of up to 5,000 names is one slice and one
  transaction, and enters the pool as a whole as before. A slice whose
  lookups take more than 30 seconds (a zone that answers with timeouts) is
  written as far as it got. A pass used to read every due domain and write
  all of it in one transaction; it now holds one slice at a time.
  - The lookups run 100 at a time (it was 50): a lookup waits on the network,
    so more in flight means more per second.
  - An unanswered lookup is tried again after 2 minutes, then 8, 32, 128, and
    never later than the regular interval: a zone that stays silent costs no
    more than a healthy domain. After a slice in which most lookups went
    unanswered the checker pauses for 30 seconds.
  - The regular interval is spread by a tenth up and down, so the domains of
    one import do not all come due again in the same second.
  - The log reports the progress of a long round every 50,000 domains, and
    warns when a round outlasts `shortmail.mx_check_minutes`: the pool is too
    large for the interval.
  - The verdicts are written as arrays, one parameter per column, instead of
    a `VALUES` list of eight per row: 109 ms against 278 ms for a slice of
    5,000. The database side of a round is about half a second per slice;
    the lookups take 26 seconds for a slice on a fast resolver.
- **Where a domain belongs is stored with it** (`category` and `suffix` of
  `short_domains`), so that counting, listing and picking by category are
  index look-ups however large the pool is. On 500,000 domains: the admin
  stats 91-106 ms, the public status 71 ms when its ten-second cache runs
  out, the list by category 5-36 ms, and taking a domain of one category for
  a mailbox 0.6-0.9 ms. Matching every name on each request would have taken
  about a second at that size.
  - The list is still `shortmail.categories` in config.yaml. A process files
    the pool again, in the first request that finds another list, writing
    only the domains that moved; the leading worker files it once more every
    ten minutes. The first start after the migration files the whole pool:
    about a second for 30,000 domains, 16-25 seconds for 500,000.
  - A domain whose name ends with several suffixes of the list is filed under
    the first of them and is counted, listed and offered under that one (it
    used to be listed under each of them). The list can still be filtered by
    a suffix that is not in the list: that is matched on the name.
- **The mail server asks about one domain before it re-reads its set.** Mail
  to an address or a domain that does not exist used to make it re-read every
  ready domain, at most once a second; with half a million that is a quarter
  of a second each time, and such mail is common. It now looks up that one
  domain (0.3 ms) and re-reads the set only when the domain has become ready.
  It also reads the set less often as the pool grows: every 5 seconds up to
  50,000 domains, up to a minute from 600,000 on. Whether a mailbox exists is
  read from the database for each recipient, so no answer depends on the set.

### Upgrade

- Apply `db/migrations/011_short_domain_scale.sql` before the 1.6.29 images:
  two columns and indexes; 1.1 seconds on 500,000 rows, milliseconds on tens
  of thousands. The 1.6.28 images keep working with it applied.
- Then `git pull` and rebuild the `api`, `mx` and `web` images. The MX
  restarts for a few seconds; senders retry.
- With a large pool, look at `shortmail.mx_check_minutes`. A round takes
  about the number of domains divided by the lookups per second of the
  resolver: measured, 500,000 domains take about 45 minutes on a fast
  resolver and about two hours on the default path of a container in China,
  and 100,000 take 9 and 24 minutes. 60 minutes is enough for 100,000; for
  500,000 leave 240 or more.
- With hundreds of thousands of domains, name a resolver close to the server
  in `shortmail.mx_nameservers`.

## [1.6.28] - 2026-12-04

### Changed

- **Counting the pool by category no longer scans the pool once per
  category.** On a pool of 25,000 domains in four categories the admin stats
  took 1.1 seconds on every refresh of its page (every 15 seconds while it is
  open), and the public `/short` status, which every page load asks for, 0.95
  seconds each time its ten-second cache ran out. The names are now read
  once and filed in Python, by the rule itself: about 50 milliseconds for
  either on that pool. It grows with the size of the pool, not with the
  number of categories and suffixes.
  - The lists are still filtered in SQL. Their matches are `LIKE` on names
    stored in lower case instead of `ILIKE`, about twice as fast (the list of
    the domains in no category: 128 ms on that pool).
  - The log line of an MX check says how long the pass took.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.27] - 2026-12-04

### Changed

- **A wrong domain is looked at again three minutes after the check finds
  it, then only at its regular rounds.** A check that finds a domain's MX
  records not pointing here still switches it off at once and schedules a
  re-check; that re-check is now three minutes later (it was at least every
  30 minutes, for as long as the domain stayed wrong).
  - Recovered at the re-check: the domain is switched back on at once.
  - Still wrong at the re-check: it stays off and is looked at again only at
    its next regular check (`shortmail.mx_check_minutes`, 480 minutes by
    default), like every other domain.
  - The first check of a new import that goes wrong gets the same re-check.
    A lookup that gets no answer at all (timeout, SERVFAIL) is not a verdict:
    the domain keeps its state and is tried again two minutes later, as
    before.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.26] - 2026-12-04

### Fixed

- **The default dnshe category lists `xyz.ci`, not `xyz.cide5.net`.** That
  entry was two suffixes run together, `xyz.ci` and `de5.net` (in the list
  on its own since 1.6.23), and no domain ever matched it. A name that ends
  with `xyz.ci` belongs to dnshe from now on; nothing else in a pool moves.
  As with the other default changes, a list that was saved is left as it is:
  correct the entry there.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.25] - 2026-12-04

### Added

- **A fourth default category, `dynv6`**, with the suffix `dynv6.net`. It
  comes after ipv64, dnshe and Dynu; as with the others, this is the list a
  config without `shortmail.categories` runs with.
- **A mailbox can be created on a domain that is in no category.**
  `POST /api/v1/short/addresses` takes `uncategorized: true` in its body,
  alone: the queue picks among the ready domains outside every category,
  with the same quota. Giving it together with `category` or `suffix` is a
  422, as is anything but a boolean. With no category configured every
  domain is in none, which is then the whole pool.
  - `GET /api/v1/short/status` says whether such a domain is ready
    (`uncategorized`), and `/short` then offers "Domains in no category" in
    its select. A refusal of that request says so in its `detail`
    (`"uncategorized": true`), and the page has a message for it.
  - The status is counted in one query for every category, where it was one
    per category.
- **`/short` says what is different about these mailboxes**, in a card under
  the one to create: every domain of the pool is a registrable domain of its
  own, with its suffix on the Public Suffix List (PSL), so each mailbox is an
  address on an independent domain; the queue assigns it, with no account
  and nothing to name; then the lifetime and the token kept on the device.
  The intro page's card for the module and the admin page's description of
  it say the same.
- The API reference page takes `uncategorized` for the creation endpoint
  and sends it as a boolean.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.24] - 2026-12-04

### Added

- **A third default category, `Dynu`**, with the suffixes `accesscam.org`,
  `camdvr.org`, `ddnsgeek.com`, `freeddns.org`, `gleeze.com`, `kozow.com` and
  `ooguy.com`: a domain whose name ends with one of them belongs to it. It
  comes after ipv64 and dnshe in the list, and none of its suffixes is theirs
  (`ddnsgeek.com` is not `ddns.ge`).
  - As with `de5.net` in 1.6.23, this is the default: the list a config
    without `shortmail.categories` runs with, and the one the admin page
    shows for it. A list that was saved is left as it is; add the category
    there to get the same.
  - A category name is matched as written, so the API takes
    `{"category": "Dynu"}`; `dynu` is an unknown category (422, as before).

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.23] - 2026-12-04

### Changed

- **`de5.net` is a suffix of the default dnshe category.** A domain whose name
  ends with `de5.net` (on a dot boundary, as always: `cide5.net` is not
  `de5.net`) belongs to dnshe, like the other suffixes of that category.
  - This is the default, the list a config without `shortmail.categories`
    runs with and the one the admin page shows for it. A list that was
    saved is left as it is: add `de5.net` to it there to get the same.
  - Domains are not stored with their category, so the change applies to
    the whole pool at once.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.22] - 2026-12-04

### Added

- **The short-domain page lets a visitor choose what a new mailbox is created
  on.** `/short` has a select, "Domain of the new mailbox": any domain (the
  whole pool, as before), any domain of one category, or one suffix. It lists
  only the categories and suffixes that have a ready domain; with no
  categories configured, the page is as it was.
  - `GET /api/v1/short/status` answers the lifetime and that list
    (`categories: [{name, suffixes}]`, without counts). It is counted once
    every ten seconds per API worker, since every page load asks for it.
  - "New mailbox" follows the same choice. A refusal of a choice names it
    ("Every domain of category ipv64 has been used up for this minute", "No
    domain of home64.de is available right now"), and the list is fetched
    again, since what was chosen may be gone.
  - A 429 or 503 of a request with a choice carries `category` or `suffix` in
    its `detail`, so any client can name it the same way.
  - The page no longer says that there is nothing to choose.

### Fixed

- The READMEs' "Creating a mailbox" bullet still said that the body takes
  nothing; it is empty, or names a `category` or a `suffix`.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.21] - 2026-12-04

### Changed

- **A category of the short-domain pool is decided by the ending of a domain
  name, not by a part of it.** In 1.6.20 a domain belonged to a category when
  its name contained one of the category's keywords anywhere, so a name like
  `status.circle` counted as `us.ci`.
  - A domain belongs to the first category one of whose suffixes its name ends
    with, on a dot boundary (`a.b.ipv64.net` and `ipv64.net` are in `ipv64`,
    `xipv64.net` and `a.us.ci.example` are in none).
  - The entries of a category are called suffixes everywhere: `suffixes` in
    `shortmail.categories` (a list written by 1.6.20 with `keywords` is still
    read and written back with `suffixes`), `suffixes` and `suffix_counts` in
    the statistics, "Domain suffixes" in the panel and the API page.
  - The lists take a `suffix` filter (domains whose name ends with it), which
    is what the panel's suffix select sends now; `search` stays a search for
    a part of the name.

### Added

- **A mailbox can be created on one category, or on one suffix.**
  `POST /api/v1/short/addresses` takes `category` (the ready domains of that
  category) or `suffix` (the ready domains whose name ends with it) in its
  body, one of the two; an empty body is still the whole pool.
  - The queue picks the least recently used ready domain among those, and each
    domain is still handed out at most `shortmail.takes_per_domain_per_minute`
    times per minute. The answer says which category the domain is in.
  - `429` with `Retry-After` when every ready domain in question is used up
    for this minute, `503` when none is ready: both for that part of the pool
    only, so the rest of it stays available and the panel's counts are not
    affected. `422` for both parameters, an unknown category (the existing
    ones are named in the message), or a text that cannot be a suffix.
  - `domain` and `username` are still refused: a name can only be asked for
    by its ending.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.20] - 2026-12-03

### Fixed

- **The search of the short-domain page works from the button, while typing
  and after a slow answer.** The "Search" button of `/admin/short-domains`
  only remembered the text and never asked for the list, so a search by
  button changed nothing while the page looked stuck. The server was never
  asked: the list request itself takes about 10 ms for a pool of 12,000
  domains.
  - The button, Enter and a pause in typing (350 ms) all fetch the list, each
    with a single request; a cross clears the search.
  - A request that is not answered within 30 seconds ends with a message
    instead of leaving the list waiting, and an answer that arrives after a
    newer one no longer overwrites it.
  - An empty list says that no domain matches the filters when filters are
    set.

### Added

- **Categories for the short-domain pool.** `shortmail.categories` (in
  config.yaml, edited in a new card of `/admin/short-domains`) groups the
  domains by keywords: a domain whose name contains one of a category's
  keywords belongs to it, and of several matching categories the first in the
  list wins. Nothing is stored per domain; a saved list takes effect at once
  and needs no migration.
  - The default list has two categories: `ipv64` (ipv64.net, home64.de,
    ipv64.de) and `dnshe` (us.ci, cc.cd, ccwu.cc, ddns.ge, kz.ci,
    xyz.cide5.net).
  - Every row of the list shows its category. The list is filtered by
    category, by the domains in no category, by one keyword of a category
    (with counts), and from a row by the one domain.
  - `GET /api/v1/admin/short/domains` and `GET /api/v1/short/domains` take
    `category`, `uncategorized` and `exact` next to `search` and `status`, and
    answer with the category of every row; `GET /api/v1/admin/short/stats`
    counts every category and keyword.
  - The README (16 languages) documents the categories in the short-domain
    section.

No migration. Upgrade: `git pull`, then rebuild the `api` and `web` images.

## [1.6.19] - 2026-12-03

### Fixed

- **One header for every user page.** Each page carried its own copy of the
  navigation and the copies had drifted apart: the temporary-mailbox page,
  the short-domain page and the permanent-mailbox page had no link back to
  the temporary mailbox, and only the last two of them marked the page that
  was open.
  - The six user pages (temporary, short-domain and permanent mailboxes,
    About, Privacy, API) now share one header with the same six links.
  - The link of the open page is marked on every page, in the style the two
    pages already used (blue, medium weight), and carries
    `aria-current="page"` for screen readers.

## [1.6.18] - 2026-11-30

### Changed

- **The README describes the project as it is now.** The English README and
  the fifteen translations were written for the state before the permanent
  mailboxes, the short-domain pool, the API tokens and the maintenance mode
  existed, and three of the translations carried the permanent-mailbox and
  backup sections twice.
  - The features list has fifteen points: the MX server, temporary and
    permanent mailboxes, the short-domain pool, domains, API and tokens, the
    admin panel in 16 languages, rate limiting and load protection, the setup
    wizard, Let's Encrypt, storage control, access control, maintenance mode,
    security and the 16 languages.
  - New sections cover domains (exact, wildcard, private, disabled, MX check),
    statistics and load protection, permanent mailboxes and the API creation
    switch, short-domain mailboxes, maintenance mode, and the admin panel
    with its tokens.
  - The Update section applies every migration with a `db/migrations/*.sql`
    loop, so a new migration needs no edit of the README. In the translations
    that section was broken: a command was split in two around the migration
    paragraph and only migration 002 was applied.
  - The TLS guide says that turning `tls.enabled` on needs an MX restart (the
    certificate itself is picked up without one), and the architecture diagram
    shows the `/short` page and the five-second config reload of the MX.
  - The English README names the panel controls in English instead of Chinese,
    and every README links to the releases page for the packages.
- **The About page shows the current feature set.** Six cards were added next
  to the existing six - permanent mailboxes, short-domain mailboxes, API and
  tokens, the admin panel in 16 languages, maintenance mode and load
  protection - with text in all sixteen languages. The paragraph on what this
  project adds no longer calls the admin panel Chinese-only: it lists the
  panel in 16 languages, the permanent and short-domain mailboxes, the API
  tokens, the setup wizard and the maintenance mode.

There is no change to program logic in this release; the API only reports the
new version number. Updating means replacing the web image (and the API image
for the version number); no migration is needed.

## [1.6.17] - 2026-11-28

### Added

- **Maintenance mode.** A switch on the settings page of the admin panel
  (`maintenance.enabled` in config.yaml) closes the site for visitors without
  stopping anything:
  - Every page answers with a maintenance notice (HTTP 503, `Retry-After`),
    in the visitor's language when it is one of the sixteen of the panel and
    in Chinese and English otherwise. nginx looks for a flag file on each
    request, so the pages follow the switch at once and need no reload.
  - Every API request of a visitor answers 503 with
    `{"detail": {"code": "maintenance", ...}}`; a page that was already open
    shows the notice in its own words instead of a generic error.
  - The admin panel, the health checks and the setup wizard stay available,
    so the mode can always be switched off again; `/api/v1/health` reports
    `"maintenance": true` while it is on. The admin panel shows a banner on
    every page for as long as the site is closed.
  - The MX keeps accepting mail: nothing is lost while the site is closed.

### Changed

- **Short-domain mail gets ten times the room by default**:
  `shortmail.max_storage_mb` now defaults to 51200 MB (50 GB) instead of
  5120 MB. On a busy pool the old cap was reached within hours, and the
  hourly trim then deleted the oldest mail long before its mailbox expired
  (35,362 emails in one hour; the oldest mail left was 7 hours old while
  mailboxes live 12). An installation that sets the value keeps what it sets.

## [1.6.16] - 2026-11-27

### Changed

- **The short-domain MX check now switches domains off and on by itself.**
  Before, a domain whose MX records stopped pointing at this server was only
  taken out of the queue while its switch stayed on: the page showed it as
  "MX wrong" with nothing switched off.
  - A check that gets a clear answer and the records do not point here
    switches the domain off. The page lists it as "MX wrong", switched off
    automatically, with the reason; "MX wrong" in the counts means these
    domains and "Disabled" only what the operator switched off.
  - A domain switched off this way is looked at again at least every 30
    minutes, and switched back on by the check once its records point here
    again. A lookup that gets no answer at all (resolver timeout, SERVFAIL)
    changes nothing, so a resolver hiccup can neither switch a working domain
    off nor leave a broken one on.
  - The operator's switch wins: a domain switched off by hand is never
    checked and never switched back on by the check. Switching one on by hand
    sends it through the check first, and one whose MX still does not point
    here is switched off again at once.
  - "Check now" also covers the domains the check switched off.
  - New migration `010_short_domain_auto_disable.sql` adds one column (no
    table rewrite) and marks the domains that the earlier check had left on
    with a wrong MX, so they are switched back on once fixed. Domains the
    operator had switched off stay off. Apply it before the new images.
  - The interval still decides how long a broken domain goes unnoticed: a
    domain is only examined at its next check, so with the default of 480
    minutes it can stay in use for up to 8 hours. The settings card now says
    so.

### Fixed

- **API workers no longer crash about once an hour under load.** On the
  busier stack a worker of the API died about every hour under a sustained
  load: uvicorn logged "Child process died", started a new worker, and the
  requests in flight on the old one were lost. Every death came within a
  second of that worker's periodic stack dump (`FAULTHANDLER_SECONDS`, every
  5 minutes), and a monitor on the host saw the worker's health-answer thread
  working normally until half a second before it was gone. The dump in the
  log of the dying worker stops in the middle of a stack.
  - Cause: `faulthandler.dump_traceback_later()`. Its timer thread walks the
    stacks of the other threads while they keep running, without the GIL. On
    a frame that is changing at that moment it segfaults, and because that
    thread has every signal blocked the kernel ends the process without a
    word. Reproduced in an isolated container from the production image: with
    twelve busy threads and a dump every 0.1 s the process died with a
    segmentation fault after 16 s; the same workload with the dump taken by
    `faulthandler.dump_traceback()` from an ordinary thread survived
    thousands of dumps.
  - The dump is now taken that way. It stops the other threads for the moment
    of the dump, so the output is complete and no longer interleaved, and it
    is introduced by a line naming the process.
  - The worker health-check timeout is back at uvicorn's default of 5 s. The
    30 s of 1.6.15 rested on a wrong reading of these deaths: no worker was
    ever late with its answer.
- **A long MX check pass could never write its results.** The pass read the
  due domains, looked every one of them up (minutes for a pool of thousands)
  and then wrote all results - in one database transaction that sat idle
  meanwhile. PostgreSQL ends such a session after `idle_in_transaction_session_timeout`
  (60 s in this project's compose file), so any pass longer than that failed,
  and since the domains stayed due it started over a minute later, for good:
  a large import, or "check now" on a large pool, was never checked. Seen
  with "check now" on a pool of 12,248 domains, where the pass took 155 s.
  The read transaction now ends before the lookups begin.

## [1.6.15] - 2026-11-27

### Changed

- **The dashboard counts short-domain mailboxes** (at the operator's
  request; everything else about the module stays apart).
  - Live numbers - addresses total and active, mail stored, unread, mail of
    the last 24 hours - are the sum of both kinds of mailbox. The dashboard
    shows the module's share next to them ("incl. short-domain N").
  - The daily counters behind the window statistics are fed by the module
    too: creation by the API, delivery by the MX, removal by the module's
    cleanup and storage trim.
  - The module's bytes are listed apart from the regular storage, each with
    its own cap, because the two caps are enforced separately.
  - Before this release the module's creation and delivery were not counted;
    the window statistics include them from this release on. Mailboxes and
    mail that still existed at the time of the upgrade were added to that
    day's counters.
- **Every language now has every string.** The dashboard, the rate-limit
  page, the API documentation and the short-domain pages fell back to English
  in thirteen languages (219 strings each; the API documentation of the
  module in Traditional Chinese too). All sixteen dictionaries now cover all
  840 keys with matching placeholders.
- **Access log**: the last field is now the request time in seconds, so the
  latency of real traffic can be read from the log without probing.

### Fixed

- **Worker health-check timeout raised to 30 s** (`UVICORN_WORKER_HEALTHCHECK`),
  on the suspicion that uvicorn's ping watchdog replaced healthy workers that
  were late with an answer under a sustained load of about 10,000 requests a
  minute. That reading was wrong - the workers crashed, see 1.6.16 - and the
  timeout is back at its default there.

## [1.6.14] - 2026-11-27

### Fixed

- **A burst of requests could deadlock an API worker.** Seen with a busy
  short-domain pool: at minute starts the service froze for up to minutes,
  answered 500, and uvicorn eventually replaced the worker. A database
  request takes a worker thread three times - to open its session, to run
  the endpoint and to serialise its response - and keeps its pooled
  connection from the second until its session is closed after the response.
  anyio hands the threads out first come, first served, so under a burst all
  40 threads were soon held by requests waiting for a connection, while every
  connection belonged to an answered request waiting for a thread to
  serialise its response. Nothing moved until the pool timeout took the
  waiting threads away ten seconds later, failing those requests; with a
  long queue this repeated for minutes.
  - The API now admits at most `min(32, database.pool_size +
    database.max_overflow)` requests per worker process into the
    application: fewer requests inside than threads and than connections, so
    an answered request always finds a thread and hands its connection back
    at once. Further requests wait as suspended tasks - no thread, no
    connection - for up to 10 s and then get 503 + `Retry-After: 1`.
  - `/api/v1/live`, `/api/v1/health` and `/api/v1/setup/status` are never
    held, so probes keep answering while the service is saturated.
  - In a local reproduction (800 requests at once against one worker) all
    9 bursts froze the unfixed service for over 60 s; with the limit 15 of 15
    bursts finished in 1-2.6 s without an error.
- **An exhausted connection pool is a 503 + `Retry-After: 1`** with a single
  log line. It used to be a 500 whose full traceback was printed for every
  waiting request; under load the printing alone kept the workers busy and
  wrote about a megabyte of logs per second.

### Note for operators

- The limits apply per worker process. On a host that runs both stacks, give
  the busy one room: the API container of a busy instance went past 1 GB and
  thrashed in swap at `API_MEM_LIMIT=1g` (`.env.example` now suggests 3g for
  an 8 GB host). This release changes no limits by itself.

## [1.6.13] - 2026-11-26

### Added

- **Short-domain mailboxes** (独立于短效/长效邮箱的短期域名模块): a domain
  pool that lives in the database and can hold thousands of domains. Mailboxes
  are created from a queue that never lets the caller pick a domain, and each
  domain is handed out at most `shortmail.takes_per_domain_per_minute` times
  per natural minute (default 2). Mailboxes live
  `shortmail.address_lifetime_hours` (default 12).
  - Domains are added in bulk (up to 5,000 per request) from the new admin
    page `/admin/short-domains` or through `POST /api/v1/short/domains` with
    an API token carrying the new `short.domains.manage` scope.
  - Every domain's MX is checked automatically every
    `shortmail.mx_check_minutes` (default 480 minutes). A domain whose MX records do
    not all point at this server is taken out of the queue and put back once
    they do; a lookup that gets no answer keeps the current state. A domain
    the operator switched off is never switched back on by the check.
  - API: `POST /api/v1/short/addresses` (429 + `Retry-After` when the quota of
    the current minute is used up, 503 when no domain is ready) and mail
    access under `/api/v1/short/{token}/...`; web page `/short`.
  - The MX routes recipients on these domains to the module's own tables. A
    domain that is not in the pool takes exactly the code path it took
    before; there is no extra database query for regular mail. The MX polls
    the pool every 5 s and, when mail arrives for a pool domain it has not
    seen yet, re-reads it at once (at most once per 2 s) instead of bouncing
    the sender - also for a pool domain that a wildcard in `domains` already
    covers.
  - An import is checked about a second after it lands, and the whole batch
    enters the pool together once every domain of it has been checked.
  - Requires `db/migrations/009_short_domains.sql`. Until it is applied the
    module's endpoints answer 503 with the migration name and the rest of the
    service is unaffected.
- **Access log**: the redaction rule now also covers the short-domain mailbox
  tokens (`/api/v1/short/<token>/...`), so they never reach the access log.

## [1.6.12] - 2026-11-25

### Fixed

- **Attachment header hardening**: control bytes (NUL, CR/LF and other C0
  controls) are stripped from attacker-supplied attachment filenames before
  building `Content-Disposition`. This prevents a malformed header from
  turning a download into a 500 and removes a header-injection edge case.
- **Config write atomicity**: the full YAML document is serialized before
  `config.yaml` is truncated, so a serialization error can no longer leave a
  half-written configuration behind; a corrupt live file is never copied over
  the last known-good `.bak`.
- **Cross-worker config mutations**: admin config read-modify-write operations
  (domains, secrets, general settings) now hold a process-shared lock. Two
  workers/tabs saving at once can no longer silently discard a token/API-key
  rotation or re-add a removed domain.
- **Startup configuration recovery**: when `config.yaml` was empty/corrupt at
  import time and `.bak` restored it, settings are reloaded before serving.
- **nginx config hostname validation**: `write_web_config()` ignores an
  invalid `web.hostname` instead of publishing a malformed value into
  nginx's `server_name`/redirect configuration (the admin and setup
  validators already enforce the same pattern).
- **API/MX race handling**: permanent-mailbox creation, expired-name reuse and
  concurrent email deletion now return 409/404 instead of an unhandled 500.
- **MX per-connection RCPT budget**: `RSET` no longer refills the RCPT/DB
  lookup budget; one unauthenticated connection can no longer generate
  unbounded database queries.
- **MX per-IP table eviction**: a full table evicts its oldest entry instead of
  resetting every sender's quota (which made the limit ineffective).
- **MX MIME-part cap**: the part limit is only applied to messages whose
  headers declare `multipart/*`; plain-text mail containing many `--` lines is
  no longer rejected as "too many MIME parts".
- **MX DATA admission**: the concurrency gate around message handling used to
  allow six messages and refuse a sender after a five-second wait with a 451.
  Under a burst from a large sender (SES delivering at 500-1000 mails/min) that
  refused a large share of the mail, and the sender only retried minutes later.
  Up to 256 messages of 512 KiB or less plus four larger ones are now handled
  at once, and a sender beyond that queues for ten seconds before getting a
  451. Memory stays bounded by the separate small pool for large messages.
- **Web access log and graceful stop**: the entrypoint started nginx as a
  daemon. On every reload nginx reopens its logs against its own stdout, which
  is `/dev/null` in daemon mode, and the access log is a `/dev/stdout` symlink,
  so the token-redacted access log vanished from `docker logs` after the first
  certificate or config reload. nginx now runs in the foreground as a child of
  the entrypoint, which also makes `docker stop` a graceful shutdown instead of
  a SIGKILL after the ten-second timeout (the image's stop signal is SIGQUIT).
  A crashed nginx now ends the container so the restart policy brings it back.
- **Truthful restart hints**: changing `server.max_connections` or
  `validation.check_*` now reports that the MX needs a restart (the listener
  and validator are built at startup).
- **Docs CSP**: `/docs` and `/redoc` use a narrowly relaxed CSP that permits
  the Swagger/ReDoc CDN assets; other pages keep the strict policy.
- **Redirect hardening**: HTTP→HTTPS and restricted-host redirects use the
  validated panel hostname instead of reflecting an arbitrary `Host` header;
  restricted-host redirects use HTTP when no trusted TLS certificate is being
  served.
- **Access-log redaction**: bare mailbox-token URLs followed by a query string
  and percent-encoded token forms are now redacted too.
- **Catch-all cache/admin headers**: API responses through the IP/alternate
  host get `Cache-Control: no-store`, and `/admin` keeps its noindex/no-store
  policy.
- **Frontend fixes**: the API test page sends PATCH bodies, the token-copy
  button uses the insecure-origin fallback, and the domain banner keeps the
  current HTTP/HTTPS scheme.

### Changed

- Documented that the in-process per-IP limiter keeps counters **per uvicorn
  worker**; the aggregate budget can therefore be up to `API_WORKERS` times a
  configured value. The nginx edge limits and the CPU-aware gate remain the
  global backstops. No behavior changed.
- Added regression tests for `integration.allow_creation=false`: direct and
  API-key creation are rejected while the bundled web marker still works.

## [1.6.11] - 2026-11-24

### Changed

- **Web-only creation mode**: with `integration.allow_creation=false`, the
  public creation endpoints now also reject direct API/Swagger calls. The
  bundled web panel sends an `X-Web-Client: 1` marker and remains able to create
  mailboxes; requests carrying an API key are still rejected. The marker is a
  UX/API-boundary control, not a cryptographic boundary (the static frontend
  code is public).

## [1.6.10] - 2026-11-24

### Added

- **API creation master switch**: `integration.allow_creation` (default true)
  controls programmatic mailbox creation. When false, `/api/v1/api/temp-addresses`,
  `/api/v1/api/addresses` and creation requests carrying an API key return 403;
  anonymous web creation remains available. Editable from 系统配置 → 集成 API Key.

## [1.6.9] - 2026-11-24

### Added

- **Dynamic-limit switch and start threshold**: the rate-limit page can now
  enable/disable the CPU-aware global gate and set its start threshold (default
  80%). Below the threshold the gate adds **no dynamic limit**; the per-IP and
  edge limits still apply. Above it, three stages start at the threshold, +5
  and +10 with light/medium/strict batch and browser lanes.
- **Live configuration**: `adaptive.enabled` and `adaptive.start_cpu_percent`
  are hot-reloaded by every API worker; no restart is needed.
- **Edge-limit toggle**: `EDGE_LIMITS_ENABLED=false` removes the nginx
  per-IP `limit_req`/`limit_conn` directives for port-mapped deployments where
  every client shares the ingress IP. The shipped default remains `true`, so a
  normal public host is unchanged.

### Changed

- The dynamic gate now begins at **80% CPU** instead of 65%; the previous
  65–80% elevated stage is gone. API creation is therefore not subject to the
  global dynamic gate while CPU is below 80%.

## [1.6.8] - 2026-11-24

### Added

- **Dedicated rate-limit page**: `/admin/rate-limits` separates the six per-IP
  limits from the general configuration so they can be tuned without scrolling
  through every setting.
- **Complete editable configuration**: the admin config page now exposes MX
  concurrency/abuse limits (`max_connections`, `max_messages_per_hour_per_ip`,
  `max_mime_parts`), permanent-mailbox retention/cap, reserved usernames,
  address format (read-only, random only), and the full CORS method/header/
  credentials controls.
- **High-spec edge limits**: nginx per-IP backstops are now 600/min general,
  120/min strict/admin, 600/min creation and 60 concurrent API connections;
  the API's CPU-aware adaptive gate remains the primary overload protection.

### Changed

- **Dashboard hierarchy**: the four live metrics (active addresses, 24h mail,
  stored mail, permanent mailboxes) are now large primary cards; the selected
  window moved next to window statistics, and server/service health sits in a
  compact sidebar.
- **Configuration layout**: the masked raw-config preview was removed. Settings
  are now a full-width, sectioned form (mail/capacity, usernames, validation,
  panel/access, database, CORS, TLS, tokens, rate-limit link) with one save
  action in the header and footer.
- **Configurable DB connection ceiling**: `DB_MAX_CONNECTIONS` now drives both
  the PostgreSQL `max_connections` setting and the admin pool-budget check. The
  high-spec NAT deployment uses 200 with a 3 GiB PostgreSQL memory limit; the
  small production host keeps 100.
- **8 vCPU / 8 GiB resource profile**: compose settings are env-driven, so a
  large host can set `PG_SHARED_BUFFERS=1GB`, `PG_EFFECTIVE_CACHE_SIZE=3GB`,
  `PG_WORK_MEM=8MB`, `API_WORKERS=4`, 18/18 per-worker pools, a 300-connection
  MX and larger Nginx edge buckets without changing the small-host defaults.

### Fixed

- `permanent_email_retention_days` and `max_permanent_addresses` now accept 0
  from the admin API (0 = keep forever / unlimited, matching the runtime
  semantics and documentation).
- CORS credentials combined with a wildcard origin is rejected instead of being
  silently disabled at runtime.

## [1.6.7] - 2026-11-24

### Performance

- **Multi-worker API**: compose now starts two uvicorn workers by default
  (`API_WORKERS`); per-worker DB pools use LIFO reuse and the connection-budget
  check accounts for worker count, MX and reserve connections.
- **Single cleanup leader**: a cross-process lock prevents every worker from
  running the large cleanup/storage jobs.
- **Cross-worker config reload**: each worker watches config.yaml so an admin
  change applies everywhere within a few seconds.
- **Multi-worker safety**: setup-key generation and `web-config.env` writes are
  cross-process/PID safe; only one worker owns the cleanup loop; the DB pool
  defaults to pool_size 10 + max_overflow 10 per worker.
- **Async cheap endpoints**: `/api/v1/live`, `/api/v1/domains` and
  `/api/v1/setup/status` no longer occupy the sync thread pool; the container
  healthcheck uses the DB-free `/live` endpoint. Database queries remain sync
  for now (full async SQLAlchemy migration is a separate, riskier change).

## [1.6.6] - 2026-11-24

### Changed

- **Browser-first adaptive lanes**: browser User-Agent requests now have a
  separate, much larger reservation than batch/script clients. At critical CPU
  the batch lane remains 2 req/s / 8 in flight, while browsers get 15 req/s /
  20 in flight; at high load browsers get 40 req/s. Token buckets start with
  their burst available, so opening a mailbox does not immediately 429 while a
  batch job is pushing the host to the threshold.

## [1.6.5] - 2026-11-24

### Fixed

- **Admin pages redirecting to `/setup` under load**: the admin layout fetched
  `/api/v1/setup/status`; a 429/5xx response has no `initialized` field and was
  mistaken for an uninitialized instance. The adaptive gate now exempts this
  cheap status endpoint, and the layout/setup page only redirect on an explicit
  `initialized: false/true` response. Transient backend errors no longer eject
  an authenticated admin session.

## [1.6.4] - 2026-11-24

### Added

- **Admin overview usage panel**: the dashboard now shows live host CPU,
  memory, disk and load, the adaptive admission level, API process CPU/RSS/
  threads/uptime, database size/connections, and current mailbox/email/
  attachment/storage usage. The panel refreshes every 15 seconds.
- `GET /api/v1/admin/system` returns the same data for monitoring.

## [1.6.3] - 2026-11-24

### Added

- **CPU-driven adaptive admission**: a background sampler reads host CPU from
  `/proc/stat` and applies a global budget only when the server is loaded.
  Normal (<65%) has no global limit; elevated (65-80%) allows 50 req/s / 80 in
  flight; high (80-90%) 15 req/s / 30; critical (>=90%) 2 req/s / 8. Recovery
  uses lower thresholds and three consecutive samples to avoid flapping.
  Health and admin routes are exempt; per-IP anti-abuse rules remain.
- `GET /api/v1/admin/load` exposes the current CPU, level, policy and active
  request count.

### Changed

- Removed the fixed nginx global creation bucket; the dynamic API gate now
  owns load-based global limiting. The temporary scripted-client UA filter was
  also removed: batch clients using `python-requests`/curl and browser clients
  are all allowed through to the API, which decides based on current CPU load.
  Per-IP limits remain as basic anti-abuse controls.

## [1.6.2] - 2026-11-24

### Security and hardening

- **Emergency edge flood controls**: nginx worker fd/connection ceilings are
  raised and proxy/keepalive timeouts shortened; temporary fixed global caps
  and a scripted-client UA filter were introduced during the incident. They
  were superseded in 1.6.3 by the CPU-driven adaptive gate.
- **Credential policy on hot reload**: example `admin.token`/`integration.api_key`
  values are rejected/cleared after every config save, not only at process start.
  Placeholder admin tokens and setup values are rejected by the API and wizard.
- **Dependency updates**: FastAPI/Starlette/pydantic/uvicorn/python-multipart/
  requests/dnspython, Next.js 16.4.6, DOMPurify 3.5.0, PostCSS 8.5.33 and the
  Go SMTP stack (`go-smtp` 0.25.1, `x/net` 0.62.0, Go 1.26.11) contain the
  current 2026 security fixes. `npm audit`, `pip-audit` and `govulncheck` are clean.
- **MX DoS limits**: concurrent MIME parsing is bounded; storage-cap and
  per-IP caches are bounded; oversized/zero-limit MIME settings no longer
  reject legitimate mail; DATA without recipients is rejected instead of
  silently acknowledged.
- **API memory limits**: detail endpoints defer `raw_message` and load only
  attachment metadata; storage accounting includes attachment bytes; cleanup
  never deletes permanent addresses.
- **Nginx**: redacted access log on every server block (including plain HTTP
  redirects), bare-token redaction, web-config parsed as data instead of
  sourced, stricter API-create/connection limits, and security headers on the
  docs/API static locations.
- **Frontend**: form controls stripped from email HTML; permanent-mailbox 404s
  no longer delete the saved token; stale-search polling fixed; admin 401
  leaves stale pages; polling resumes on tab return; admin token/API-create
  rate limiting order corrected.
- **Input validation**: local parts reject leading/trailing/consecutive dots
  (previously committed a row, then failed response validation); admin token
  and setup field bounds enforced.

### Fixed

- Schema startup check rejects missing `domain`/`domain_rev` columns with an
  actionable migration message.
- Migration/update instructions now include 006–008 and warn against
  `psql -1` for concurrent indexes.

## [1.6.1] - 2026-11-24

### Fixed

- **MX delivery regression from 1.6.0**: the new email INSERT reused the
  recipient placeholder for the `domain`/`domain_rev` expressions without a
  cast. PostgreSQL rejected every message with
  `inconsistent types deduced for parameter $4`, so mail was accepted over SMTP
  but not stored. The placeholder is now explicitly `text`; delivery and the
  new domain columns were verified live.
- **Migration 007 cold counts**: it now runs `VACUUM (ANALYZE)` after creating
  the prefix indexes. Without visibility-map bits PostgreSQL may choose a
  sequential scan for the first wildcard count even though the index is usable.

## [1.6.0] - 2026-11-24

### Performance - P1 safe batch (no quota or domain-policy changes)

- **Fast domain counters**: `addresses`/`emails` now store the concrete
  `domain` and its reverse (`domain_rev`), with btree/prefix indexes
  (migration 007). Exact counts use `domain =`, wildcard counts use a
  `domain_rev LIKE 'suffix.%'` prefix scan instead of `ILIKE '%.base'` scans.
  Existing rows are backfilled; the admin API shapes are unchanged.
- **Batched daily counters**: API counters are accumulated in memory and
  flushed every `STATS_BATCH_SECONDS` (default 5) in one upsert; the MX batches
  `stats_daily` writes the same way and flushes on shutdown. `TESTING=1` and
  `STATS_BATCH_SECONDS=0` keep the old immediate behaviour.
- **Batched cleanup**: expired addresses are deleted in `CLEANUP_BATCH_SIZE`
  chunks (default 5000) instead of one large DELETE; migration 008 tunes
  autovacuum for the high-churn tables.
- **Incremental mailbox polling**: `GET /{token}/emails` accepts `since=<ISO>`;
  the home/mailbox pages merge only new messages during silent refreshes.
  Full loads and search keep the existing behaviour.
- **Slow request logging**: requests over 1 second are logged with the route
  template (mailbox tokens are never written to the log).

No changes to rate limits, quota settings, domain enable/private rules, or API
token scopes.

Tests: 270 backend tests, full Go suite, static frontend build.

## [1.5.3] - 2026-11-23

### Performance - P0 items from the wildcard/creation review

- **Connection budget guard**: the API refuses to start when
  `2*pool_size + max_overflow + 20` exceeds PostgreSQL's `max_connections`
  (MX uses the same pool_size). The admin config endpoint caps the budget at
  70. The live 20/80 setting allowed 120 connections on a 100-connection
  database and produced `FATAL: sorry, too many clients already`.
- **Login no longer runs wildcard counts**: new `GET /admin/ping` is used for
  the panel login. Domain counts are loaded from the separate
  `GET /admin/domains/counts` endpoint after the page renders; the domain page
  no longer calls the list twice or runs MX lookups for every domain on mount.
- **Email lists fetch summary columns only** (`load_only`), avoiding
  raw_message/body detoasting on every 15-second poll (about 30x less work per
  request on the live data).
- **Creation path**: no `db.refresh()`, random usernames no longer do a
  pre-INSERT SELECT (unique violation retries), and the daily counter is
  written in a background task after the response.
- **Index cleanup**: dropped duplicate non-unique indexes on
  `addresses.token`/`addresses.email` (unique indexes remain) and the unused
  `email_recipients.is_read` index; migration `006_drop_redundant_indexes.sql`.
- **Polling**: home/mailbox auto-refresh skips ticks while the tab is hidden.

Tests: 269 backend tests, full Go suite, static frontend build.

## [1.5.2] - 2026-11-18

### Fixed

- `POST /api/v1/api/temp-addresses` no longer requires an API key on public
  domains. The token is optional there and required only for private domains;
  when supplied it is still validated against the `temp.create` scope.
  `POST /api/v1/addresses` already behaved this way.

### Changed

- All 16 languages now contain the full API-token page, private-domain labels
  and global-key wording; those screens no longer fall back to English.
- The i18n checker understands `DeepPartial` dictionaries again and skips
  by-design identical technical strings.

### Deployment

- The frontend is built locally (`npm run build`) and shipped as a prebuilt
  static bundle; servers use `Dockerfile.runtime` through
  `docker-compose.prebuilt.yml`, so no Next.js build runs on the VPS. The API
  image is still built on the server (cached, ~40 s) because Docker is not
  available on the build workstation.

Tests: 266 backend tests, full Go suite, static frontend build, i18n check.

## [1.5.1] - 2026-11-18

### Changed - the integration key is now the global API key

- `integration.api_key` is accepted as `Authorization: Bearer` and `X-API-Key`
  on every `/api/v1/admin/*` endpoint, so it has the same full access as
  `admin.token` (settings, domains, cleanup, TLS, ...) in addition to creating
  temporary and permanent mailboxes. It can also be used to sign in to the admin
  panel.
- Scoped project tokens (`api_tokens`) remain **creation-only**. They are
  rejected by every admin endpoint on both headers.
- UI and documentation labels updated: "Integration API Key" → "Global API Key"
  (全局 API Key).

Tests: 263 backend tests (including global-key admin access and project-token
admin rejection), full Go suite, static frontend build.

## [1.5.0] - 2026-11-18

### Added - per-project API tokens and private domains

- **Multiple scoped API tokens** (admin panel → API Tokens). Each token belongs to
  one project and allows only `temp.create` and/or `permanent.create`. Tokens are
  stored as SHA-256 hashes, shown once on creation, and can be disabled or
  deleted individually; changes take effect on the next request.
- **Token-authenticated temporary creation**: `POST /api/v1/api/temp-addresses`
  (`X-API-Key`, `temp.create`). `POST /api/v1/addresses` also accepts
  `X-API-Key` and requires it on private domains.
- **Permanent creation tokens**: `POST /api/v1/api/addresses` now accepts any
  token with `permanent.create`. The legacy `integration.api_key` still works
  with both scopes and is shown as the legacy integration key.
- **Private domains**: toggle 私密/公开 in Domain Management. Private domains
  are excluded from the public `GET /api/v1/domains` list; temporary and
  permanent creation require a token with the matching scope. Enabled/disabled
  and private are independent.
- New admin endpoints: `GET/POST /api/v1/admin/tokens` and
  `PATCH/DELETE /api/v1/admin/tokens/{id}`.
- Migration `005_api_tokens.sql` (also in `db/init/schema.sql`).

### Changed

- The admin config page still manages the legacy integration key; new projects
  should use the API Tokens page.
- The built-in API documentation includes the new temporary endpoint and token
  management endpoints.
- Extra i18n dictionaries use a deep-partial type, so a newly added English key
  falls back to English in languages that have not translated it yet.

Tests: 258 backend tests, full Go suite, and the static frontend export build.

## [1.4.1] - 2026-11-17

### Security - fixes from the project audit

- **Example placeholder credentials are no longer trusted.** With
  `setup.initialized: true`, an admin token or integration key still containing
  `CHANGE_THIS...` stops the API at startup. While the setup wizard is pending,
  the placeholder admin token is ignored in memory (admin endpoints answer 503)
  and the integration key is disabled until the panel generates a real one.
- **`setup.key` is masked** in `GET /admin/config` and dropped from `config.yaml`
  once the wizard completes; startup clears it on instances initialized by older
  builds.
- **MX re-reads `config.yaml` at most once per 2 s** when an unknown recipient
  domain is rejected, so unauthenticated RCPT loops can no longer cause
  unbounded config file reads under a global lock.
- **Message-ID and attachment filenames are sanitized** before being written to
  the MX log (a decoded filename could contain CR/LF and forge log lines).
- `config.yaml.example`: the per-IP delivery cap now defaults to 300/hour
  (was 0 = unlimited) and the API docs default to off.
- `setup.sh` writes the self-signed private key as mode 640 (owned by the
  container uid 1000) instead of 644; the setup wizard now requires an
  operator-supplied admin token to be at least 16 characters.
- Release archives are now built with `core.autocrlf=false`, so shell scripts
  keep LF endings when packaged from a Windows checkout.

Tests: 242 Python (including startup credential-policy tests) and the full Go
suite (including a new throttle test).

## [1.4.0] - 2026-11-16

### Changed - the P1 items from the performance review

Measured before: `/admin/stats` took ~290 ms (and would grow with the mail
table), the wildcard domain counters were a 220 ms sequential scan, and the MX
did 3-6 uncached DNS lookups per message.

- **Dashboard tallies are cached for 30 s** (`STATS_CACHE_SECONDS`, 0 disables;
  the series in `/admin/stats/overview` still comes from the daily counters).
  Uptime/db status stay live. The admin login check now calls
  `/admin/domains` instead of `/admin/stats`. The per-entry counts on the
  domain page use the same cache: with a wildcard entry the pattern matches
  most of the table, so counting it per visit was a 780 ms full scan.
- **Trigram indexes** on `addresses.email` and `emails.to_address`
  (migration 004, also in `db/init/schema.sql`): the wildcard counters and the
  admin address/email search become index scans instead of sequential scans.
- **MX caches TXT answers** (SPF, DKIM selector, DMARC) for 10 minutes, failures
  for 30 s, capped at 4096 names: a burst of mail from one provider now does a
  handful of lookups instead of one per message, and a resolver hiccup cannot
  stall every delivery.
- **`countMIMEParts` walks the message once** instead of `bytes.Split`-ing it:
  per-line slice headers are gone, which also removes the newline-flood memory
  amplification found during the security review (10 MB of newlines used to
  allocate ~240 MB).

Tests: 236 Python (one new cache test) and new Go tests for the counter and the
cache.


### Changed - a first visit transfers about a third of what it did

Measured against the live site: the first load pulled ~480 KB (gzipped) over
HTTP/1.1 on a 1-2 Mbps uplink, and the single largest file was the translation
bundle - all sixteen languages in one 444 KB chunk.

- The dictionaries are split: English (the prerender/fallback language) and
  Simplified Chinese ship in the bundle, the other fourteen load on demand
  (~25-40 KB each, cached immutably afterwards). A non-English/Chinese visitor
  sees one short English frame the first time and then their language; the
  language switcher applies the same way.
- nginx now enables HTTP/2 (`http2 on`), so the ~13 first-load files are
  multiplexed over one connection instead of queuing six at a time, and gzip
  runs at level 6 with `gzip_vary` (level 1 was leaving ~15% on the table).
- Verified after deploying: ALPN negotiates h2 on both servers, first load is
  **215.7 KB including a 39 KB `nomodule` polyfill that modern browsers skip**
  (≈176 KB effective, down from ~480 KB), and switching zh-CN -> ja -> ru ->
  zh-CN on both `/` and `/api` renders the right language every time.

## [1.3.2] - 2026-11-16

### Fixed - some languages displayed another language's text

The translation helper scripts assigned text by block index, and two of them
were off by one (or used one value for the whole file), so several blocks
carried their neighbour's language:

- zh-CN showed Traditional Chinese for the API descriptions; ja showed Korean,
  es showed French, de showed Portuguese, ru showed Arabic, hi showed Italian,
  tr showed Indonesian and id showed Vietnamese.
- The dashboard's "busiest day" line was worse: every extra block inherited the
  first language of its file (Korean block in Japanese, Arabic block in
  Russian, Indonesian/Vietnamese in Turkish).
- A script-level audit now runs over all 536 keys: it flags Traditional
  characters in zh-CN (and vice versa), Hangul in Japanese, kana in Korean,
  Latin text in Arabic/Hindi/Russian, and identical long sentences in two
  languages. The remaining identical strings are genuine ("Certificado TLS" in
  es/pt, "Panel HTTPS: ..." in several languages).

## [1.3.1] - 2026-11-16

### Docs - the /api page explains wildcard domains

The wildcard feature worked but the built-in API reference did not mention it:
the create-address entries only said "domain (optional)".

- The create-address and create-permanent descriptions now explain that a
  wildcard entry appears as `*.example.com` in `GET /api/v1/domains` and that
  the request must carry the concrete sub-domain (`team.example.com`).
- The admin add-domain entry documents the `*.example.com` form, and the
  parameter placeholders show it too.
- All 16 languages updated.

## [1.3.0] - 2026-11-16

### Added - wildcard domains ("*.example.com")

Every configured domain was exact, so a mail operation that wanted per-team or
per-customer addresses had to add each sub-domain separately.

- A `domains` entry may now be a wildcard: `*.example.com` accepts any
  sub-domain at any depth (`team.example.com`, `a.b.example.com`). The base
  domain itself stays separate - add `example.com` too if it should work.
- Creating an address takes the concrete sub-domain
  (`POST /addresses {"domain": "team.example.com"}`); the user panel grows a
  sub-domain field (with a generated suggestion) when a wildcard is selected.
  With only wildcards configured, requests without a domain get a generated
  sub-domain instead of failing.
- The MX applies the same rule (DomainSet: exact names + wildcard suffixes), so
  mail for any sub-domain is accepted and stored. Lookalikes are still refused
  ("abc.example.com.evil.net" does not match) and the base does not match.
- Admin: wildcards can be added (single or batch - a leading `*.` is kept now),
  enabled/disabled, removed; the usage counts include the sub-domain addresses;
  the MX check probes a random sub-domain, because that is the name senders
  actually resolve.
- Disabling a wildcard stops new addresses under it while existing ones keep
  receiving, exactly like an exact domain.

DNS: a wildcard entry needs `*.example.com. IN MX 10 <mail host>.` - documented
in `config.yaml.example` and both deployment guides.

Tests: 25 new (235 total) plus Go DomainSet tests.


### Added - sanitized source packages for distribution

Handing someone the repository means handing them the deployment's own domains
and (if a local config ever slipped in) credentials. Each release now produces
a clean source package instead:

- `python release/build.py` builds `release/tempmail-server-<version>-src.tar.gz`
  and `.zip` with per-file SHA-256 checksums, from a clean checkout via
  `git archive` - so build artifacts, local configs and `.git` never enter the
  package.
- The tree is sanitized on the way out (production domains become
  `mail.example.com` / `example.com`) and then scanned: the build refuses to
  produce a package if a production domain, a public IP (third-party examples
  allowlisted), private key material or a credential-shaped assignment
  survives. `--dry-run` runs the same steps without writing anything.
- `release/README.md` documents the process, the allowlisted exceptions and how
  to verify the archive.

## [1.2.10] - 2026-10-14

### Changed - received and created are separate charts

One chart with two stacked bars shared a single scale, and the two series differ
by an order of magnitude: the creation bar was a sliver next to a busy day of
mail and effectively unreadable.

- The activity card is now two charts, each with its own scale, legend and
  busiest-day line: "mail received" (received, of which to permanent mailboxes)
  and "addresses created" (temporary, permanent). Both keep the pointer
  tracking, column highlight and the tooltip with all four numbers.
- The tooltip now stays inside the chart area instead of floating up over the
  KPI cards, and the busiest-day line no longer carries a unit that was wrong
  on the created chart.
- 4 new strings in all 16 languages.

## [1.2.9] - 2026-10-14

### Fixed - the activity chart now really shows its numbers on hover

The bars carried a native `title` tooltip, which only appeared when the pointer
was over the bar itself - a few pixels tall for a quiet day, and absent
entirely for a day with no activity, so most of the chart was not hoverable.

- The whole chart area now tracks the pointer and resolves it to the nearest
  day (or bucket), highlights that column and shows a real tooltip with the
  day's numbers: received, of which to permanent mailboxes, created and what
  cleanup removed. Zero-activity days read as zeros instead of being dead
  space. Tooltip strings added in all 16 languages.

## [1.2.8] - 2026-10-14

### Added - windowed statistics that survive cleanup

The dashboard could only show what still existed: cleanup deletes addresses and
emails, so "how many were created or received last month" had no answer, and
the 24-hour figure silently dropped off a cliff at the retention boundary.

- New `stats_daily` table (migration `003_stats_daily.sql`, also in
  `db/init/schema.sql`) holding per-day counters: addresses and permanent
  mailboxes created, emails received, deliveries to permanent mailboxes,
  bytes, addresses deleted by cleanup, emails purged.
- Counters are written as the events happen: the MX increments on delivery
  (and when the per-address limit purges mail), the API on address/mailbox
  creation and on every cleanup pass. Counter writes are best effort - a
  failure loses one increment and never affects the mail or the request.
- `GET /api/v1/admin/stats/overview?window=1d|7d|30d|365d|all` returns window
  totals, per-day (or weekly/monthly for long windows) series, averages, the
  busiest day, and the live counts (addresses, permanent mailboxes, stored
  mail, unread, storage, uptime, domains with their enabled state).
- The dashboard is rewritten around it: a window selector, six KPI cards
  (created with temporary/permanent split, received with permanent split,
  permanent mailboxes, mail to permanent boxes, cleaned up, daily averages),
  a daily activity chart, and the previous 24-hour/storage/uptime figures kept
  in a "current state" card. `GET /admin/stats` is unchanged for compatibility.
- The migration backfills today's counters from the rows that still exist;
  history is complete from this version on.

Tests: 18 new cases (210 total).
Version 1.2.8.

## [1.2.7] - 2026-10-14

### Fixed - the panel now says that changing TLS needs an MX restart

The MX reads its TLS configuration once at startup (the certificate itself is
reloaded per handshake, but turning STARTTLS on or off is not applied by the
config reload - it is logged as "restart the mx container to apply it").

Toggling `tls.enabled` in the panel therefore took effect in the file while the
running MX kept serving plaintext, with nothing in the UI to say so. Steam's
delivery servers connected, got through MAIL FROM and then quit without ever
sending a recipient - consistent with a sender that requires TLS - and the MX
that had this state was reachable only through its container log.

- `tls.enabled` is now in `RESTART_REQUIRED_KEYS`, so saving it makes the panel
  report that a restart is required.

## [1.2.6] - 2026-10-13

### Added - domains can be disabled without cutting off their users

A domain used to be either configured or gone. Retiring one therefore meant
deleting it, which also stopped mail for the addresses already living on it.

- `config.yaml` gains `disabled_domains: []`, and the admin panel's domain page
  has a state column with enable/disable actions
  (`PATCH /api/v1/admin/domains/{domain}`).
- Disabling blocks only *creation*: the temporary, permanent and API-key
  endpoints reject new addresses on that domain (403), while existing
  addresses keep receiving and keep their mailboxes readable until they expire
  on their own.
- The MX is untouched by design: it still accepts mail for the domain, which is
  what keeps existing addresses alive.
- Disabled domains disappear from the public `GET /api/v1/domains` list, so the
  user panel never offers one it would then reject; a request without a domain
  falls back to the first enabled one, and with every domain disabled the API
  answers 503 with a clear message.
- Adding, bulk-importing or re-adding a domain always lands it enabled, and
  removing one drops it from the disabled list.

Tests: 19 new cases (192 total).

## [1.2.5] - 2026-10-13

### Fixed - the domain check works from networks where dns.google is blocked

The MX check behind the panel's domain page queried dns.google over HTTPS,
which is unreachable from mainland China: every row showed a
`HTTPSConnectionPool(...)` failure and an import reported no DNS result at all.

- The lookup now goes through the container's own resolver first (dnspython,
  so it uses the host's DNS configuration and works wherever the host does),
  falling back to DNS-over-HTTPS with the domestic endpoints first
  (dns.alidns.com, doh.pub, then dns.google).
- Failures report one short line instead of a requests traceback, the full
  detail goes to the log, and the answer carries `source` so an operator can
  see which path resolved it.
- A null MX (RFC 7505, "example.com MX 0 .") is reported as "no records"
  rather than a record with an empty name.

### Fixed - a missing translation key on the bulk-import button

The panel asked for `admin.bulkImporting` while the dictionaries defined
`bulkImportImporting`, so the button showed the raw key while an import ran.
Renamed in all 16 languages.

### Changed - the web image no longer accumulates stale bundles

`web/out` was extracted over the previous export, so chunks from older builds
stayed in the image (and in the grep used to verify a deploy). The export
directory is removed before extraction now.

## [1.2.4] - 2026-10-13

### Added - bulk domain import

Adding a domain one field at a time does not scale when a deployment serves a
dozen of them, so the admin panel's domain page now takes a list, one domain
per line:

- `POST /api/v1/admin/domains/batch` validates the whole list first and writes
  it in a single config update, so a typo half way down cannot leave the file
  half-applied. Already-configured domains, malformed lines and entries beyond
  the 100-domain cap are reported back (`skipped` / `invalid` / `limited`)
  instead of failing the request.
- Pasted input is normalised: `https://` prefixes, paths, `user@domain`,
  `*.example.com`, a trailing dot, comma/space separated lists and `#` comment
  lines all work.
- MX records of the new domains are checked in parallel (off by default in the
  API, on by default in the panel) and the panel reports how many of them do
  not point here yet - the failure mode where mail silently never arrives.

### Changed - the build no longer needs Docker Hub, a fast apt mirror or much disk

- Certificates: unchanged when they are valid; a self-signed one no longer
  keeps the panel behind a browser warning (see 1.2.3).

## [1.2.3] - 2026-10-13

### Fixed - a fresh instance is no longer locked behind a certificate warning

The site redirected HTTP to HTTPS whenever a certificate file existed, and the
installer's own self-signed certificate counts as one. Every visitor - the setup
wizard and the admin panel included - therefore landed on a browser certificate
interstitial before a real certificate had ever been issued, and HSTS was sent
at the same time, pinning that certificate for a year.

- The api now inspects the certificate (`openssl x509 ... -subject -issuer`,
  falling back to CPython's decoder) and publishes `TLS_SELF_SIGNED` into the
  generated `web-config.env`.
- nginx forces HTTPS and sends HSTS only for a certificate browsers actually
  trust. A self-signed certificate, the bundled placeholder or an unreadable
  file leaves plain HTTP working, so the pages that issue a real certificate
  stay reachable.
- The api watches the certificate file and republishes `web-config.env` when it
  changes (issuance, renewal), and the web container regenerates its config on
  both the certificate and that file, so HTTPS enforcement and HSTS switch on
  automatically about 20 seconds after a real certificate lands - no restart.
  The nginx entrypoint also moves the placeholder out of the way by itself:
  it re-resolves the certificate on every regeneration instead of only at boot.
- A certificate the non-root api user cannot read (a hand-installed one in a
  directory it cannot traverse) now logs a warning naming the fix instead of
  silently serving plain HTTP.

### Changed - builds on small and network-restricted hosts

- `api/Dockerfile`: the runtime user is created before the application is
  copied in and `COPY --chown` is used, so the old `chown -R /app` layer - a
  full second copy of site-packages that needed that much free scratch space -
  is gone.
- `APT_MIRROR` build arg (wired to `.env`, alongside the existing `GOPROXY`
  and `PIP_INDEX_URL`) rewrites the Debian sources in the api image; a
  mainland-China host spent 30+ minutes on the single apt step without it.
- `docs/deployment.md`: how to rebuild on a host with very little free disk by
  building elsewhere and piping `docker save | docker load` over ssh.

### Changed - the UI no longer shows the production host

- The setup wizard's IP example and the admin config form's hostname example
  used the live deployment's own address and domain. Every language now shows
  an RFC 5737 documentation address (`203.0.113.10`) and `mail.example.com`.
- Both web Dockerfiles no longer run `apk add openssl` to create a fallback
  certificate: a placeholder certificate (CN=localhost, 10 years) ships in the
  image, which also removes a slow package download on restricted networks.

## [1.2.2] - 2026-10-13

### Changed - a fresh instance may start without domains

A brand-new deployment has no domains until the first-run wizard (or the admin
panel) adds them, and both the MX and the API used to treat an empty domain list
as a fatal configuration error:

- **MX**: `domains: []` no longer refuses to start. It logs a warning and
  refuses every recipient until a domain is configured, then picks the new
  domain up on the next message (v1.2.0's immediate reload) - verified: a
  recipient on a domain added through the wizard is accepted (HTTP-equivalent
  `550 5.1.1 mailbox unavailable`, i.e. the domain is known) within seconds.
- **API**: `reload_settings()` logs a warning instead of raising, so config
  writes are possible before the first domain exists.
- The setup wizard no longer advertises `setup_key_required` once the instance
  is initialized.

## [1.2.1] - 2026-09-28

### Changed - deployment on networks without direct access to Docker Hub / Go / PyPI

- **Prebuilt frontend flow is now a supported option**:
  `docker-compose.prebuilt.yml` builds the web image from an already-exported
  `web/out/` via `web/Dockerfile.runtime`, so the server never runs `npm ci` +
  `next build` (~1 GB of scratch space, and it needs a Node toolchain). Use:
  `docker compose -f docker-compose.yml -f docker-compose.prebuilt.yml up -d --build`.
  `web/.dockerignore` no longer excludes `out/` (2 MB) so the override can see it.
- **Build-time mirrors are configurable**: `api/Dockerfile` takes a
  `PIP_INDEX_URL` build arg and `mx/Dockerfile` a `GOPROXY` one, both wired to
  `.env` (`PIP_INDEX_URL`, `GOPROXY`). On a mainland-China host:
  `GOPROXY=https://goproxy.cn,direct` and
  `PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple/` - without them the
  builds fail on `proxy.golang.org`/`pypi.org` timeouts.
- `.env.example` documents both, and `docs/deployment.md` covers the prebuilt
  path.

Everything is opt-in: defaults keep the previous behaviour, so existing
deployments are unaffected.

## [1.2.0] - 2026-09-25

### Fixed - adding a domain could silently lose mail

- **The MX now accepts a domain added seconds ago.** When a recipient domain is
  unknown, the MX re-reads `config.yaml` before answering instead of replying
  `550 5.7.1 relay access denied` from a stale in-memory snapshot. A domain added
  in the panel is therefore live for the very next message; previously mail that
  arrived inside the reload interval was rejected **permanently** (the sender
  bounces it, so it is lost rather than retried).
- The periodic reload interval dropped from 15s to 5s, so removals (and other
  config edits) propagate faster too.

### Added - the domain flow now tells the operator what is wrong

- **MX record check**: `GET /api/v1/admin/domains/check?domain=...` looks the MX
  records up over DNS-over-HTTPS (no new dependency, `requests` was already
  there) and compares them with `server.hostname`.
- **`POST /api/v1/admin/domains` returns that check** in its response, and the
  admin panel shows the result per domain: green when MX points here, amber with
  the found/expected values when it does not, plus a "check again" action. A
  domain added without a correct MX record would otherwise receive nothing while
  looking perfectly configured - exactly the confusing case an operator hits
  when adding a domain by hand.
- 7 new UI strings in all 16 languages; 3 new tests (147 backend tests).

## [1.1.9] - 2026-09-23

### Changed

- **`server.max_messages_per_hour_per_ip: 0` now really means "no limit".**
  Previously a 0 in the config fell back to the 300/hour default (the getter
  could not tell "unset" from "zero"), so an operator could not switch the guard
  off. The key is now optional: absent -> 300 (defensive default), present and
  0/negative -> unlimited. `server.max_mime_parts` follows the same rule.
- The MX logs the effective values at startup
  (`Per-IP message limit: 300/hour` or `unlimited`) so the setting is verifiable
  from `docker compose logs mx`.

### Why

A large sender pool (AWS SES, used by Twitch: 55 source IPs in 54.240.26.0/24)
delivering ~17k mails/hour saturates a per-IP cap: each IP reached 300 in the
hour and the overflow was rejected with "per-IP message rate limit exceeded"
(1500 rejections observed). The guard is advisory infrastructure, not a spam
filter - DKIM/SPF/DMARC results are still recorded only and never cause a
rejection.

## [1.1.8] - 2026-09-23

### Fixed

- **Service hang caused by database connection-pool exhaustion.** The pool was
  small (5 + 10 overflow) and saturation left the API unable to serve requests:
  creations timed out and `pg_stat_activity` showed the pooled sessions held
  while requests could not proceed. Recovery only needed the pool to be freed,
  so the surrounding safeguards are now in place:

  - **capacity raised to 100** (`pool_size: 20` kept warm + `max_overflow: 80`),
    and Postgres `max_connections` raised to 200 so 100 API connections plus the
    MX's pool actually fit.
  - **Postgres reaps leaked transactions**: `idle_in_transaction_session_timeout
    = 60s` (plus TCP keepalives), so a transaction left open by a hung request
    can never hold a slot forever again.
  - **Fail fast instead of queuing**: `pool_timeout` 30s -> 10s, and
    `pool_reset_on_return: rollback` is now explicit.
  - **Pool watchdog**: a background thread warns (and dumps every thread stack)
    once 80% of the pool is in use, and logs when it recovers.
  - **Stack dumps on demand**: `FAULTHANDLER_SECONDS` (default 120 in compose)
    makes Python print all thread stacks to the container log periodically, so a
    future hang can be diagnosed from `docker compose logs api` instead of
    guesswork.

### Verified

- After the change: 30 concurrent mailbox reads and repeated creations all
  succeed; pooled sessions return to zero checked out; the idle-in-transaction
  count observed during traffic consists of sub-second, in-request states.
- End-to-end re-check: permanent mailbox creation, token login, inbox read,
  temporary address creation, admin stats and the permanent-address page all
  work.

## [1.1.7] - 2026-09-23

### Changed

- **Temporary address creation: 50 per minute per IP** (was 30, originally 10).
- **API-key authenticated permanent-mailbox creation is no longer rate limited
  by default** (`rate_limits.api_create_per_minute: 0`). The key is the
  credential and total growth is bounded by `tempmail.max_permanent_addresses`;
  set a positive value to re-enable a limit, or 0 to disable it again.
- The nginx edge limit is bypassed for that path too (`/api/v1/api/` gets its
  own location without `limit_req`), otherwise the 120/min edge bucket would
  still cap API-key creation.
- Docs, config example and the admin panel hint reflect both values; 4 new tests
  pin the defaults (144 total).

## [1.1.6] - 2026-09-23

### Changed

- **Rate limits are now configurable and less strict for creation.** The old
  fixed values (10 address creations/min, 5 permanent mailbox creations/min per
  IP) were easy to hit in normal use - especially behind a shared NAT, or when
  the operator tests alongside automation on the same public IP. New defaults:
  30/min for temporary addresses, 20/min for permanent mailboxes, 60/min for the
  API-key route, 120/min for the admin API and 300/min for mailbox reads.
- All limits live in `config.yaml` under `rate_limits:` (0 disables one) and are
  editable in the admin panel (**System config -> Rate limits**) with immediate
  effect - the limiter reads the value on every request, no restart needed.
- The temp-mailbox and permanent-mailbox pages now explain a 429 clearly
  ("the limit is per IP address, please wait about a minute") instead of showing
  a generic failure, in all 16 languages.

## [1.1.5] - 2026-09-23

### Added

- **Dedicated permanent-address management page in the admin panel**
  (`/admin/mailboxes`, nav entry "永久地址"): overview cards (mailbox count,
  emails and unread count, storage, retention window with a "run cleanup now"
  button), a creation form that returns the access token once, and a list with
  per-mailbox email count, unread count, storage, creation and last-delivery
  time plus search and paging.
- Per-mailbox actions: **purge emails** (keep the address) and **delete
  mailbox** (address and all emails, with confirmation).
- Five new admin endpoints backing the page: `GET/POST
  /api/v1/admin/permanent-addresses`, `GET .../stats`,
  `POST .../{id}/purge-emails`, `POST .../run-retention` - all authenticated and
  documented on the `/api` docs page (which now covers 37 endpoints).
- Localized page and API descriptions in all 16 languages.

### Fixed

- The new permanent-address list applied its filters only to the count query,
  so the page body listed every address; caught by the new tests.
- Tests: 10 new cases for the management endpoints (136 total).

## [1.1.4] - 2026-09-22

### Fixed

- **React hydration error #418 ("hydration failed because the server rendered
  text didn't match the client")** on every page for non-English visitors: the
  statically exported HTML is built with the default language (the build cannot
  read localStorage), while the client rendered the stored language on its very
  first pass, so every translated string mismatched. The provider now renders
  the default language first and applies the stored one in a layout effect,
  which runs after hydration but **before the browser paints** - the mismatch is
  gone and the chosen language still appears without an English flash.
- Time-dependent text (the "last refreshed HH:MM:SS" line on the permanent
  mailbox page) is no longer part of the prerendered HTML, which was a second
  hydration mismatch source.
- Home page search now searches on Enter, matching the permanent mailbox page
  (previously it waited for the next 15 s auto-refresh).

### Verified

Full functional sweep against the live deployment: temp mailbox (create, copy,
inbox, search hit/miss, reader with HTML/plain toggle, DKIM/SPF/DMARC badges,
delete, new-address dialog), permanent mailbox (create, token panel, show/hide
token, inbox, reader, logout, token login, invalid token rejected), admin panel
(dashboard, emails, addresses with permanent badge, domains, config with masked
secrets, cleanup overview + manual run), API docs page (all 32 endpoints listed,
one-click test returning HTTP 200), 16-language switching incl. RTL Arabic,
theme toggle, MX delivery to both mailbox types, and the public/admin API
surface.

## [1.1.3] - 2026-09-21

### Fixed

- **"Application error: a client-side exception" on the first visit to a page,
  gone after a refresh.** The static HTML was served without any `Cache-Control`,
  so browsers cached it heuristically; every rebuild renames the JS chunk files,
  and the cached HTML then referenced chunks that no longer exist. Filenames are
  now served with an explicit policy:
  - documents (`/`, `/mailbox`, ...): `Cache-Control: no-cache` (revalidate every
    load, 304 when unchanged)
  - `/_next/static/*` (content-hashed): `public, max-age=31536000, immutable`
  - `/admin` and `/api/*` responses: `no-store`
- Security headers moved into a shared include (`/etc/nginx/security-headers.conf`)
  because nginx drops inherited `add_header` directives in any location that
  defines its own - the new cache headers would otherwise have silently removed
  HSTS/CSP/X-Frame-Options from those locations. Verified 5/5 headers on `/`,
  `/admin` and `/api/*`.

## [1.1.2] - 2026-09-21

Second audit pass: closes the items that were still open after 1.1.1. Everything
below was verified on a live deployment.

### Security

- **The web container no longer holds `config.yaml`** (and therefore no database
  password or admin token): the API publishes just `WEB_HOSTNAME`, `ALLOW_IP`,
  `TLS_ENABLED` and `DOCS_ENABLED` into a shared volume that nginx reads.
- **Mailbox tokens are gone from nginx error logs too**: per-request error lines
  ("connect() failed ... /api/v1/<token>/...") used to leak the token even
  though access logs were redacted; the error log now records critical events only.
- **`web.allow_ip_access: false` without `web.hostname` is rejected** instead of
  silently serving every host (fail-open) while the panel claimed otherwise.
- **Public permanent-mailbox creation can be capped** with
  `tempmail.max_permanent_addresses` (0 = unlimited), limiting how far the
  unauthenticated endpoint can grow the database.
- **MX abuse limits**: `server.max_connections` (default 200) caps concurrent
  SMTP sessions, `server.max_messages_per_hour_per_ip` (default 300) caps mail
  floods from one address, and `server.max_mime_parts` (default 100) bounds
  parser work for messages built from thousands of tiny parts.
- **Placeholder database password is refused at startup** by both the API and
  the MX instead of running with a publicly known credential.
- The admin panel is excluded from search engines (`robots.txt` plus an
  `X-Robots-Tag: noindex` and `Cache-Control: no-store` on `/admin`).

### Fixed

- Deleting a mailbox's copy of a message can no longer remove another mailbox's
  copy through the MX per-address quota (recipient-level delete, orphan cleanup
  afterwards).
- MIME fields longer than their database columns (or containing NUL/invalid
  UTF-8) used to make the whole INSERT fail, bouncing legitimate mail with a
  permanent 554; they are now sanitized and truncated on a rune boundary.
- A transient 404 no longer discards the user's temporary address: the page
  confirms with `/info` before rotating, so mail is not lost to a proxy hiccup.
- Config writes are serialized, keep a `config.yaml.bak`, and the API falls back
  to it if the file is unreadable, so a crash mid-write cannot brick startup.
- Changes to CORS, the DB pool size and the max message size are reported as
  `restart_required` and surfaced in the panel (they are read at startup only).
- `cleanup_interval_hours` is re-read every round, so the panel value applies
  without a restart; username length bounds come from the config.
- TLS status uses the `openssl` CLI first and still degrades gracefully.
- Container base images are pinned (`alpine:3.21`, `certbot/certbot:v5.8.0`);
  web and certbot now have healthchecks; `setup.sh` validates domains,
  hostnames and numeric answers before writing YAML, and its weekly maintenance
  cron only prunes dangling images (no longer touching other projects).

### Testing

- 15 new tests (126 total) cover the mailbox cap, safe CORS defaults, rate-limit
  eviction, non-ASCII and quote-containing attachment filenames, the
  restart-required signal, the IP-access guard, config backup/recovery and
  configurable username bounds.

## [1.1.1] - 2026-09-21

Security and completeness release: fixes every issue raised by a full
project-wide audit (backend, SMTP server, frontend, deployment, documentation).

### Security

- **Integration API key is no longer exposed**: `GET /api/v1/admin/config` masks
  every secret-looking key (token/api_key/secret/password) instead of only the
  database password and admin token, and the admin panel redacts secret fields a
  second time before rendering the raw config.
- **HTTPS is enforced** when TLS is enabled (HTTP requests are 301-redirected,
  Let's Encrypt challenge paths excluded) and the generated nginx config now sets
  HSTS, `X-Frame-Options: DENY`, a CSP, `Referrer-Policy` and
  `X-Content-Type-Options: nosniff`, plus `server_tokens off`.
- **Mailbox tokens no longer reach the logs**: nginx logs a redacted request URI
  (`/api/v1/<token>/...`) and the API container runs uvicorn with `--no-access-log`.
- **First-run takeover closed**: while an instance is uninitialized the setup
  wizard additionally requires a one-time setup key that the server prints at
  startup (`docker compose logs api | grep 'Setup key'`).
- **Certificate job injection fixed**: hostnames are validated against a strict
  DNS pattern and passed to certbot as separate arguments instead of being
  word-split into the command line; the certbot job directory is no longer
  world-writable.
- **File permissions**: `config.yaml` 640 (never 666), `.env` 600, `certs/` 750,
  TLS private keys 640; `certs/` and `generated_dns.txt` are now gitignored, and
  the previously committed `api/.coverage` was removed.
- **SMTP hardening**: DKIM verification is capped (`MaxVerifications`) and every
  DNS lookup runs under a timeout, so one message can no longer spawn unbounded
  goroutines and lookups; duplicate `RCPT TO` addresses are stored once; mail to
  an expired address is rejected; permanent/transient failures now return correct
  5xx/4xx SMTP codes instead of misleading replies.
- **Rate limiting**: the in-memory limiter now evicts stale keys, read endpoints
  (`/{token}/*`) are limited too, and nginx adds edge limits for `/api/`,
  `/api/v1/setup/` and `/api/v1/admin/`.
- **Safer defaults**: CORS defaults to no origins and `allow_credentials: false`
  (a wildcard combined with credentials is refused); the public health endpoint
  no longer lists configured domains; addresses are only generated with a CSPRNG.
- **Containers**: two networks split the frontend from the database, `api` and
  `mx` run read-only with `cap_drop: ALL` and `no-new-privileges`, and every
  service has memory/pid limits. The web container mounts `certs/` read-only and
  keeps its self-signed placeholder inside the image.
- **Attachment downloads**: filenames are emitted per RFC 6266 (non-ASCII names
  used to return HTTP 500, a quote could break the header), the MIME type is only
  honoured for render-inert types, and `nosniff` is always sent.

### Fixed

- Deleting an email removed the shared message row for every recipient; it now
  deletes only that mailbox's copy and drops the message once unreferenced
  (same for the permanent-mailbox retention cleanup and the MX per-address
  quota).
- `db/migrations/002_permanent_addresses.sql` now also creates the
  `addresses_type_check` constraint, so an upgraded database matches a fresh
  install; the two migration files no longer share the number `001`.
- Health check in `api/Dockerfile` probed a non-existent path.
- `setup.sh` reported the Let's Encrypt failure branch as dead code under `set -e`
  and left certificates without a renewal job - both fixed (renewal cron is
  installed, certificate files are republished after renewal).
- Version numbers in `package.json`/`main.py` were still 1.0.0 while tags were at
  v1.1.0.

### Documentation

- All 16 READMEs document permanent mailboxes, the integration API key, the
  retention setting, database migrations and backup/restore.
- The `/api` docs page covers all 32 endpoints (was 22) and can send the
  `X-API-Key` header; `server.docs_enabled: false` now really disables
  `/docs`, `/redoc` and `/openapi.json` at the edge.
- `docs/security.md`, `docs/api-server.md`, `docs/mx-server.md` and
  `docs/deployment*.md` were corrected where they contradicted the code.
- The privacy page mentions permanent mailboxes; the panel's remaining hardcoded
  Chinese/English strings (error messages, relative times, uptime) are localized.

### Testing

- 21 new backend tests cover the admin API, the integration key, the setup
  wizard, the permanent-mailbox lifecycle and shared-message deletion (111 total).

## [1.1.0] - 2026-09-21

### Added

- **Permanent mailboxes**: addresses kept forever, emails removed after
  `tempmail.permanent_email_retention_days` (default 30 days).
  - `/mailbox` page: create by username, save the access token, sign in with it;
    inbox/reader layout identical to the temporary mailbox.
  - `POST /api/v1/permanent-addresses` (public, rate limited) and
    `POST /api/v1/api/addresses` (requires `X-API-Key`).
  - Admin panel card to view/regenerate the integration API key.
- **Disk auto-cleanup**: container log rotation (10 MB x 3), journald capped at
  200 MB, weekly Docker prune, monthly apt autoclean - documented in every README.

### Fixed

- Admin address list returned 500 when a permanent mailbox was present.
- Active-address statistics excluded permanent mailboxes.
- Wrong admin token reported "session expired" instead of an invalid-token error.

## [1.0.0] - 2026-09-05

First stable release: tempmail-server + mailbucket integrated with a multilingual
admin panel, setup wizard, TLS automation, access control and security hardening.
