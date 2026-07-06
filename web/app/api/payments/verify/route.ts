import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import { verifyPaymentSignature } from "@/lib/razorpay";

export const runtime = "nodejs";

/**
 * Finish a "unlock downloads" purchase. Owner-only. Called by the browser after
 * a successful Razorpay checkout. We:
 *   1. verify the HMAC signature (proves Razorpay processed the payment),
 *   2. match the order to a payments row whose event the caller owns,
 *   3. mark it paid and flip events.allow_downloads = true.
 *
 * Steps 1+2 together stop a client from forging an unlock: a bad signature or an
 * order that isn't the photographer's own event is rejected.
 *
 * Body: { razorpay_order_id, razorpay_payment_id, razorpay_signature }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const orderId = body.razorpay_order_id?.toString();
  const paymentId = body.razorpay_payment_id?.toString();
  const signature = body.razorpay_signature?.toString();
  if (!orderId || !paymentId || !signature) {
    return NextResponse.json({ error: "missing payment fields" }, { status: 400 });
  }

  if (!verifyPaymentSignature(orderId, paymentId, signature)) {
    // Record the failed attempt for the audit trail, then reject.
    await query(
      `UPDATE payments SET status = 'failed', razorpay_payment_id = $2, updated_at = now()
        WHERE razorpay_order_id = $1`,
      [orderId, paymentId],
    );
    return NextResponse.json({ error: "invalid payment signature" }, { status: 400 });
  }

  // The order must belong to a payment on an event this photographer owns.
  const [row] = await query<{ event_id: string }>(
    `SELECT p.event_id
       FROM payments p JOIN events e ON e.id = p.event_id
      WHERE p.razorpay_order_id = $1 AND e.photographer_id = $2`,
    [orderId, user.id],
  );
  if (!row) return NextResponse.json({ error: "order not found" }, { status: 404 });

  await query(
    `UPDATE payments SET status = 'paid', razorpay_payment_id = $2, updated_at = now()
      WHERE razorpay_order_id = $1`,
    [orderId, paymentId],
  );
  await query(`UPDATE events SET allow_downloads = true WHERE id = $1`, [row.event_id]);

  return NextResponse.json({ ok: true, eventId: row.event_id });
}
