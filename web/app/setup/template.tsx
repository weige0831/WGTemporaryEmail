// A template is mounted again on every navigation, so what is here plays
// when the page starts: its content fades in. The keyframes end on
// "transform: none", so nothing inside is left in a containing block.
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="animate-page">{children}</div>
}
