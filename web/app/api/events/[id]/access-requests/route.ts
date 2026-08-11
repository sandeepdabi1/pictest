import { NextRequest, NextResponse } from "next/server";
import { query, withTransaction } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { requireAccess, AccessError } from "@/lib/membership";

export const runtime = "nodejs";

function fail(err: unknown) {
  if (err instanceof AccessError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error("access-requests:", err);
  return NextResponse.json({ error: "something went wrong" }, { status: 500 });
}

/** Who is waiting to be let in. ?status=pending|approved|rejected|all */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireAccess(id, user?.id ?? null, "administer");

    const status = req.nextUrl.searchParams.get("status") ?? "pending";
    const filtered = ["pending", "approved", "rejected"].includes(status);
    const rows = await query(
      `SELECT r.id, r.user_id, r.requester_label, r.message, r.status,
              r.created_at, r.resolved_at, u.name, u.email
         FROM event_access_requests r
         LEFT JOIN users u ON u.id = r.user_id
        WHERE r.event_id = $1 ${filtered ? "AND r.status = $2" : ""}
        ORDER BY r.created_at DESC
        LIMIT 200`,
      filtered ? [id, status] : [id],
    );
    const [{ count: pending }] = await query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM event_access_requests
        WHERE event_id = $1 AND status = 'pending'`,
      [id],
    );
    return NextResponse.json({ requests: rows, pending });
  } catch (err) {
    return fail(err);
  }
}

/**
 * Approve or reject. Body: { ids: string[], decision: "approve" | "reject" }
 *
 * Approving creates the membership in the same transaction that resolves the
 * request — otherwise a crash between the two leaves somebody marked "approved"
 * who still cannot get in, and nothing in the UI to retry it with.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const user = await getCurrentUser();
  try {
    await requireAccess(id, user?.id ?? null, "administer");

    const body = await req.json().catch(() => ({}));
    const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 500) : [];
    const decision =
      body.decision === "approve" ? "approve" : body.decision === "reject" ? "reject" : null;
    if (ids.length === 0 || !decision) {
      return NextResponse.json({ error: "ids and decision are required" }, { status: 400 });
    }

    const result = await withTransaction(async (tx) => {
      const resolved = await tx<{ id: string; user_id: string | null; requester_label: string | null }>(
        `UPDATE event_access_requests
            SET status = $3, resolved_at = now(), resolved_by = $4
          WHERE event_id = $1 AND id = ANY($2::uuid[]) AND status = 'pending'
          RETURNING id, user_id, requester_label`,
        [id, ids, decision === "approve" ? "approved" : "rejected", user!.id],
      );
      if (decision === "reject") return { resolved: resolved.length, admitted: 0 };

      // Only requests from someone with an account can become a membership;
      // an anonymous asker has nothing to attach a role to. Their request is
      // still marked approved so it leaves the queue.
      const withAccounts = resolved.filter((r) => r.user_id);
      for (const r of withAccounts) {
        await tx(
          `INSERT INTO event_members (event_id, user_id, role, display_name, last_seen_at)
           VALUES ($1, $2, 'guest', $3, now())
           ON CONFLICT (event_id, user_id) DO UPDATE
             SET blocked_at = NULL, blocked_by = NULL`,
          [id, r.user_id, r.requester_label],
        );
      }
      return { resolved: resolved.length, admitted: withAccounts.length };
    });

    return NextResponse.json({ decision, ...result });
  } catch (err) {
    return fail(err);
  }
}
