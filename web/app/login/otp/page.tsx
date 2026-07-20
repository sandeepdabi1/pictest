"use client";

import { useRef, useState } from "react";
import { normalizePhone } from "@/lib/phone";
import GoogleButton from "@/components/GoogleButton";
import type { ConfirmationResult, RecaptchaVerifier } from "firebase/auth";

type Channel = "email" | "phone";

// NEXT_PUBLIC_* are inlined at build, so this is a static boolean and Firebase
// is only ever code-split in (below) when phone login is actually configured.
const PHONE_ENABLED = Boolean(
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY && process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID,
);

/** Turn a Firebase auth error into something a human can act on. */
function phoneErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? "";
  switch (code) {
    case "auth/invalid-phone-number":
      return "That doesn't look like a valid mobile number.";
    case "auth/too-many-requests":
      return "Too many attempts — wait a few minutes and try again.";
    case "auth/invalid-verification-code":
      return "Wrong code — check and try again.";
    case "auth/code-expired":
      return "That code expired — request a new one.";
    case "auth/quota-exceeded":
      return "SMS temporarily unavailable — try email login for now.";
    case "auth/billing-not-enabled":
      return "Phone login needs Firebase billing (Blaze) enabled.";
    case "auth/operation-not-allowed":
      return "Phone sign-in isn't enabled in Firebase.";
    case "auth/invalid-app-credential":
      return "Phone verification (reCAPTCHA) failed — domain/config issue.";
    default:
      return "Could not send the code — try again.";
  }
}

/** Passwordless login: a 6-digit code by email (our OTP) or SMS (Firebase). */
export default function OtpLoginPage() {
  const [channel, setChannel] = useState<Channel>("email");
  const [to, setTo] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // Firebase phone-auth state that must survive re-renders but isn't rendered.
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null);
  const confirmationRef = useRef<ConfirmationResult | null>(null);

  function resetRecaptcha() {
    try {
      recaptchaRef.current?.clear();
    } catch {
      /* already torn down */
    }
    recaptchaRef.current = null;
  }

  async function sendPhoneCode() {
    const e164 = normalizePhone(to);
    if (!e164) throw { code: "auth/invalid-phone-number" };
    const [{ getFirebaseAuth }, { RecaptchaVerifier, signInWithPhoneNumber }] = await Promise.all([
      import("@/lib/firebase-client"),
      import("firebase/auth"),
    ]);
    const auth = getFirebaseAuth();
    if (!recaptchaRef.current) {
      recaptchaRef.current = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
    }
    confirmationRef.current = await signInWithPhoneNumber(auth, e164, recaptchaRef.current);
    setSent(true);
    setNotice("Code sent by SMS.");
  }

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (channel === "phone") {
        await sendPhoneCode();
      } else {
        const res = await fetch("/api/auth/otp/request", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel, to }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(json.error ?? "Could not send the code");
          return;
        }
        setSent(true);
        setNotice(
          json.dev
            ? "Dev mode: the code was printed in the server terminal."
            : "Code sent — check your inbox (and spam folder).",
        );
      }
    } catch (err) {
      // A failed phone send can consume the invisible reCAPTCHA — rebuild it.
      if (channel === "phone") resetRecaptcha();
      setError(channel === "phone" ? phoneErrorMessage(err) : "Could not send the code");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      if (channel === "phone") {
        const confirmation = confirmationRef.current;
        if (!confirmation) throw new Error("no pending code");
        const cred = await confirmation.confirm(code);
        const idToken = await cred.user.getIdToken();
        const res = await fetch("/api/auth/firebase-phone", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ idToken }),
        });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          setError(json.error ?? "Could not complete login");
          return;
        }
        window.location.href = "/";
      } else {
        const res = await fetch("/api/auth/otp/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel, to, code }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          setError(json.error ?? "Wrong code");
          return;
        }
        window.location.href = "/";
      }
    } catch (err) {
      setError(channel === "phone" ? phoneErrorMessage(err) : "Wrong code");
    } finally {
      setBusy(false);
    }
  }

  const channels: Channel[] = PHONE_ENABLED ? ["email", "phone"] : ["email"];

  return (
    <div className="mx-auto max-w-sm space-y-8 py-6">
      <div className="space-y-2">
        <span className="eyebrow">Studio access</span>
        <h1 className="font-display text-3xl tracking-tight">Log in with a code</h1>
        <p className="text-sm text-muted">No password — we send a 6-digit code.</p>
      </div>

      {channels.length > 1 && (
        <div className="flex border border-line">
          {channels.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => {
                setChannel(c);
                setSent(false);
                setCode("");
                setError("");
                setNotice("");
                if (c !== "phone") resetRecaptcha();
              }}
              className={`data flex-1 px-3 py-2 text-xs uppercase tracking-wider transition ${
                channel === c ? "bg-ink text-paper" : "text-muted hover:text-ink"
              }`}
            >
              {c === "email" ? "Email" : "Mobile (SMS)"}
            </button>
          ))}
        </div>
      )}

      {!sent ? (
        <form onSubmit={requestCode} className="space-y-5 border border-line bg-paper-2 p-6">
          <label className="block">
            <span className="label">{channel === "email" ? "Email" : "Mobile number"}</span>
            <input
              type={channel === "email" ? "email" : "tel"}
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder={channel === "email" ? "you@example.com" : "10-digit mobile or +91…"}
              className="field"
              required
            />
          </label>
          {error && <p className="data text-sm text-mark">{error}</p>}
          <button disabled={busy} className="btn btn-mark w-full justify-center">
            {busy ? "Sending…" : "Send code"}
          </button>
        </form>
      ) : (
        <form onSubmit={verifyCode} className="space-y-5 border border-line bg-paper-2 p-6">
          <p className="text-sm text-muted">{notice}</p>
          <label className="block">
            <span className="label">6-digit code</span>
            <input
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              placeholder="000000"
              className="field text-center text-xl tracking-[0.5em]"
              required
              autoFocus
            />
          </label>
          {error && <p className="data text-sm text-mark">{error}</p>}
          <button disabled={busy || code.length !== 6} className="btn btn-mark w-full justify-center">
            {busy ? "Checking…" : "Log in"}
          </button>
          <button
            type="button"
            onClick={() => {
              setSent(false);
              setCode("");
              setError("");
              if (channel === "phone") resetRecaptcha();
            }}
            className="data w-full text-center text-xs uppercase tracking-wider text-muted hover:text-ink"
          >
            Didn&apos;t get it? Send again
          </button>
        </form>
      )}

      <GoogleButton />

      <p className="text-center text-sm text-muted">
        Prefer a password?{" "}
        <a href="/login" className="text-ink underline decoration-mark underline-offset-4">
          Log in
        </a>{" "}
        ·{" "}
        <a href="/register" className="text-ink underline decoration-mark underline-offset-4">
          Sign up
        </a>
      </p>

      {/* Invisible reCAPTCHA mount for Firebase phone auth (no visual footprint). */}
      <div id="recaptcha-container" />
    </div>
  );
}
