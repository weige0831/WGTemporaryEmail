// A template is mounted again on every navigation, so what is here plays on
// each page change: the new page's content rises into place while the header
// above it stays put (the anchor the eye keeps). The keyframes end on
// "transform: none", so nothing inside is left in a containing block.
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="animate-page">{children}</div>
}
