"use client";

import { useState } from "react";

/**
 * Photographer-facing "unlock downloads" button. Runs the Razorpay flow:
 * POST /api/payments/order -> open Razorpay checkout -> POST /api/payments/verify,
 * which flips the event's allow_downloads on success. Until the RAZORPAY_* keys
 * are set the order route replies 503 and this shows a gentle "not set up" note,
 * so the button is safe to ship before payments are configured.
 */

// Minimal shape of the Razorpay checkout global loaded from their script.
interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  handler: (r: {
    razorpay_order_id: string;
    razorpay_payment_id: string;
    razorpay_signature: string;
  }) => void;
  modal?: { ondismiss?: () => void };
  theme?: { color?: string };
}
interface RazorpayInstance {
  open: () => void;
}
declare global {
  interface Window {
    Razorpay?: new (options: RazorpayOptions) => RazorpayInstance;
  }
}

const CHECKOUT_SRC = "https://checkout.razorpay.com/v1/checkout.js";

function loadCheckout(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") return resolve(false);
    if (window.Razorpay) return resolve(true);
    const s = document.createElement("script");
    s.src = CHECKOUT_SRC;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.body.appendChild(s);
  });
}

export default function UnlockDownloads({
  eventId,
  eventName,
  onUnlocked,
}: {
  eventId: string;
  eventName: string;
  onUnlocked: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function start() {
    setBusy(true);
    setNote("");
    try {
      const res = await fetch("/api/payments/order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId }),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 503) {
        setNote("Payments aren’t set up yet — add your Razorpay keys to enable this.");
        return;
      }
      if (data.alreadyUnlocked) {
        onUnlocked();
        return;
      }
      if (!res.ok || !data.orderId) {
        setNote(data.error ?? "Couldn’t start the payment.");
        return;
      }

      const ready = await loadCheckout();
      if (!ready || !window.Razorpay) {
        setNote("Couldn’t load the payment window. Check your connection and retry.");
        return;
      }

      const rzp = new window.Razorpay({
        key: data.keyId,
        amount: data.amount,
        currency: data.currency,
        order_id: data.orderId,
        name: "WeSharePhotos",
        description: `Unlock downloads · ${eventName}`,
        theme: { color: "#111111" },
        handler: async (r) => {
          const v = await fetch("/api/payments/verify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(r),
          });
          if (v.ok) {
            setNote("Downloads unlocked ✓");
            onUnlocked();
          } else {
            const err = await v.json().catch(() => ({}));
            setNote(err.error ?? "Payment could not be verified.");
          }
        },
        modal: { ondismiss: () => setBusy(false) },
      });
      rzp.open();
    } catch {
      setNote("Something went wrong starting the payment.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start gap-1">
      <button onClick={start} disabled={busy} className="btn btn-line">
        {busy ? "Starting…" : "Unlock downloads"}
      </button>
      {note && <span className="data text-xs text-muted">{note}</span>}
    </span>
  );
}
