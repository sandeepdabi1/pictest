import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";

export const runtime = "nodejs";

const LEVELS = ["upload", "manage", "full"] as const;

/**
 * Studio staff.
 *
 * A delegate is granted across ALL of the owner's events at once, which is the
 * whole difference between "team login" and "add this person to forty galleries
 * by hand". lib/membership.ts consults this when a caller has no membership row
 * of their own.
 *
 * Deliberately never grants `own`: an employee can run every gallery in the
 * studio and still cannot give one away or delete it.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const delegates = await query(
    `SELECT d.id, d.delegate_id, d.access, d.created_at, u.name, u.email
       FROM user_delegates d
       JOIN users u ON u.id = d.delegate_id
      WHERE d.owner_id = $1
      ORDER BY d.created_at`,
    [user.id],
  );
  // Who has granted ME access — so a staff member can see whose galleries they
  // can reach, which is otherwise invisible and confusing.
  const workingFor = await query(
    `SELECT d.access, u.name, u.email
       FROM user_delegates d
       JOIN users u ON u.id = d.owner_id
      WHERE d.delegate_id = $1`,
    [user.id],
  );
  return NextResponse.json({ delegates, workingFor });
}

/** Add or re-level a delegate. Body: { email, access } */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const email = String(body.email ?? "").trim().toLowerCase();
  const access = LEVELS.includes(body.access) ? body.access : "upload";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    return NextResponse.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  const [target] = await query<{ id: string; name: string }>(
    `SELECT id, name FROM users WHERE lower(email) = $1`, [email]);
  if (!target) {
    // No silent invite: granting access to an address nobody has claimed would
    // mean whoever signs up with it later inherits the studio's galleries.
    return NextResponse.json(
      { error: "Nobody with that email has an account yet. Ask them to sign up first." },
      { status: 404 },
    );
  }
  if (target.id === user.id) {
    return NextResponse.json({ error: "That's you." }, { status: 400 });
  }

  const [row] = await query(
    `INSERT INTO user_delegates (owner_id, delegate_id, access)
     VALUES ($1, $2, $3)
     ON CONFLICT (owner_id, delegate_id) DO UPDATE SET access = EXCLUDED.access
     RETURNING id, delegate_id, access, created_at`,
    [user.id, target.id, access],
  );
  return NextResponse.json({ ...row, name: target.name, email }, { status: 201 });
}

/** Revoke. Body: { delegateId } */
export async function DELETE(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "login required" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const delegateId = String(body.delegateId ?? "");
  if (!delegateId) {
    return NextResponse.json({ error: "delegateId is required" }, { status: 400 });
  }
  await query(
    `DELETE FROM user_delegates WHERE owner_id = $1 AND delegate_id = $2`,
    [user.id, delegateId],
  );
  return NextResponse.json({ ok: true });
}
