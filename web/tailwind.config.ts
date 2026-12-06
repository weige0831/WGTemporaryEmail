import type { Config } from "tailwindcss";
import animate from "tailwindcss-animate";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
          hover: "hsl(var(--primary-hover))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))",
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))",
        },
        info: {
          DEFAULT: "hsl(var(--info))",
          foreground: "hsl(var(--info-foreground))",
        },
        overlay: "hsl(var(--overlay))",
        chart: {
          1: "hsl(var(--chart-1))",
          2: "hsl(var(--chart-2))",
          3: "hsl(var(--chart-3))",
        },
        // The colour of the mailbox the page is for (globals.css, --kind):
        // the default takes opacity modifiers; "ink" is for text, "solid"
        // carries white.
        kind: {
          DEFAULT: "hsl(var(--kind))",
          ink: "hsl(var(--kind-ink))",
          solid: "hsl(var(--kind-solid))",
        },
        // A whole colour, not a channel triplet: no opacity modifiers on it.
        avatar: {
          DEFAULT: "var(--avatar-bg)",
          foreground: "var(--avatar-fg)",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 4px)",
        sm: "calc(var(--radius) - 8px)",
        xl: "calc(var(--radius) + 4px)",
      },
      fontFamily: {
        // Inter and Geist Mono are self-hosted by next/font (app/layout.tsx);
        // the rest of the stack covers the scripts they do not carry.
        sans: [
          "var(--font-inter)",
          "ui-sans-serif",
          "system-ui",
          "-apple-system",
          "Segoe UI",
          "PingFang SC",
          "Hiragino Sans GB",
          "Microsoft YaHei",
          "Noto Sans CJK SC",
          "sans-serif",
        ],
        mono: [
          "var(--font-geist-mono)",
          "ui-monospace",
          "SFMono-Regular",
          "Menlo",
          "Consolas",
          "Liberation Mono",
          "monospace",
        ],
      },
      boxShadow: {
        xs: "var(--shadow-xs)",
        card: "var(--shadow-card)",
        "card-hover": "var(--shadow-card-hover)",
        popover: "var(--shadow-popover)",
        drawer: "var(--shadow-drawer)",
      },
      // Motion tokens. duration-fast 150ms (hover, an icon that is swapped),
      // duration-base 240ms (entering), duration-slow 360ms (dialog, drawer),
      // duration-slower 480ms (a page, the first screen).
      transitionTimingFunction: {
        out: "var(--ease-out)",
        in: "var(--ease-in)",
        spring: "var(--ease-spring)",
      },
      transitionDuration: {
        fast: "150ms",
        base: "240ms",
        slow: "360ms",
        slower: "480ms",
      },
      keyframes: {
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "fade-up": {
          from: { opacity: "0", transform: "translateY(8px)" },
          to: { opacity: "1", transform: "none" },
        },
        "fade-down": {
          from: { opacity: "0", transform: "translateY(-8px)" },
          to: { opacity: "1", transform: "none" },
        },
        "scale-in": {
          from: { opacity: "0", transform: "scale(0.96)" },
          to: { opacity: "1", transform: "none" },
        },
        // A page that comes in from the side the visitor is going to. How
        // far is --page-from (globals.css turns it round for a page that
        // reads from the right, where the end of the row of tabs is at the
        // left).
        "page-next": {
          from: { opacity: "0", transform: "translateX(var(--page-from, 2.5rem))" },
          to: { opacity: "1", transform: "none" },
        },
        "page-prev": {
          from: { opacity: "0", transform: "translateX(calc(var(--page-from, 2.5rem) * -1))" },
          to: { opacity: "1", transform: "none" },
        },
        // A soft spot of colour in the background of the page, that is never
        // quite still: there and back, slowly (only its transform moves).
        drift: {
          "0%, 100%": { transform: "translate3d(0, 0, 0) scale(1)" },
          "50%": { transform: "translate3d(7%, -9%, 0) scale(1.12)" },
        },
        "spin-once": {
          to: { transform: "rotate(360deg)" },
        },
        shimmer: {
          from: { backgroundPosition: "200% 0" },
          to: { backgroundPosition: "-200% 0" },
        },
        "pulse-ring": {
          "0%": { transform: "scale(0.7)", opacity: "0.55" },
          "100%": { transform: "scale(2.1)", opacity: "0" },
        },
        // A mail that has just arrived: a wash of the colour of the mailbox
        // that goes away.
        arrive: {
          "0%": { backgroundColor: "hsl(var(--kind) / 0.18)" },
          "100%": { backgroundColor: "transparent" },
        },
        "draw-check": {
          from: { strokeDashoffset: "48" },
          to: { strokeDashoffset: "0" },
        },
        // A column of a chart, from the ground up (the column's own box is
        // what scales: transform-box fill-box on it).
        grow: {
          from: { transform: "scaleY(0)" },
          to: { transform: "scaleY(1)" },
        },
        // A form that was refused: what was given shakes, once, as a head does.
        shake: {
          "0%, 100%": { transform: "translateX(0)" },
          "20%, 60%": { transform: "translateX(-6px)" },
          "40%, 80%": { transform: "translateX(6px)" },
        },
        // An icon that takes the place of another one: a small overshoot.
        pop: {
          "0%": { transform: "scale(0.4)", opacity: "0" },
          "60%": { transform: "scale(1.15)", opacity: "1" },
          "100%": { transform: "scale(1)", opacity: "1" },
        },
      },
      animation: {
        // "backwards", never "forwards": an entrance that keeps its last frame
        // keeps a transform on the element (even an identity one), and a
        // transformed ancestor is where its position:fixed descendants are
        // placed - a tab bar meant for the bottom of the screen would end up
        // at the bottom of the page. The last frame is the element's own
        // state anyway, so nothing changes when it is let go.
        "fade-in": "fade-in 240ms var(--ease-out) backwards",
        "fade-up": "fade-up 360ms var(--ease-out) backwards",
        "fade-down": "fade-down 150ms var(--ease-in) backwards",
        "scale-in": "scale-in 200ms var(--ease-out) backwards",
        "spin-once": "spin-once 500ms var(--ease-out)",
        shimmer: "shimmer 1.6s linear infinite",
        "pulse-ring": "pulse-ring 2.4s var(--ease-out) infinite",
        // The page itself only fades (what it holds rises in, each a little
        // later); from one mailbox to another it also comes in from the side
        // the visitor is going to.
        page: "fade-in 240ms var(--ease-out)",
        "page-next": "page-next 520ms var(--ease-out) backwards",
        "page-prev": "page-prev 520ms var(--ease-out) backwards",
        drift: "drift 26s ease-in-out infinite",
        arrive: "arrive 2.5s var(--ease-out) backwards",
        "draw-check": "draw-check 600ms 120ms var(--ease-out) backwards",
        grow: "grow 480ms var(--ease-out) backwards",
        shake: "shake 360ms var(--ease-out)",
        pop: "pop 280ms var(--ease-out) backwards",
      },
    },
  },
  plugins: [animate],
};
export default config;
