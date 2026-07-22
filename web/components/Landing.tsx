import Reveal from "@/components/Reveal";
import KeeperMark from "@/components/KeeperMark";

/* Muted, photographic tones — evoke a contact sheet of frames without stock
   photos (the brief rightly bans them). Swap any `tone` for a real <img> later. */
const TONES = [
  "linear-gradient(150deg,#cdc6b6,#948975)",
  "linear-gradient(150deg,#d7c7ac,#a78c60)",
  "linear-gradient(150deg,#b7b1a4,#7a7264)",
  "linear-gradient(150deg,#c8bda6,#8a7a5b)",
  "linear-gradient(150deg,#c2c4c0,#82817a)",
  "linear-gradient(150deg,#d3c3a9,#9c8a6a)",
  "linear-gradient(150deg,#bcb6a8,#6f685b)",
  "linear-gradient(150deg,#cabfa8,#8f7d5e)",
  "linear-gradient(150deg,#c6c0b2,#8b8474)",
  "linear-gradient(150deg,#d9cbb2,#b0966e)",
  "linear-gradient(150deg,#b9b3a5,#767061)",
  "linear-gradient(150deg,#cdbfa6,#93805f)",
];

/* Hero contact sheet: tonal frames, three struck with the grease-pencil keeper
   mark — the product's whole promise in one image. */
function HeroSheet() {
  const keepers = new Set([1, 6, 10]);
  return (
    <div className="panel grain p-3 sm:p-4">
      <div className="mb-3 flex items-center justify-between">
        <span className="eyebrow">contact sheet / roll 06</span>
        <span className="eyebrow">selfie · 3 keepers found</span>
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {TONES.map((tone, i) => (
          <figure key={i} className="frame zoom">
            <span className="tone absolute inset-0" style={{ backgroundImage: tone }} />
            <span className="data absolute bottom-1 left-1.5 z-[2] text-[10px] text-white/70 mix-blend-difference">
              {21 + i}
            </span>
            {keepers.has(i) && <KeeperMark label={`.9${8 - (i % 3)}`} />}
          </figure>
        ))}
      </div>
    </div>
  );
}

export default function Landing() {
  return (
    <div className="space-y-28 pb-10 sm:space-y-36">
      {/* ---- HERO ------------------------------------------------------- */}
      <section className="grid items-center gap-12 pt-4 lg:grid-cols-[1.05fr_0.95fr] lg:gap-16">
        <Reveal className="space-y-7">
          <span className="eyebrow">Face-match photo delivery · Est. 2026</span>
          <h1 className="display-hero">
            Upload the take once.
            <br />
            Every guest finds
            <br />
            <span className="italic text-mark">the frames they&apos;re in.</span>
          </h1>
          <p className="max-w-md text-lg leading-relaxed text-ink/75">
            The selfie is the search. Guests get their photos in seconds — no
            scrolling ten thousand exposures, no app to install, nothing to sign up for.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <a href="/register" className="btn btn-mark lift">
              Create a gallery
            </a>
            <a href="#how" className="btn btn-line lift">
              See how it works
            </a>
          </div>
          <p className="eyebrow pt-1">A guest? Open the link your photographer sent you.</p>
        </Reveal>

        <Reveal delay={120}>
          <HeroSheet />
        </Reveal>
      </section>

      {/* ---- SIGNATURE: the selfie is the search ----------------------- */}
      <section className="rule pt-16">
        <Reveal className="grid gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-16">
          <div className="space-y-5">
            <span className="eyebrow">The signature</span>
            <h2 className="display-2">
              The selfie <span className="italic">is</span> the search.
            </h2>
            <p className="max-w-md leading-relaxed text-muted">
              On upload, every face in the album is indexed. A guest snaps one
              selfie and the contact sheet marks their keepers — matched by face,
              not by scrolling. It works on video, too.
            </p>
          </div>

          {/* selfie → matches, editorially staged */}
          <div className="grid grid-cols-[auto_1fr] items-center gap-5 sm:gap-8">
            <figure className="frame zoom h-24 w-24 shrink-0 rounded-sm sm:h-28 sm:w-28">
              <span
                className="tone absolute inset-0"
                style={{ backgroundImage: "radial-gradient(120% 120% at 40% 30%,#d8c8ad,#8a7a5c)" }}
              />
              <span className="data absolute bottom-1 left-1.5 z-[2] text-[9px] uppercase tracking-wider text-white/80 mix-blend-difference">
                selfie
              </span>
            </figure>
            <div className="panel grain p-3">
              <div className="grid grid-cols-4 gap-1.5">
                {TONES.slice(0, 8).map((tone, i) => (
                  <figure key={i} className="frame zoom">
                    <span className="tone absolute inset-0" style={{ backgroundImage: tone }} />
                    {(i === 2 || i === 5) && <KeeperMark label={`.9${7 - i % 2}`} />}
                  </figure>
                ))}
              </div>
            </div>
          </div>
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
                <a
                  href="/register"
                  className="btn lift bg-paper text-ink hover:bg-mark hover:text-paper"
                >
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
