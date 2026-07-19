import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { query } from "@/lib/db";
import { isVideoFile } from "@/lib/media";
import GuestUpload from "@/components/GuestUpload";

export const runtime = "nodejs";

type EventRow = {
  id: string;
  name: string;
  allow_downloads: boolean;
  allow_guest_uploads: boolean;
  privacy_type: string;
};
type PhotoRow = {
  id: string;
  original_filename: string;
  web_key: string | null;
  storage_key: string;
};
type FolderRow = { id: string; name: string; photo_count: number };

async function loadGallery(slug: string, folderParam?: string) {
  const [event] = await query<EventRow>(
    `SELECT id, name, allow_downloads, allow_guest_uploads, privacy_type
       FROM events WHERE share_slug = $1`,
    [slug],
  );
  if (!event) return null;

  // Selfie-only privacy: guests never get a browsable list — no folder tabs,
  // no preview grid, no cover photo in link previews. Each guest sees only
  // their own matches, via /api/match on the find page.
  const isPrivate = event.privacy_type === "selfie_only";

  const folders = isPrivate
    ? []
    : await query<FolderRow>(
        `SELECT f.id, f.name, COUNT(p.id)::int AS photo_count
           FROM folders f
           LEFT JOIN photos p ON p.folder_id = f.id
          WHERE f.event_id = $1
          GROUP BY f.id
          ORDER BY f.position, f.created_at`,
        [event.id],
      );
  // Only honour a folder filter that actually belongs to this event.
  const activeFolder = folders.find((f) => f.id === folderParam)?.id ?? null;
  const folderClause = activeFolder ? `AND folder_id = $2` : ``;
  const params = activeFolder ? [event.id, activeFolder] : [event.id];

  const photos = isPrivate
    ? []
    : await query<PhotoRow>(
        `SELECT id, original_filename, web_key, storage_key
           FROM photos WHERE event_id = $1 ${folderClause}
          ORDER BY uploaded_at DESC LIMIT 12`,
        params,
      );
  const [{ count }] = await query<{ count: number }>(
    `SELECT COUNT(*)::int AS count FROM photos WHERE event_id = $1 ${folderClause}`,
    params,
  );
  return { event, photos, total: count, folders, activeFolder, isPrivate };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const data = await loadGallery(slug);
  if (!data) return { title: "Event gallery" };

  const title = `${data.event.name} — find your photos`;
  const description = data.isPrivate
    ? `Private gallery for ${data.event.name}. Take a selfie to see the photos you're in — no app, no sign-up.`
    : `${data.total} photos from ${data.event.name}. One selfie finds every frame you're in — no app, no sign-up.`;
  // First public (watermarked) web copy doubles as the WhatsApp/social preview.
  // (Empty for private events — no photo may leak into link previews.)
  const cover = data.photos.find((p) => p.web_key?.startsWith("web/"))?.web_key;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      ...(cover && { images: [{ url: `/api/file/${cover}` }] }),
    },
    twitter: { card: cover ? "summary_large_image" : "summary", title, description },
  };
}

export default async function GuestGallery({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ folder?: string }>;
}) {
  const { slug } = await params;
  const { folder } = await searchParams;
  const data = await loadGallery(slug, folder);
  if (!data) notFound();
  const { event, photos, total, folders, activeFolder, isPrivate } = data;

  return (
    <div className="space-y-14">
      <section className="space-y-6 text-center">
        <span className="eyebrow">You&apos;re on the guest list</span>
        <h1 className="font-display text-4xl tracking-tight sm:text-5xl">{event.name}</h1>
        <p className="mx-auto max-w-md text-lg leading-relaxed text-ink/75">
          {isPrivate ? (
            <>
              This gallery is private — each guest sees only the photos
              they&apos;re in. One selfie unlocks yours.
            </>
          ) : (
            <>
              {total} {total === 1 ? "frame" : "frames"} from this event. Skip the scroll —
              one selfie pulls every photo you&apos;re in.
            </>
          )}
        </p>
        <div className="flex justify-center pt-1">
          <a href={`/events/${event.id}/find`} className="btn btn-mark">
            Find my photos →
          </a>
        </div>
        <p className="eyebrow">
          No app · no sign-up{isPrivate && " · private gallery"} · downloads{" "}
          {event.allow_downloads ? "enabled" : "off"}
          {event.allow_guest_uploads && " · guests can add photos"}
        </p>
      </section>

      {event.allow_guest_uploads && <GuestUpload slug={slug} />}

      {folders.length > 0 && (
        <nav className="flex flex-wrap justify-center gap-2">
          <a
            href={`/g/${slug}`}
            className={`btn ${activeFolder ? "btn-line" : "btn-mark"}`}
          >
            All
          </a>
          {folders.map((f) => (
            <a
              key={f.id}
              href={`/g/${slug}?folder=${f.id}`}
              className={`btn ${activeFolder === f.id ? "btn-mark" : "btn-line"}`}
            >
              {f.name} · {f.photo_count}
            </a>
          ))}
        </nav>
      )}

      {photos.length > 0 && (
        <section className="rule space-y-4 pt-10">
          <div className="flex items-center justify-between">
            <span className="eyebrow">A peek at the sheet</span>
            <span className="eyebrow">{total} exp.</span>
          </div>
          <div
            className={`grid grid-cols-3 gap-1.5 sm:grid-cols-4 lg:grid-cols-6 ${
              event.allow_downloads ? "" : "no-save"
            }`}
          >
            {photos.map((p, i) => (
              <figure key={p.id} className="frame">
                {isVideoFile(p.storage_key) ? (
                  // Streams from storage via /api/file's presigned redirect.
                  <video
                    src={`/api/file/${p.storage_key}`}
                    controls
                    playsInline
                    preload="metadata"
                    className="aspect-square w-full object-cover"
                  />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={`/api/file/${p.web_key ?? p.storage_key}`}
                    alt={p.original_filename}
                    loading="lazy"
                  />
                )}
                <span className="data absolute bottom-1 left-1.5 text-[10px] text-white/80 mix-blend-difference">
                  {String(i + 1).padStart(2, "0")}
                </span>
              </figure>
            ))}
          </div>
          {total > photos.length && (
            <p className="text-center text-sm text-muted">
              + {total - photos.length} more — find yours with a selfie above.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
