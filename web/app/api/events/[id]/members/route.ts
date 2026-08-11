import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { can, requireAccess, listMembers, AccessError } from "@/lib/membership";

export const runtime = "nodejs";

function fail(err: unknown) {
  if (err instanceof AccessError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("members route:", err);
  return NextResponse.json({ error: "something went wrong" }, { status: 500 });
}

/** Everyone in this event, with their role and per-member overrides. */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireAccess(id, user?.id ?? null, "administer");
    const members = await listMembers(id);
    const [{ count: pending }] = await query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM event_access_requests
        WHERE event_id = $1 AND status = 'pending'`,
      [id],
    );
    return NextResponse.json({
      members: members.map((m) => ({
        ...m,
        blocked: m.blocked_at !== null,
        // The stored display name wins: a guest who typed "Mum" at the gallery
        // is more useful to the photographer than the account name.
        name: m.display_name ?? m.name ?? "Guest",
      })),
      pendingRequests: pending,
    });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Change one member. Body: { userId, action, ... }
 *
 * Actions: promote | demote | block | unblock | remove | mute | unmute |
 *          set_upload | set_all_photos
 *
 * The owner is deliberately immune to every destructive action here. Without
 * that, an admin could block or remove the photographer from their own gallery,
 * and there would be nobody left who could undo it.
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const me = await getCurrentUser();
  try {
    const caps = await requireAccess(id, me?.id ?? null, "administer");

    const body = await req.json().catch(() => ({}));
    const userId = body.userId ? String(body.userId) : "";
    const action = String(body.action ?? "");
    if (!userId || !action) {
      return NextResponse.json({ error: "userId and action are required" }, { status: 400 });
    }

    const target = await can(id, userId);
    if (!target.role) {
      return NextResponse.json({ error: "not a member" }, { status: 404 });
    }
    if (target.role === "owner") {
      return NextResponse.json(
        { error: "The owner can't be changed. Transfer the event instead." },
        { status: 403 },
      );
    }
    // An admin may manage guests, not other admins — otherwise two admins can
    // remove each other and whoever clicks first wins.
    if (target.role === "admin" && !caps.own) {
      return NextResponse.json(
        { error: "Only the owner can change another admin." },
        { status: 403 },
      );
    }

    const set = (sql: string, extra: unknown[] = []) =>
      query(`UPDATE event_members SET ${sql} WHERE event_id = $1 AND user_id = $2`,
            [id, userId, ...extra]);

    switch (action) {
      case "promote":
        // Promotion implies upload rights; an admin who cannot add photos is
        // not what anybody means by "make them an admin".
        await set(`role = 'admin', can_upload = true, all_photos = true`);
        break;
      case "demote":
        await set(`role = 'guest'`);
        break;
      case "block":
        await set(`blocked_at = now(), blocked_by = $3`, [me!.id]);
        break;
      case "unblock":
        await set(`blocked_at = NULL, blocked_by = NULL`);
        break;
      case "remove":
        // Hard delete rather than a block: "remove" means they were never
        // meant to be here, and they may legitimately rejoin with the link.
        await query(`DELETE FROM event_members WHERE event_id = $1 AND user_id = $2`,
                    [id, userId]);
        break;
      case "mute":
        await set(`is_muted = true`);
        break;
      case "unmute":
        await set(`is_muted = false`);
        break;
      case "set_upload":
        await set(`can_upload = $3`, [body.value === true]);
        break;
      case "set_all_photos":
        await set(`all_photos = $3`, [body.value === true]);
        break;
      default:
        return NextResponse.json({ error: "unknown action" }, { status: 400 });
    }

    return NextResponse.json({ ok: true, action, userId });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Leave an event yourself. No permission needed beyond being in it — but the
 * owner cannot leave, because an event with no owner has nobody who can pay for
 * it, answer requests, or delete it.
 */
export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "login required" }, { status: 401 });

  const caps = await can(id, me.id);
  if (!caps.role) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (caps.own) {
    return NextResponse.json(
      { error: "You own this event. Transfer it before leaving." },
      { status: 400 },
    );
  }

  await query(`DELETE FROM event_members WHERE event_id = $1 AND user_id = $2`, [id, me.id]);
  return NextResponse.json({ ok: true, left: true });
}
