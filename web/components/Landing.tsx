"use client";

import { motion, MotionConfig, type Variants } from "framer-motion";
import {
  ScanFace,
  QrCode,
  Video,
  MessageCircle,
  Download,
  Users,
  ShieldCheck,
  Lock,
  ArrowRight,
  Sparkles,
} from "lucide-react";
import KeeperMark from "@/components/KeeperMark";

const EASE = [0.22, 1, 0.36, 1] as const;

const fadeUp: Variants = {
  hidden: { opacity: 0, y: 24 },
  show: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } },
};
const stagger: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.09, delayChildren: 0.05 } },
};

/* Warm photographic tones for the concept thumbnails — glow like real photos on
   the dark canvas, no stock imagery. */
const TONES = [
  "linear-gradient(150deg,#e8d9bd,#b9945f)",
  "linear-gradient(150deg,#d9c3a2,#9c7a50)",
  "linear-gradient(150deg,#cbb9a0,#7f6a54)",
  "linear-gradient(150deg,#e2cba6,#a8834f)",
  "linear-gradient(150deg,#c8c2b4,#847c6c)",
  "linear-gradient(150deg,#ddc4a0,#a37f52)",
  "linear-gradient(150deg,#c4b7a3,#6f6252)",
  "linear-gradient(150deg,#e6d2ac,#b28f5c)",
];

/* Concept "product-in-action": a Find-my-photos results panel, glowing on dark,
   floating gently. Shows the selfie query, matched frames struck with the amber
   keeper mark + confidence scores, and a readout — the product working. */
