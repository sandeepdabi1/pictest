/**
 * The signature element: a grease-pencil "keeper" mark — the loose, overshooting
 * circle a photo editor draws on a contact sheet around frames worth printing.
 * Here it marks the guest's own frames. The stroke draws itself on mount
 * (respecting prefers-reduced-motion via .keeper-stroke in globals.css).
 *
 * Renders as an absolute overlay; the parent should be `relative`.
 */
export default function KeeperMark({ label }: { label?: string }) {
  return (
    <span className="pointer-events-none absolute inset-0 z-[1]" aria-hidden="true">
      <svg viewBox="0 0 100 100" className="h-full w-full" preserveAspectRatio="xMidYMid meet">
        {/* Hand-drawn loop with a grease-pencil overshoot at the start. */}
        <path
          className="keeper-stroke"
          d="M30 16 C12 22 8 50 16 70 C24 90 60 92 80 78 C97 66 96 32 76 20 C58 9 34 11 22 22 C19 25 17 28 16 31"
        />
      </svg>
      {label && (
        <span className="data absolute left-2 top-2 bg-mark px-1.5 py-0.5 text-[0.625rem] font-bold uppercase tracking-wider text-white">
          {label}
        </span>
      )}
    </span>
  );
}
