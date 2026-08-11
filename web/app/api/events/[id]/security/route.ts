import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser, hashPassword } from "@/lib/auth";
import { isValidPin } from "@/lib/guestpass";
import { SHARE_SLUG_SQL } from "@/lib/share";
import { issueJoinCode } from "@/lib/membership";

export const runtime = "nodejs";

/**
 * The event's access gates. Owner-only, and write-only by design: nothing here
 * ever reflects a credential back, only whether one is set.
 *
 *   gallery_password — locks the whole guest gallery.
 *   download_pin     — a separate 4-digit gate on downloads, so a client can
 *                      browse without holding the credential that takes files.
 *   anonymous_link   — a second share slug that skips the password gate, for
 *                      broadcasting to a group chat. Revoked independently of
 *                      the main link by setting it back to NULL.
 *
 * Body (all optional, all independent):
 *   { gallery_password: string | null,
 *     download_pin:     "1234" | null,
 *     anonymous_link:   boolean }
 *
 * `null` clears a gate; omitting a key leaves it untouched.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const [owned] = await query<{ id: string }>(
    `SELECT id FROM events WHERE id = $1 AND photographer_id = $2`,
    [id, user.id],
  );
  if (!owned) return NextResponse.json({ error: "not found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));

  /* ---- gallery password ------------------------------------------------- */
  if ("gallery_password" in body) {
    const value = body.gallery_password;
    if (value === null || value === "") {
      await query(`UPDATE events SET gallery_password_hash = NULL WHERE id = $1`, [id]);
    } else if (typeof value === "string" && value.length >= 4 && value.length <= 128) {
      await query(`UPDATE events SET gallery_password_hash = $2 WHERE id = $1`, [
        id,
        await hashPassword(value),
      ]);
    } else {
      return NextResponse.json(
        { error: "gallery password must be 4–128 characters, or null to remove it" },
        { status: 400 },
      );
    }
  }

  /* ---- download PIN ----------------------------------------------------- */
  if ("download_pin" in body) {
    const value = body.download_pin;
    if (value === null || value === "") {
      await query(`UPDATE events SET download_pin_hash = NULL WHERE id = $1`, [id]);
    } else if (isValidPin(value)) {
      // Hashed with the same scrypt as passwords. A 4-digit space is small, so
      // the hash isn't real protection against an offline attacker — it's here
      // so a database read alone doesn't hand over every event's PIN. Online
      // guessing is what the rate limiter on the verify route covers.
      await query(`UPDATE events SET download_pin_hash = $2 WHERE id = $1`, [
        id,
        await hashPassword(value),
      ]);
    } else {
      return NextResponse.json(
        { error: "download PIN must be exactly 4 digits, or null to remove it" },
        { status: 400 },
      );
    }
  }

  /* ---- anonymous link --------------------------------------------------- */
  if (typeof body.anonymous_link === "boolean") {
    if (body.anonymous_link) {
      // Only mint once — re-enabling shouldn't silently invalidate a link the
      // photographer has already sent out.
      await query(
        `UPDATE events
            SET anonymous_slug = COALESCE(anonymous_slug, ${SHARE_SLUG_SQL})
          WHERE id = $1`,
        [id],
      );
    } else {
      await query(`UPDATE events SET anonymous_slug = NULL WHERE id = $1`, [id]);
    }
  }

  /* ---- spoken join code -------------------------------------------------- */

  // Six characters a guest can hear across a noisy room. Short enough to say is
  // short enough to guess, so it is issued with an optional expiry and the join
  // route rate-limits hard; the long share_slug remains the real credential.
  if (body.join_code === true || typeof body.join_code_hours === "number") {
    const hours =
      typeof body.join_code_hours === "number" && body.join_code_hours > 0
        ? Math.min(24 * 90, Math.trunc(body.join_code_hours))
        : null;
    await issueJoinCode(id, hours);
  } else if (body.join_code === false) {
    await query(
      `UPDATE events SET join_code = NULL, join_code_expires_at = NULL WHERE id = $1`,
      [id],
    );
  }

  /* ---- revoke every outstanding image link ------------------------------- */

  // Rotating share_slug revokes the gallery PAGE and does nothing to image URLs
  // already handed out — those are served straight from the CDN. Bumping the
  // media version invalidates every signature minted so far, which is what
  // "revoke access" has to mean if it is to mean anything.
  if (body.revoke_media_links === true) {
    await query(
      `UPDATE events SET media_key_version = media_key_version + 1 WHERE id = $1`,
      [id],
    );
  }

  /* ---- rotate the anonymous link (revoke + reissue in one step) ---------- */
  if (body.rotate_anonymous_link === true) {
    await query(
      `UPDATE events SET anonymous_slug = ${SHARE_SLUG_SQL} WHERE id = $1`,
      [id],
    );
  }

  const [event] = await query(
    `SELECT id, anonymous_slug, media_key_version, join_code, join_code_expires_at,
            gallery_password_hash IS NOT NULL AS has_gallery_password,
            download_pin_hash     IS NOT NULL AS has_download_pin
       FROM events WHERE id = $1`,
    [id],
  );
  return NextResponse.json(event);
}
