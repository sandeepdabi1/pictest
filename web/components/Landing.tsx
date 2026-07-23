import Reveal from "@/components/Reveal";
import KeeperMark from "@/components/KeeperMark";

// Muted, photographic tones for the product-view thumbnails — no real photos.
const VTONES = [
  "linear-gradient(150deg,#cdc6b6,#948975)",
  "linear-gradient(150deg,#d7c7ac,#a78c60)",
  "linear-gradient(150deg,#b7b1a4,#7a7264)",
  "linear-gradient(150deg,#c8bda6,#8a7a5b)",
  "linear-gradient(150deg,#c2c4c0,#82817a)",
  "linear-gradient(150deg,#d3c3a9,#9c8a6a)",
  "linear-gradient(150deg,#bcb6a8,#6f685b)",
  "linear-gradient(150deg,#cabfa8,#8f7d5e)",
];

/**
 * Concept "product-in-action" visual: a stylized Find-my-photos results panel.
 * A selfie query, a grid of results with the grease-pencil keeper mark + match
 * scores striking the found frames, and a bold oxblood accent block behind —
 * the Daylight-style "show the product working" treatment, no real photos.
 */
function HeroVisual() {
  const matches: Record<number, string> = { 1: ".98", 3: ".97", 6: ".95" };
  return (
    <div className="relative">
      {/* bold accent block, peeking behind the panel */}
      <div aria-hidden className="absolute -right-3 -top-3 h-24 w-24 bg-mark sm:h-28 sm:w-28" />

      <div className="panel grain relative">
        {/* app-style title bar */}
        <div className="flex items-center justify-between gap-2 bg-ink px-4 py-2.5 text-paper">
          <span className="data text-[11px] uppercase tracking-[0.18em]">Find my photos</span>
          <span className="data text-[11px] text-paper/70">24 found</span>
        </div>

        <div className="space-y-3 p-3 sm:p-4">
          {/* selfie query */}
          <div className="flex items-center gap-3">
            <span className="frame h-10 w-10 shrink-0">
              <span
                className="absolute inset-0"
                style={{ backgroundImage: "radial-gradient(120% 120% at 40% 30%,#d8c8ad,#8a7a5c)" }}
              />
            </span>
            <span className="eyebrow">selfie · matched by face, in seconds</span>
          </div>

          {/* results grid */}
          <div className="grid grid-cols-4 gap-1.5">
            {VTONES.map((tone, i) => (
              <figure key={i} className="frame zoom">
                <span className="tone absolute inset-0" style={{ backgroundImage: tone }} />
                {matches[i] && <KeeperMark label={matches[i]} />}
              </figure>
            ))}
          </div>
        </div>

        {/* readout annotations */}
        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 py-2.5">
          <span className="eyebrow">Top match .98</span>
          <span className="eyebrow">446 indexed</span>
          <span className="eyebrow">No sign-up</span>
        </div>
      </div>
    </div>
  );
}

/* The signature: the grease-pencil "keeper" circle draws itself around a
   phrase — the darkroom mark bound to the type, not floating over an empty
   frame. Stroke stays uniform while the ellipse stretches to the words. */
function Marked({ children }: { children: React.ReactNode }) {
  return (
    <span className="relative inline-block whitespace-nowrap">
      <span className="relative z-[1]">{children}</span>
      <svg
        aria-hidden
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className="pointer-events-none absolute -left-[4%] -top-[16%] h-[132%] w-[108%]"
      >
        <ellipse
          cx="50"
          cy="50"
          rx="47"
          ry="40"
          pathLength={1}
          vectorEffect="non-scaling-stroke"
          className="mark-draw"
          transform="rotate(-3 50 50)"
        />
      </svg>
    </span>
  );
}

/* Contact-print corner registration marks — a real darkroom detail that reads
   as craft without needing photography. */
function CropMarks() {
  const base = "pointer-events-none absolute h-4 w-4 opacity-30";
  return (
    <>
      <span className={`${base} left-0 top-0 border-l border-t border-ink`} />
      <span className={`${base} right-0 top-0 border-r border-t border-ink`} />
      <span className={`${base} bottom-0 left-0 border-b border-l border-ink`} />
      <span className={`${base} bottom-0 right-0 border-b border-r border-ink`} />
    </>
  );
}

