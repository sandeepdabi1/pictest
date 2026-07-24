"use client";

import { useEffect } from "react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

/**
 * GSAP scroll choreography for the landing page, built to the vetted presets:
 *
 *  - Parallax is applied to decorative glow layers ONLY — never to text or
 *    interactive controls (hurts reading comfort / motion sickness).
 *  - yPercent deltas stay small (8-16) so foreground and background never
 *    desync distractingly.
 *  - Exactly one pinned section, desktop-only: pinning forces layout reflow
 *    and fights native scroll feel on mobile.
 *  - Everything is gated behind prefers-reduced-motion via gsap.matchMedia,
 *    which also handles teardown on unmount.
 */
export default function ScrollFX() {
  useEffect(() => {
    gsap.registerPlugin(ScrollTrigger);
    const mm = gsap.matchMedia();

    // --- Parallax: decorative glow layers only -------------------------
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const layers = gsap.utils.toArray<HTMLElement>("[data-parallax]");
      layers.forEach((layer, i) => {
        gsap.to(layer, {
          yPercent: (i + 1) * -9, // background slowest, next faster
          ease: "none",
          scrollTrigger: {
            trigger: layer.parentElement ?? layer,
            scrub: 0.5,
          },
        });
      });
    });

    // --- Scrub-driven reveal on the statement (no pin) -----------------
    // Pinning was tried and rejected: it forces layout reflow and left a large
    // pin-spacer gap that pushed the rest of the page out of view. A scrub tied
    // to scroll position gives the same cinematic feel with zero reflow risk.
    mm.add("(prefers-reduced-motion: no-preference)", () => {
      const section = document.querySelector<HTMLElement>("[data-pin-section]");
      if (!section) return;
      const items = section.querySelectorAll("[data-pin-item]");
      if (!items.length) return;

      gsap.fromTo(
        items,
        { opacity: 0, y: 28 },
        {
          opacity: 1,
          y: 0,
          stagger: 0.15,
          ease: "none",
          scrollTrigger: {
            trigger: section,
            start: "top 85%",
            end: "top 45%",
            scrub: 1, // tied to the scrollbar, never an instant jump
          },
        },
      );
    });

    // Pinning needs deterministic height — recalc once fonts/images settle.
    const refresh = () => ScrollTrigger.refresh();
    document.fonts?.ready?.then(refresh).catch(() => {});
    window.addEventListener("load", refresh);

    return () => {
      window.removeEventListener("load", refresh);
      mm.revert(); // kills every trigger/tween created above
    };
  }, []);

  return null;
}
