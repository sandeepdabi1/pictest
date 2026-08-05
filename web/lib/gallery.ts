/**
 * Gallery presentation vocabulary: the six sort strategies and the four theme
 * presets.
 *
 * Deliberately free of any Node/database import — the sort menu, the grid and
 * the settings panel are all client components, and one `pg` import reachable
 * from here would drag the driver into the browser bundle. The queries that
 * consume these live in lib/gallery-query.ts (server only), the same split
 * lib/media.ts and lib/storage.ts already use.
 */

/* ---- sort strategies ----------------------------------------------------- */

export const SORT_STRATEGIES = [
  "UPLOADED_AT_DESC",
  "UPLOADED_AT_ASC",
  "CAPTURED_AT_DESC",
  "CAPTURED_AT_ASC",
  "NAME_ASC",
  "NAME_DESC",
] as const;

export type SortStrategy = (typeof SORT_STRATEGIES)[number];

export const DEFAULT_SORT: SortStrategy = "UPLOADED_AT_DESC";

/** Human labels for the sort menu. */
export const SORT_LABELS: Record<SortStrategy, string> = {
  UPLOADED_AT_DESC: "Newest upload first",
  UPLOADED_AT_ASC: "Oldest upload first",
  CAPTURED_AT_DESC: "Shot last → first",
  CAPTURED_AT_ASC: "Shot first → last",
  NAME_ASC: "Filename A → Z",
  NAME_DESC: "Filename Z → A",
};

/** Narrow an untrusted string to a known strategy, or fall back to `fallback`. */
export function normalizeSort(
  value: unknown,
  fallback: SortStrategy = DEFAULT_SORT,
): SortStrategy {
  return SORT_STRATEGIES.includes(value as SortStrategy)
    ? (value as SortStrategy)
    : fallback;
}

/* ---- theme presets ------------------------------------------------------- */

/**
 * Four presets rather than a matrix of switches. Each is a coherent look a
 * photographer can pick in one click; between them they cover the axes that
 * actually change how a gallery reads — light vs dark ground, square crop vs
 * true proportions, and how much air sits between frames.
 */
export type GalleryTheme = {
  label: string;
  blurb: string;
  /** Ground the gallery renders on. "light" flips the tokens locally. */
  tone: "dark" | "light";
  /** Square-cropped uniform grid, or a masonry that keeps true proportions. */
  layout: "grid" | "masonry";
  /** Base column count at the widest breakpoint; smaller = bigger photos. */
  columns: 3 | 4 | 5;
  /** Gutter between frames. */
  gutter: "none" | "tight" | "airy";
  /** Hairline border + rounded corner on each frame. */
  framed: boolean;
};

export const GALLERY_THEMES = {
  contact: {
    label: "Contact sheet",
    blurb: "Dense square grid with hairline frames — the whole take at a glance.",
    tone: "dark",
    layout: "grid",
    columns: 5,
    gutter: "tight",
    framed: true,
  },
  editorial: {
    label: "Editorial",
    blurb: "Masonry that keeps true proportions, with room to breathe.",
    tone: "dark",
    layout: "masonry",
    columns: 3,
    gutter: "airy",
    framed: false,
  },
  cinema: {
    label: "Cinema",
    blurb: "Edge-to-edge, no gutters, no borders — the photos carry the page.",
    tone: "dark",
    layout: "masonry",
    columns: 3,
    gutter: "none",
    framed: false,
  },
  gallery: {
    label: "Gallery white",
    blurb: "Print-room white with generous margins. Reads like a portfolio.",
    tone: "light",
    layout: "masonry",
    columns: 4,
    gutter: "airy",
    framed: true,
  },
} as const satisfies Record<string, GalleryTheme>;

export type ThemeName = keyof typeof GALLERY_THEMES;

export const DEFAULT_THEME: ThemeName = "contact";

export function normalizeTheme(value: unknown): ThemeName {
  return typeof value === "string" && value in GALLERY_THEMES
    ? (value as ThemeName)
    : DEFAULT_THEME;
}
