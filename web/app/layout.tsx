import type { Metadata } from "next";
import { Fraunces, Hanken_Grotesk, Space_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";
import AuthNav from "@/components/AuthNav";

const display = Fraunces({
  subsets: ["latin"],
  style: ["normal", "italic"],
  variable: "--font-fraunces",
  display: "swap",
});
const body = Hanken_Grotesk({
  subsets: ["latin"],
  variable: "--font-hanken",
  display: "swap",
});
const mono = Space_Mono({
  subsets: ["latin"],
  weight: ["400", "700"],
  variable: "--font-space",
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base so per-page OG images resolve to real URLs in link previews.
  metadataBase: new URL(
    process.env.APP_URL ?? process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  ),
  title: "WeSharePhotos — face-match photo delivery",
  description:
    "Photographers upload the album once. Guests find every frame they're in with a selfie.",
  openGraph: {
    siteName: "WeSharePhotos",
    type: "website",
    title: "WeSharePhotos — face-match photo delivery",
    description:
      "Photographers upload the album once. Guests find every frame they're in with a selfie.",
  },
};

/** Tiny contact-sheet mark: 3×3 frames, one struck in grease-red — the found face. */
function SheetMark() {
  const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden className="shrink-0">
      {cells.map((i) => {
        const x = (i % 3) * 7;
        const y = Math.floor(i / 3) * 7;
        const found = i === 4;
        return (
          <rect
            key={i}
            x={x + 0.5}
            y={y + 0.5}
            width="5"
            height="5"
            fill={found ? "var(--color-mark)" : "none"}
            stroke={found ? "var(--color-mark)" : "var(--color-ink)"}
            strokeWidth="1"
          />
        );
      })}
    </svg>
  );
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}>
      <body className="flex min-h-screen flex-col">
        <header className="sticky top-0 z-10 border-b border-line bg-paper/85 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
            <a href="/" className="flex items-center gap-2.5">
              <SheetMark />
              <span className="font-display text-lg font-medium tracking-tight">WeSharePhotos</span>
              <span className="eyebrow hidden sm:inline">/ the contact sheet</span>
            </a>
            <AuthNav />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10 sm:py-14">{children}</main>

        <footer className="rule">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-6 py-6">
            <span className="eyebrow">WeSharePhotos — face-match photo delivery</span>
            <span className="eyebrow">Est. 2026</span>
          </div>
        </footer>
        <Analytics />
      </body>
    </html>
  );
}
