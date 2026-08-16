import { NextRequest } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

// Node, not edge. Streaming works fine on the default runtime — SSE is not an
// edge-only capability — and staying here keeps the same pg pool as every
// other route rather than opening a second connection path.
export const runtime = "nodejs";

/**
 * 60s, matching every other route in this app.
 *
 * Not a performance choice: Vercel's Hobby plan caps a deployment at 12
 * serverless functions, and Next.js gives each distinct route config its own
 * function — so a one-off maxDuration here costs a whole function slot and
 * fails the deploy. Holding the stream shorter is harmless because EventSource
 * reconnects by itself; a long import simply spans several connections.
 */
export const maxDuration = 60;

/** How often to look for a change. */
const TICK_MS = 2000;

/** Hand over before the platform cuts us off mid-frame. */
const MAX_MS = 50_000;

/**
 * Live processing progress for one event, as Server-Sent Events.
 *
 * Replaces polling. The gallery previously re-fetched the whole event — photos,
 * folders, counts — every few seconds to notice that a photo had finished
 * processing, which is a lot of database work to usually learn nothing, and it
 * still felt laggy because the interval was tuned for cost rather than for the
 * eye.
 *
 * SSE rather than WebSockets (which is what kwickpic reaches for): this is
 * one-directional — the server has news, the client never does — and SSE is a
 * plain HTTP response, so it needs no new infrastructure, survives Vercel's
 * function model, and reconnects by itself when a function recycles.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) return new Response("login required", { status: 401 });

  const [event] = await query<{ id: string; photographer_id: string }>(
    `SELECT id, photographer_id FROM events WHERE id = $1`,
    [id],
  );
  if (!event) return new Response("not found", { status: 404 });
  if (event.photographer_id !== user.id) return new Response("forbidden", { status: 403 });

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
          );
        } catch {
          closed = true; // client went away between the check and the write
        }
      };

      const stop = () => {
        if (closed) return;
        closed = true;
        if (timer) clearInterval(timer);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };

      // The client aborts on unmount. Without this the interval would keep
      // querying for a reader that no longer exists, for the full duration.
      req.signal.addEventListener("abort", stop);

      const started = Date.now();
      // Only push when something actually changed — an idle gallery should
      // cost one query per tick and zero bytes on the wire.
      let last = "";

      const tick = async () => {
        if (closed) return;
        try {
          const [counts] = await query<{
            pending: string;
            processing: string;
            ready: string;
            failed: string;
            total: string;
            indexed: string;
          }>(
            `SELECT
               count(*) FILTER (WHERE status = 'pending')    AS pending,
               count(*) FILTER (WHERE status = 'processing') AS processing,
               count(*) FILTER (WHERE status = 'ready')      AS ready,
               count(*) FILTER (WHERE status = 'failed')     AS failed,
               count(*)                                      AS total,
               count(*) FILTER (WHERE face_count IS NOT NULL) AS indexed
             FROM photos WHERE event_id = $1 AND deleted_at IS NULL`,
            [id],
          );

          // Any Drive import running for this event rides the same stream —
          // one connection per gallery, whatever is feeding it.
          const imports = await query<{
            id: string;
            status: string;
            total_files: number;
            imported: number;
            failed: number;
            skipped: number;
          }>(
            `SELECT id, status, total_files, imported, failed, skipped
               FROM drive_imports
              WHERE event_id = $1 AND status IN ('pending','running')
              ORDER BY created_at DESC LIMIT 3`,
            [id],
          );

          const payload = {
            pending: Number(counts?.pending ?? 0),
            processing: Number(counts?.processing ?? 0),
            ready: Number(counts?.ready ?? 0),
            failed: Number(counts?.failed ?? 0),
            total: Number(counts?.total ?? 0),
            indexed: Number(counts?.indexed ?? 0),
            imports,
          };

          const fingerprint = JSON.stringify(payload);
          if (fingerprint !== last) {
            last = fingerprint;
            send("progress", payload);
          } else {
            // Proxies and load balancers drop a connection that has been quiet
            // too long. A comment frame is not delivered to onmessage, so this
            // keeps the pipe warm without the client seeing anything.
            if (!closed) {
              try {
                controller.enqueue(encoder.encode(": keepalive\n\n"));
              } catch {
                stop();
                return;
              }
            }
          }

          // Nothing left in flight — say so and hang up rather than holding a
          // function open for a gallery that has finished.
          if (payload.pending === 0 && payload.processing === 0 && imports.length === 0) {
            send("idle", payload);
            stop();
            return;
          }
          if (Date.now() - started > MAX_MS) {
            // The client's EventSource reconnects automatically; this is a
            // handover, not an error.
            send("reconnect", {});
            stop();
          }
        } catch (err) {
          send("error", { message: (err as Error).message });
          stop();
        }
      };

      await tick(); // first frame immediately, so the UI isn't blank for 2s
      if (!closed) timer = setInterval(tick, TICK_MS);
    },
    cancel() {
      closed = true;
      if (timer) clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // Tells nginx-style proxies not to buffer, which would otherwise hold
      // frames until the response ended and defeat the entire point.
      "X-Accel-Buffering": "no",
    },
  });
}
