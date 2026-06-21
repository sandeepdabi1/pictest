import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "PicTest — AI Photo Sharing",
  description: "Upload an event album. Guests find their photos with a selfie.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <header className="border-b border-white/10">
          <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
            <a href="/" className="text-lg font-semibold tracking-tight">
              📸 PicTest
            </a>
            <nav className="text-sm text-white/60">AI face-match photo sharing</nav>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
      </body>
    </html>
  );
}
