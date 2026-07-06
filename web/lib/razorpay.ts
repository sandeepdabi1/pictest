/**
 * Razorpay integration for the download paywall, done over the REST API with
 * built-in fetch + crypto so there's no extra dependency (and nothing to break in
 * the monorepo's node_modules). Two operations:
 *   - createOrder(): server-side, mints an order the browser checkout opens.
 *   - verifyPaymentSignature(): confirms the browser's success callback really
 *     came from Razorpay (HMAC of "orderId|paymentId" with the key secret).
 *
 * Config comes from env, mirroring the storage-driver pattern — nothing is read
 * until a payment is actually attempted, and `razorpayConfigured()` lets routes
 * degrade cleanly (503 "payments not set up") until the keys are added:
 *   RAZORPAY_KEY_ID        — the key id (also safe to expose to the browser)
 *   RAZORPAY_KEY_SECRET    — the secret (server-only; signs orders + signatures)
 *   RAZORPAY_DOWNLOAD_PRICE_PAISE — optional; unlock price, default ₹499 (49900)
 */
import crypto from "crypto";

const KEY_ID = process.env.RAZORPAY_KEY_ID ?? "";
const KEY_SECRET = process.env.RAZORPAY_KEY_SECRET ?? "";

/** The unlock-downloads price, in paise. */
export const DOWNLOAD_PRICE_PAISE = Number(
  process.env.RAZORPAY_DOWNLOAD_PRICE_PAISE ?? 49900,
);

/** Key id — safe to hand to the browser checkout. Empty when unconfigured. */
export const RAZORPAY_KEY_ID = KEY_ID;

/** True only when both keys are present, so routes/UI can degrade gracefully. */
export function razorpayConfigured(): boolean {
  return Boolean(KEY_ID && KEY_SECRET);
}

export interface RazorpayOrder {
  id: string;
  amount: number;
  currency: string;
  status: string;
}

/**
 * Create a Razorpay order. `receipt` is our own reference (the event/payment id)
 * so the order is traceable in the Razorpay dashboard.
 */
export async function createOrder(
  amountPaise: number,
  currency: string,
  receipt: string,
): Promise<RazorpayOrder> {
  if (!razorpayConfigured()) throw new Error("Razorpay is not configured");
  const auth = Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64");
  const res = await fetch("https://api.razorpay.com/v1/orders", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      amount: amountPaise,
      currency,
      receipt,
      // Auto-capture on success — no manual capture step.
      payment_capture: 1,
    }),
  });
  if (!res.ok) {
    throw new Error(`Razorpay order failed: ${res.status} ${await res.text()}`);
  }
  return res.json();
}

/**
 * Verify the checkout success callback. Razorpay signs `${orderId}|${paymentId}`
 * with the key secret; we recompute it and compare in constant time. A match
 * proves the payment is genuine and hasn't been forged by the client.
 */
export function verifyPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
): boolean {
  if (!KEY_SECRET) return false;
  const expected = crypto
    .createHmac("sha256", KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
