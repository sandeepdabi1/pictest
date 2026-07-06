"use client";

import { useEffect } from "react";

/** App-wide error boundary: friendly recovery UI instead of a blank crash.
 *  The console.error lands in Vercel's function logs for diagnosis. */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app-error]", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-sm space-y-8 py-16 text-center">
      <div className="space-y-2">
        <span className="eyebrow">Frame damaged</span>
        <h1 className="font-display text-3xl tracking-tight">Something went wrong</h1>
        <p className="text-sm text-muted">
          It&apos;s not you — a hiccup on our side. Your photos are safe.
        </p>
        {error.digest && <p className="data text-xs text-muted">ref: {error.digest}</p>}
      </div>
      <div className="flex justify-center gap-2">
        <button onClick={reset} className="btn btn-mark">
          Try again
        </button>
        <a href="/" className="btn btn-line">
          Go home
        </a>
      </div>
    </div>
  );
}
