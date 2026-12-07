// The colours of things, in one place.

// The three mailboxes, a colour each: the chip of the tab that is in use
// (white goes on it), and what the name of the mailbox is written in where it
// stands out - deep enough to be read on a card, in both themes. The same
// colours are on the page as --kind (globals.css, data-mailbox).
//
// "glow" is the shadow under the chip, in its own colour: written out for
// each, because the chip takes the colour of the tab it glides to while the
// page is already the colour of that tab - a shadow that followed --kind
// would change at once, before the chip arrived. "wash" is that colour as a
// wash under the name of the mailbox in the bar at the bottom of a phone,
// for the same reason.
export const MAILBOX_TONES = [
  {
    solid: "bg-[hsl(243_75%_54%)]",
    ink: "text-[hsl(244_58%_45%)] dark:text-[hsl(235_89%_76%)]",
    glow: "shadow-[0_3px_10px_-3px_hsl(243_75%_54%/0.6)]",
    wash: "bg-[hsl(243_75%_54%/0.13)] dark:bg-[hsl(235_89%_76%/0.18)]",
  },
  {
    // 27 %, not 28: white on it is 5.1:1; at 28 it was 4.8.
    solid: "bg-[hsl(174_80%_27%)] dark:bg-[hsl(172_66%_30%)]",
    ink: "text-[hsl(175_85%_22%)] dark:text-[hsl(172_78%_62%)]",
    glow: "shadow-[0_3px_10px_-3px_hsl(174_80%_28%/0.7)]",
    wash: "bg-[hsl(174_80%_28%/0.13)] dark:bg-[hsl(172_78%_62%/0.18)]",
  },
  {
    // 37 %, not 39: white on it is 5.0:1; at 39 it was 4.6.
    solid: "bg-[hsl(26_90%_37%)] dark:bg-[hsl(28_88%_36%)]",
    ink: "text-[hsl(24_88%_34%)] dark:text-[hsl(38_96%_64%)]",
    glow: "shadow-[0_3px_10px_-3px_hsl(26_90%_39%/0.7)]",
    wash: "bg-[hsl(26_90%_39%/0.13)] dark:bg-[hsl(38_96%_64%/0.18)]",
  },
] as const

// The tile of the mailbox the page is for: its colour, from one edge of it
// to the other, white on it, a shadow of it below.
export const KIND_TILE =
  "bg-gradient-to-br from-[hsl(var(--kind-from))] to-[hsl(var(--kind-to))] text-white shadow-[0_10px_20px_-10px_hsl(var(--kind)/0.8)]"

// Nine tints for a tile that holds an icon - a feature of the site, a step
// of the wizard, a figure of the admin panel: a wash of a colour with the
// icon in the deep of it, deep enough to be read on the wash (4.5:1) in
// both themes, and white on the chips of the mailboxes at 4.5:1 at least
// (contrast.py in the audit measured every pair of this file). Which tint a
// thing gets is by what it means (a shield is
// green, a bolt is gold), not by its place in a row: in a row, the second
// and the fifth were the same colour whoever they were about.
export const TONES = [
  "bg-primary/10 text-primary",
  "bg-[hsl(262_78%_58%/0.12)] text-[hsl(262_60%_45%)] dark:bg-[hsl(262_86%_76%/0.16)] dark:text-[hsl(262_86%_76%)]",
  "bg-[hsl(300_75%_55%/0.12)] text-[hsl(300_62%_42%)] dark:bg-[hsl(300_95%_78%/0.16)] dark:text-[hsl(300_95%_78%)]",
  "bg-destructive/10 text-destructive",
  "bg-[hsl(24_92%_50%/0.14)] text-[hsl(24_88%_34%)] dark:bg-[hsl(30_96%_66%/0.16)] dark:text-[hsl(30_96%_66%)]",
  "bg-[hsl(42_96%_50%/0.18)] text-[hsl(32_90%_32%)] dark:bg-[hsl(42_96%_66%/0.16)] dark:text-[hsl(42_96%_66%)]",
  "bg-success/10 text-success",
  "bg-[hsl(174_72%_36%/0.12)] text-[hsl(175_85%_24%)] dark:bg-[hsl(172_78%_62%/0.16)] dark:text-[hsl(172_78%_62%)]",
  "bg-info/10 text-info",
] as const

// The tint by number: 0 indigo, 1 violet, 2 fuchsia, 3 rose, 4 orange, 5 gold,
// 6 green, 7 teal, 8 sky.
export const toneOf = (index: number) => TONES[index % TONES.length]
