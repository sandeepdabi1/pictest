import Reveal from "@/components/Reveal";
import type { ReactNode } from "react";

/**
 * Premium two-column frame for the auth screens: an editorial brand panel on
 * the left (desktop) that carries the landing's identity, and a clean form on
 * the right. Collapses to a single centered column on mobile.
 */
export default function AuthShell({
  eyebrow,
  title,
  subtitle,
  children,
  footer,
}: {
  eyebrow: string;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <Reveal className="grid items-stretch gap-12 lg:grid-cols-2 lg:gap-20 lg:py-6">
      {/* Brand / editorial side (desktop only) */}
      <aside className="relative hidden flex-col justify-between p-6 lg:flex">
        {/* contact-print crop corners */}
        <span className="pointer-events-none absolute left-0 top-0 h-4 w-4 border-l border-t border-ink opacity-30" />
        <span className="pointer-events-none absolute right-0 top-0 h-4 w-4 border-r border-t border-ink opacity-30" />
        <span className="pointer-events-none absolute bottom-0 left-0 h-4 w-4 border-b border-l border-ink opacity-30" />
        <span className="pointer-events-none absolute bottom-0 right-0 h-4 w-4 border-b border-r border-ink opacity-30" />

        <span className="eyebrow">Face-match photo delivery</span>
        <div>
          <p className="display-2 max-w-md">
            Every guest finds every frame{" "}
            <span className="italic text-mark">they&apos;re in.</span>
          </p>
          <p className="mt-6 max-w-sm leading-relaxed text-muted">
            Upload the take once. Each guest snaps a selfie and gets every photo
            — and every video — they appear in. No scrolling ten thousand
            exposures.
          </p>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          <span className="eyebrow">Selfie search</span>
          <span className="eyebrow">One QR</span>
          <span className="eyebrow">Photos + video</span>
        </div>
      </aside>

      {/* Form side */}
      <div className="mx-auto w-full max-w-sm lg:mx-0 lg:max-w-md lg:self-center">
        <div className="mb-7 space-y-2">
          <span className="eyebrow lg:hidden">{eyebrow}</span>
          <h1 className="display-2">{title}</h1>
          {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
        </div>
        <div className="panel p-6 sm:p-7">{children}</div>
        {footer && <p className="mt-6 text-center text-sm text-muted">{footer}</p>}
      </div>
    </Reveal>
  );
}
