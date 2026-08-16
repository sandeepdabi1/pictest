import type { Metadata } from "next";
import { Bricolage_Grotesque, Inter, JetBrains_Mono } from "next/font/google";
import { Analytics } from "@vercel/analytics/next";
import "./globals.css";
import AuthNav from "@/components/AuthNav";

const display = Bricolage_Grotesque({
  subsets: ["latin"],
  variable: "--font-display-face",
  display: "swap",
});
const body = Inter({
  subsets: ["latin"],
  variable: "--font-body-face",
  display: "swap",
});
const mono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono-face",
  display: "swap",
});

export const metadata: Metadata = {
  // Absolute base so per-page OG images resolve to real URLs in link previews.
  //
  // `||`, not `??`. An empty string is not nullish, so `??` passes it straight
  // to new URL(), which throws "Invalid URL" and fails the whole build at page
  // collection — with an error naming /_not-found, which points nowhere near
  // the actual cause. A defined-but-empty APP_URL is exactly what a CI or
  // `vercel build` environment produces when the variable is marked sensitive
  // and so pulls as "".
  metadataBase: new URL(
    process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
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
        {/* Motion components server-render with opacity:0 and only animate in
            once JS hydrates. Without this, a crawler or a visitor with JS off
            would see blank sections — so force them visible when JS is absent. */}
        <noscript>
          <style>{`[style*="opacity:0"],[style*="opacity: 0"]{opacity:1!important;transform:none!important}`}</style>
        </noscript>
        <header className="sticky top-0 z-30 border-b border-line bg-paper/70 backdrop-blur-xl">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
            <a href="/" className="group flex items-center gap-2.5">
              <SheetMark />
              <span className="font-display text-lg font-semibold tracking-tight">WeSharePhotos</span>
            </a>
            <AuthNav />
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10 sm:py-14">{children}</main>

        <Analytics />
      </body>
    </html>
  );
}
