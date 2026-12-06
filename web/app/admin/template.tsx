// A template is mounted again on every navigation, so what is here plays on
// each page change: the page's content fades in. (The public pages have
// their own, which also slides; this is the panel's.) The keyframes end on
// "transform: none", so nothing inside is left in a containing block.
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="animate-page">{children}</div>
}
