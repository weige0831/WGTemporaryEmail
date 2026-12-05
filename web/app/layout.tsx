import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { GeistMono } from "geist/font/mono";
import "./globals.css";
import { AppProviders } from "@/components/providers";
import { SITE_NAME, SITE_TAGLINE } from "@/lib/site";

// Both fonts are downloaded at build time and served from this origin: the
// page asks no other server for anything. Inter carries the Latin text, Geist
// Mono the addresses, tokens and code; the other scripts come from the
// visitor's system fonts (see fontFamily in tailwind.config.ts).
const inter = Inter({ subsets: ["latin"], display: "swap", variable: "--font-inter" });

export const metadata: Metadata = {
  title: {
    default: `${SITE_NAME} - ${SITE_TAGLINE}`,
    // Pages set their own title in the browser (useDocumentTitle); this is
    // what a crawler or a first, un-hydrated visit sees.
    template: `%s · ${SITE_NAME}`,
  },
  description:
    "Free disposable temporary email addresses. Protect your privacy with anonymous email.",
  applicationName: SITE_NAME,
};

export const viewport: Viewport = {
  // The browser's own UI takes the colour of whichever theme is active.
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8f9fb" },
    { media: "(prefers-color-scheme: dark)", color: "#0b0d12" },
  ],
  colorScheme: "light dark",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} ${GeistMono.variable} font-sans antialiased`}>
        <AppProviders>{children}</AppProviders>
      </body>
    </html>
  );
}