export default function Landing() {
  return (
    <div className="space-y-28 pb-10 sm:space-y-36">
      {/* ---- HERO: type-led, contact-print craft ----------------------- */}
      <section className="grain relative -mx-2 px-2 pb-14 pt-10 sm:-mx-4 sm:px-4 sm:pb-20 sm:pt-16">
        <CropMarks />
        <div className="grid items-center gap-12 lg:grid-cols-[1.05fr_0.95fr] lg:gap-14">
          <Reveal>
            <div className="mb-8 flex items-center justify-between">
              <span className="eyebrow">Face-match photo delivery</span>
              <span className="eyebrow hidden sm:block">Roll 06 · 36 exp.</span>
            </div>

            <h1 className="display-hero">
              Every guest finds
              <br />
              every frame{" "}
              <span className="italic">
                <Marked>they&apos;re in.</Marked>
              </span>
            </h1>

            <p className="mt-8 max-w-lg text-lg leading-relaxed text-ink/75">
              The selfie is the search. Upload the take once — each guest snaps a
              selfie and gets every photo, and every video, they appear in. No
              scrolling ten thousand exposures. No app to install.
            </p>

            <div className="mt-9 flex flex-wrap items-center gap-3">
              <a href="/register" className="btn btn-mark btn-lg lift group">
                Create a gallery
                <span aria-hidden className="transition-transform duration-300 group-hover:translate-x-1">
                  →
                </span>
              </a>
              <a href="#how" className="btn btn-line btn-lg lift">
                See how it works
              </a>
            </div>

            {/* EXIF-style baseline detail — darkroom vernacular, quiet craft. */}
            <div className="mt-12 flex flex-wrap gap-x-8 gap-y-1 border-t border-line pt-4">
              <span className="eyebrow">Selfie search</span>
              <span className="eyebrow">One QR to share</span>
              <span className="eyebrow">Photos + video</span>
              <span className="eyebrow">No guest sign-up</span>
            </div>
          </Reveal>

          <Reveal delay={140}>
            <HeroVisual />
          </Reveal>
        </div>
      </section>

      {/* ---- SIGNATURE STATEMENT --------------------------------------- */}
      <section className="rule pt-16">
        <Reveal className="mx-auto max-w-3xl text-center">
          <span className="eyebrow">The idea</span>
          <p className="display-2 mt-5 text-balance">
            Ten thousand frames. One face.{" "}
            <span className="italic text-mark">Seconds to find it.</span>
          </p>
          <p className="mx-auto mt-6 max-w-xl leading-relaxed text-muted">
            On upload, every face in the album is indexed. A guest&apos;s selfie
            becomes the query — the contact sheet marks their keepers by face, not
            by endless scrolling. Private galleries stay closed until a face that
            belongs opens them.
          </p>
        </Reveal>
      </section>

      {/* ---- HOW IT WORKS ---------------------------------------------- */}
      <section id="how" className="rule scroll-mt-24 pt-16">
        <Reveal className="mb-10 flex items-end justify-between gap-6">
          <h2 className="display-2 max-w-md">From camera to keepers.</h2>
          <span className="eyebrow hidden sm:block">03 steps</span>
        </Reveal>
        <div className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-3">
          {[
            ["01", "Upload the take", "Drag in the whole album — folders and all. Faces are indexed the moment they land."],
            ["02", "Share one QR", "Every event gets a QR and a link. Print it, project it, drop it in the group chat."],
            ["03", "Guests find themselves", "A selfie pulls every frame they appear in — photos and video. They mark keepers and download."],
          ].map(([no, title, body], i) => (
            <Reveal key={no} delay={i * 110} className="h-full">
              <div className="flex h-full flex-col gap-3 bg-paper p-7">
                <span className="data text-mark">{no}</span>
                <h3 className="font-display text-xl">{title}</h3>
                <p className="text-sm leading-relaxed text-muted">{body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ---- FEATURE GRID ---------------------------------------------- */}
      <section className="rule pt-16">
        <Reveal className="mb-10">
          <span className="eyebrow">Everything the delivery needs</span>
          <h2 className="display-2 mt-3 max-w-lg">Built for the whole handoff.</h2>
        </Reveal>
        <div className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
          {[
            ["Selfie search", "One face finds every frame — powered by on-ingest indexing."],
            ["Now on video", "Guests are matched inside clips, not just stills."],
            ["One QR to share", "A printable code and link per event. No accounts for guests."],
            ["WhatsApp delivery", "Guests share their found photos in a tap."],
            ["Bulk download", "Grab every matched frame as one ZIP."],
            ["Guest uploads", "Collect the crowd's photos back into the album."],
            ["Watermark & gate", "Protect originals; open downloads when you're ready."],
            ["Selfie-gated privacy", "Private galleries only open to faces that belong."],
          ].map(([title, body], i) => (
            <Reveal key={title} delay={(i % 4) * 90} className="h-full">
              <div className="lift flex h-full flex-col gap-2 bg-paper p-6 hover:bg-paper-2">
                <h3 className="font-display text-lg leading-tight">{title}</h3>
                <p className="text-sm leading-relaxed text-muted">{body}</p>
              </div>
            </Reveal>
          ))}
        </div>
      </section>

      {/* ---- CLOSING BAND (cinematic dark climax) ---------------------- */}
      <section>
        <Reveal>
          <div className="grain relative overflow-hidden rounded-sm bg-ink px-8 py-20 text-paper sm:px-16 sm:py-28">
            <div className="mx-auto max-w-2xl space-y-7 text-center">
              <span className="eyebrow text-paper/50">Your next event</span>
              <h2 className="display-2 text-paper">
                Deliver it like the
                <br />
                <span className="italic">work deserves.</span>
              </h2>
              <p className="mx-auto max-w-md leading-relaxed text-paper/70">
                Upload once. Let every guest find themselves. Spend the evening
                shooting, not sorting.
              </p>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <a href="/register" className="btn lift bg-paper text-ink hover:bg-mark hover:text-paper">
                  Create a gallery
                </a>
                <a href="/login" className="btn lift border border-paper/25 text-paper hover:border-paper">
                  Log in
                </a>
              </div>
            </div>
          </div>
        </Reveal>
      </section>

      {/* ---- FOOTER ---------------------------------------------------- */}
      <footer className="rule flex flex-col gap-6 pt-10 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-display text-2xl tracking-tight">WeSharePhotos</p>
          <p className="eyebrow">Face-match photo delivery · Est. 2026</p>
        </div>
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <a href="/register" className="ulink text-sm text-ink/80">Create a gallery</a>
          <a href="/login" className="ulink text-sm text-ink/80">Log in</a>
          <a href="#how" className="ulink text-sm text-ink/80">How it works</a>
        </div>
      </footer>
    </div>
  );
}
