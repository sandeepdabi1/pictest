import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { fileUrl } from "@/lib/media";
import { listPhotos, countPhotos } from "@/lib/gallery-query";
import { query } from "@/lib/db";
import { resolveGuestEvent, isLocked, uploadedSinceFor, toGuestPhoto } from "@/lib/guestevent";
import GuestUpload from "@/components/GuestUpload";
import GuestGalleryView from "@/components/GuestGalleryView";
import GalleryLock from "@/components/GalleryLock";

export const runtime = "nodejs";

/** First page rendered into the HTML; the rest arrive on scroll. */
const FIRST_PAGE = 60;

type FolderRow = { id: string; name: string; photo_count: number };

async function loadGallery(slug: string, folderParam?: string) {
  const event = await resolveGuestEvent(slug);
  if (!event) return null;

  // Selfie-only privacy: guests never get a browsable list — no folder tabs,
  // no preview grid, no cover photo in link previews. Each guest sees only
  // their own matches, via /api/match on the find page.
  const isPrivate = event.privacy_type === "selfie_only";
  const locked = await isLocked(event);

  // Nothing below this line runs for a locked or private gallery — the photos
  // must not be read at all, let alone reach the HTML.
  if (locked || isPrivate) {
    return { event, locked, isPrivate, photos: [], total: 0, folders: [], activeFolder: null, nextCursor: null };
  }

  const uploadedSince = await uploadedSinceFor(event);

  const folders = await query<FolderRow>(
    `SELECT f.id, f.name, COUNT(p.id)::int AS photo_count
       FROM folders f
       LEFT JOIN photos p ON p.folder_id = f.id AND p.deleted_at IS NULL
      WHERE f.event_id = $1
      GROUP BY f.id
      ORDER BY f.position, f.created_at`,
    [event.id],
  );
  // Only honour a folder filter that actually belongs to this event.
  const activeFolder = folders.find((f) => f.id === folderParam)?.id ?? null;

  const page = await listPhotos({
    eventId: event.id,
    strategy: event.sort_strategy,
    limit: FIRST_PAGE,
    folderId: activeFolder,
    readyOnly: true,
    uploadedSince,
  });
  const total = await countPhotos({
    eventId: event.id,
    folderId: activeFolder,
    readyOnly: true,
    uploadedSince,
  });

  return {
    event,
    locked,
    isPrivate,
    // Same reduction the paginated route applies — internal state must not ride
    // into the HTML just because this page happens to query the rows directly.
    photos: page.photos.map(toGuestPhoto),
    nextCursor: page.nextCursor,
    total,
    folders,
    activeFolder,
  };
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
  const description = data.locked
    ? `${data.event.name} is a password-protected gallery.`
    : data.isPrivate
      ? `Private gallery for ${data.event.name}. Take a selfie to see the photos you're in — no app, no sign-up.`
      : `${data.total} photos from ${data.event.name}. One selfie finds every frame you're in — no app, no sign-up.`;
  // First public (watermarked) web copy doubles as the WhatsApp/social preview.
  // Empty for private *and* locked events — a link preview must never become a
  // way around the gate.
  const cover = data.photos.find((p) => p.web_key?.startsWith("web/"))?.web_key;
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "website",
      ...(cover && { images: [{ url: fileUrl(cover) }] }),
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
  const { event, photos, total, folders, activeFolder, isPrivate, locked, nextCursor } = data;

  if (locked) return <GalleryLock slug={slug} eventName={event.name} />;

  return (
    <div className="space-y-14">
      <section className="space-y-6 pt-4 text-center">
        <span className="eyebrow">You&apos;re on the guest list</span>
        <h1 className="display-hero mx-auto max-w-3xl">{event.name}</h1>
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
        <div className="flex justify-center pt-2">
          <a href={`/events/${event.id}/find`} className="btn btn-mark btn-lg lift group">
            Find my photos
            <span aria-hidden className="transition-transform duration-300 group-hover:translate-x-1">
              →
            </span>
          </a>
        </div>
        <p className="eyebrow">
          No app · no sign-up{isPrivate && " · private gallery"} · downloads{" "}
          {event.allow_downloads ? "enabled" : "off"}
          {event.has_download_pin && event.allow_downloads && " (PIN)"}
          {event.allow_guest_uploads && " · guests can add photos"}
        </p>
      </section>

      {event.allow_guest_uploads && <GuestUpload slug={slug} />}

      {folders.length > 0 && (
        <nav className="flex flex-wrap justify-center gap-2">
          <a href={`/g/${slug}`} className={`btn ${activeFolder ? "btn-line" : "btn-mark"}`}>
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
            <span className="eyebrow">The contact sheet</span>
            <span className="eyebrow">{total} exp.</span>
          </div>
          <GuestGalleryView
            slug={slug}
            theme={event.theme}
            initialPhotos={photos}
            initialCursor={nextCursor}
            folder={activeFolder}
            allowDownloads={event.allow_downloads}
            needsDownloadPin={event.has_download_pin}
            pinJoinTime={!event.see_previous_photos}
            allowDeleteRequests={event.allow_delete_requests}
          />
        </section>
      )}

      {!isPrivate && photos.length === 0 && (
        <section className="rule pt-10 text-center">
          <p className="text-sm text-muted">
            {event.see_previous_photos
              ? "No photos here yet — check back once the photographer uploads."
              : "You'll see photos from this point on, as the photographer uploads them."}
          </p>
        </section>
      )}
    </div>
  );
}
