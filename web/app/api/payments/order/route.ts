import { NextRequest, NextResponse } from "next/server";
import { query } from "@/lib/db";
import { getCurrentUser } from "@/lib/auth";
import {
  createOrder,
  razorpayConfigured,
  RAZORPAY_KEY_ID,
  DOWNLOAD_PRICE_PAISE,
} from "@/lib/razorpay";

export const runtime = "nodejs";

/**
 * Start a "unlock downloads" purchase for an event. Owner-only.
 * Creates a Razorpay order, records a 'created' payments row, and returns what
 * the browser checkout needs. The paywall is fulfilled by /api/payments/verify.
 *
 * Body: { eventId }
 * Reply: { orderId, amount, currency, keyId }
 */
export async function POST(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.role !== "photographer") {
    return NextResponse.json({ error: "photographer login required" }, { status: 401 });
  }
  if (!razorpayConfigured()) {
    return NextResponse.json({ error: "payments are not set up yet" }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const eventId = body.eventId?.toString();
  if (!eventId) {
    return NextResponse.json({ error: "eventId is required" }, { status: 400 });
  }

  const [event] = await query<{ id: string; allow_downloads: boolean }>(
    `SELECT id, allow_downloads FROM events WHERE id = $1 AND photographer_id = $2`,
    [eventId, user.id],
  );
  if (!event) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (event.allow_downloads) {
    // Already unlocked — nothing to pay for.
    return NextResponse.json({ alreadyUnlocked: true });
  }

  const amount = DOWNLOAD_PRICE_PAISE;
  const currency = "INR";

  let order;
  try {
    order = await createOrder(amount, currency, `downloads:${eventId}`);
  } catch (err) {
    console.error("razorpay order error:", err);
    return NextResponse.json({ error: "could not start payment" }, { status: 502 });
  }

  await query(
    `INSERT INTO payments (event_id, purpose, razorpay_order_id, amount, currency, status)
     VALUES ($1, 'downloads', $2, $3, $4, 'created')`,
    [eventId, order.id, amount, currency],
  );

  return NextResponse.json({
    orderId: order.id,
    amount,
    currency,
    keyId: RAZORPAY_KEY_ID,
  });
}