function HeroPanel() {
  const matches: Record<number, string> = { 1: ".98", 3: ".97", 6: ".95" };
  return (
    <motion.div
      initial={{ opacity: 0, y: 34, rotateX: 6 }}
      animate={{ opacity: 1, y: 0, rotateX: 0 }}
      transition={{ duration: 0.9, ease: EASE, delay: 0.25 }}
      className="relative"
      style={{ perspective: 1000 }}
    >
      <div className="glow -inset-6 opacity-50" />
      <motion.div
        animate={{ y: [0, -10, 0] }}
        transition={{ duration: 7, repeat: Infinity, ease: "easeInOut" }}
        className="panel relative overflow-hidden shadow-2xl shadow-black/40"
      >
        {/* title bar */}
        <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 rounded-full bg-mark" />
            <span className="data text-[11px] uppercase tracking-[0.18em] text-ink/90">
              Find my photos
            </span>
          </div>
          <span className="data text-[11px] text-muted">24 found</span>
        </div>

        <div className="space-y-3 p-4">
          <div className="flex items-center gap-3">
            <span className="frame h-10 w-10 shrink-0 ring-1 ring-mark/40">
              <span
                className="absolute inset-0"
                style={{ backgroundImage: "radial-gradient(120% 120% at 40% 30%,#e8d3ad,#8a6a3c)" }}
              />
            </span>
            <span className="eyebrow">selfie · matched by face, in seconds</span>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {TONES.map((tone, i) => (
              <figure key={i} className="frame">
                <span className="absolute inset-0" style={{ backgroundImage: tone }} />
                {matches[i] && <KeeperMark label={matches[i]} />}
              </figure>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-line px-4 py-3">
          <span className="eyebrow">Top match .98</span>
          <span className="eyebrow">446 indexed</span>
          <span className="eyebrow">No sign-up</span>
        </div>
      </motion.div>
    </motion.div>
  );
}

const STEPS = [
  ["01", "Upload the take", "Drag in the whole album — folders and all. Every face is indexed the moment it lands."],
  ["02", "Share one QR", "Each event gets a QR and a link. Print it, project it, drop it in the group chat."],
  ["03", "Guests find themselves", "A selfie pulls every frame they appear in — photos and video. They keep and download."],
] as const;

const FEATURES = [
  [ScanFace, "Selfie search", "One face finds every frame — indexed on upload."],
  [Video, "Now on video", "Guests are matched inside clips, not just stills."],
  [QrCode, "One QR to share", "A code and link per event. No accounts for guests."],
  [MessageCircle, "WhatsApp delivery", "Guests share their found photos in a tap."],
  [Download, "Bulk download", "Grab every matched frame as a single ZIP."],
  [Users, "Guest uploads", "Collect the crowd's photos back into the album."],
  [ShieldCheck, "Watermark & gate", "Protect originals; open downloads when ready."],
  [Lock, "Selfie-gated privacy", "Private galleries open only to faces that belong."],
] as const;

export default function Landing() {
  return (
    // reducedMotion="user" honours prefers-reduced-motion across every motion
    // component below — transforms are dropped, opacity fades are kept.
    <MotionConfig reducedMotion="user">
    <div className="space-y-28 pb-16 sm:space-y-40">
      {/* ---- HERO ------------------------------------------------------- */}
      <section className="relative overflow-hidden pt-4">
        <div className="glow -left-40 -top-40 h-[34rem] w-[34rem] opacity-60" />
        <div className="glow -right-24 top-52 h-96 w-96 opacity-35" />

        <div className="relative grid items-center gap-14 py-6 lg:grid-cols-[1.05fr_0.95fr] lg:py-10">
          <motion.div variants={stagger} initial="hidden" animate="show">
            <motion.div
              variants={fadeUp}
              className="mb-7 inline-flex items-center gap-2 rounded-full border border-line bg-paper-2 px-3.5 py-1.5"
            >
              <Sparkles className="h-3.5 w-3.5 text-mark" />
              <span className="data text-xs text-ink/80">Face-match photo delivery</span>
            </motion.div>

            <motion.h1
              variants={fadeUp}
              className="font-display text-[clamp(2.6rem,6.4vw,5.1rem)] font-semibold leading-[0.98] tracking-tight"
            >
              Every guest finds
              <br />
              every frame <span className="text-mark">they&apos;re in.</span>
            </motion.h1>

            <motion.p variants={fadeUp} className="mt-7 max-w-md text-lg leading-relaxed text-muted">
              The selfie is the search. Upload the take once — each guest snaps a
              selfie and gets every photo, and every video, they appear in. No
              scrolling ten thousand exposures. No app to install.
            </motion.p>

            <motion.div variants={fadeUp} className="mt-9 flex flex-wrap items-center gap-3">
              <a href="/register" className="btn btn-mark btn-lg group">
                Create a gallery
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </a>
              <a href="#how" className="btn btn-line btn-lg">
                See how it works
              </a>
            </motion.div>

            <motion.div
              variants={fadeUp}
              className="mt-12 flex flex-wrap gap-x-8 gap-y-2 border-t border-line pt-6"
            >
              {["Selfie search", "One QR to share", "Photos + video", "No guest sign-up"].map((t) => (
                <span key={t} className="eyebrow">
                  {t}
                </span>
              ))}
            </motion.div>
          </motion.div>

          <HeroPanel />
        </div>
      </section>

      {/* ---- SIGNATURE STATEMENT --------------------------------------- */}
      <section>
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.45, ease: EASE }}
          className="mx-auto max-w-3xl text-center"
        >
          <span className="eyebrow text-mark">The idea</span>
          <p className="mt-5 font-display text-[clamp(1.9rem,4.4vw,3.2rem)] font-semibold leading-[1.05] tracking-tight">
            Ten thousand frames. One face.{" "}
            <span className="text-mark">Seconds to find it.</span>
          </p>
          <p className="mx-auto mt-6 max-w-xl leading-relaxed text-muted">
            On upload, every face in the album is indexed. A guest&apos;s selfie
            becomes the query — the sheet marks their keepers by face, not by
            endless scrolling. Private galleries stay closed until a face that
            belongs opens them.
          </p>
        </motion.div>
      </section>

      {/* ---- HOW IT WORKS ---------------------------------------------- */}
      <section id="how" className="scroll-mt-24">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.45, ease: EASE }}
          className="mb-12 flex flex-wrap items-end justify-between gap-4"
        >
          <h2 className="font-display text-[clamp(1.8rem,4vw,3rem)] font-semibold tracking-tight">
            From camera to keepers.
          </h2>
          <span className="eyebrow">03 steps</span>
        </motion.div>
        <div className="grid gap-4 sm:grid-cols-3">
          {STEPS.map(([no, title, body], i) => (
            <motion.div
              key={no}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-60px" }}
              transition={{ duration: 0.45, ease: EASE, delay: i * 0.1 }}
              whileHover={{ y: -4 }}
              className="panel flex h-full flex-col gap-3 p-7"
            >
              <span className="data text-sm text-mark">{no}</span>
              <h3 className="font-display text-xl font-semibold">{title}</h3>
              <p className="text-sm leading-relaxed text-muted">{body}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* ---- FEATURE GRID ---------------------------------------------- */}
      <section>
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.45, ease: EASE }}
          className="mb-12"
        >
          <span className="eyebrow text-mark">Everything the delivery needs</span>
          <h2 className="mt-3 max-w-lg font-display text-[clamp(1.8rem,4vw,3rem)] font-semibold tracking-tight">
            Built for the whole handoff.
          </h2>
        </motion.div>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map(([Icon, title, body], i) => (
            <motion.div
              key={title as string}
              initial={{ opacity: 0, y: 16 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-50px" }}
              transition={{ duration: 0.45, ease: EASE, delay: (i % 4) * 0.08 }}
              whileHover={{ y: -4 }}
              className="panel group flex h-full flex-col gap-3 p-6"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-line bg-mark/10 text-mark transition-colors group-hover:bg-mark group-hover:text-[#0c0c0f]">
                <Icon className="h-5 w-5" />
              </span>
              <h3 className="font-display text-lg font-semibold leading-tight">{title as string}</h3>
              <p className="text-sm leading-relaxed text-muted">{body as string}</p>
            </motion.div>
          ))}
        </div>
      </section>

      {/* ---- CTA BAND -------------------------------------------------- */}
      <section>
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: "-80px" }}
          transition={{ duration: 0.45, ease: EASE }}
          className="glow-wrap relative overflow-hidden rounded-3xl border border-line bg-paper-2 px-8 py-20 text-center sm:px-16 sm:py-28"
        >
          <div className="glow left-1/2 top-0 h-80 w-[36rem] -translate-x-1/2 opacity-40" />
          <div className="relative mx-auto max-w-2xl space-y-7">
            <span className="eyebrow text-mark">Your next event</span>
            <h2 className="font-display text-[clamp(2rem,5vw,3.6rem)] font-semibold leading-[1.02] tracking-tight">
              Deliver it like the <span className="text-mark">work deserves.</span>
            </h2>
            <p className="mx-auto max-w-md leading-relaxed text-muted">
              Upload once. Let every guest find themselves. Spend the evening
              shooting, not sorting.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <a href="/register" className="btn btn-mark btn-lg group">
                Create a gallery
                <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
              </a>
              <a href="/login" className="btn btn-line btn-lg">
                Log in
              </a>
            </div>
          </div>
        </motion.div>
      </section>

      {/* ---- FOOTER ---------------------------------------------------- */}
      <footer className="flex flex-col gap-6 border-t border-line pt-10 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-2">
          <p className="font-display text-2xl font-semibold tracking-tight">WeSharePhotos</p>
          <p className="eyebrow">Face-match photo delivery · Est. 2026</p>
        </div>
        <div className="flex flex-wrap gap-x-8 gap-y-2">
          <a href="/register" className="text-sm text-muted transition hover:text-ink">Create a gallery</a>
          <a href="/login" className="text-sm text-muted transition hover:text-ink">Log in</a>
          <a href="#how" className="text-sm text-muted transition hover:text-ink">How it works</a>
        </div>
      </footer>
    </div>
    </MotionConfig>
  );
}
