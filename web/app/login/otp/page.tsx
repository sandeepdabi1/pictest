"use client";

import { useState } from "react";

type Channel = "email" | "phone";

/** Passwordless login: request a 6-digit code by email or SMS, then redeem it. */
export default function OtpLoginPage() {
  const [channel, setChannel] = useState<Channel>("email");
  const [to, setTo] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/otp/request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, to }),
    });
    const json = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      setError(json.error ?? "Could not send the code");
      return;
    }
    setSent(true);
    setNotice(
      json.dev
        ? "Dev mode: the code was printed in the server terminal."
        : channel === "email"
          ? "Code sent — check your inbox (and spam folder)."
          : "Code sent by SMS.",
    );
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/otp/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel, to, code }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Wrong code");
      setBusy(false);
      return;
    }
    window.location.href = "/";
  }

  return (
    <div className="mx-auto max-w-sm space-y-8 py-6">
      <div className="space-y-2">
        <span className="eyebrow">Studio access</span>
        <h1 className="font-display text-3xl tracking-tight">Log in with a code</h1>
        <p className="text-sm text-muted">No password — we send a 6-digit code.</p>
      </div>

      <div className="flex border border-line">
        {(["email", "phone"] as const).map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => {
              setChannel(c);
              setSent(false);
              setCode("");
              setError("");
              setNotice("");
            }}
            className={`data flex-1 px-3 py-2 text-xs uppercase tracking-wider transition ${
              channel === c ? "bg-ink text-paper" : "text-muted hover:text-ink"
            }`}
          >
            {c === "email" ? "Email" : "Mobile (SMS)"}
          </button>
        ))}
      </div>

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
            }}
            className="data w-full text-center text-xs uppercase tracking-wider text-muted hover:text-ink"
          >
            Didn&apos;t get it? Send again
          </button>
        </form>
      )}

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
    </div>
  );
}
