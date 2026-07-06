"use client";

import { useState } from "react";
import GoogleButton from "@/components/GoogleButton";

export default function RegisterPage() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, email, password }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Sign up failed");
      setBusy(false);
      return;
    }
    window.location.href = "/";
  }

  return (
    <div className="mx-auto max-w-sm space-y-8 py-6">
      <div className="space-y-2">
        <span className="eyebrow">Open a studio</span>
        <h1 className="font-display text-3xl tracking-tight">Create your account</h1>
        <p className="text-sm text-muted">Host events and deliver albums by face.</p>
      </div>
      <form onSubmit={submit} className="space-y-5 border border-line bg-paper-2 p-6">
        <label className="block">
          <span className="label">Name / studio</span>
          <input value={name} onChange={(e) => setName(e.target.value)} className="field" required />
        </label>
        <label className="block">
          <span className="label">Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="field"
            required
          />
        </label>
        <label className="block">
          <span className="label">Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={8}
            placeholder="at least 8 characters"
            className="field"
            required
          />
        </label>
        {error && <p className="data text-sm text-mark">{error}</p>}
        <button disabled={busy} className="btn btn-mark w-full justify-center">
          {busy ? "Developing…" : "Create account"}
        </button>
        <GoogleButton />
        <a
          href="/login/otp"
          className="data block text-center text-xs uppercase tracking-wider text-muted transition hover:text-ink"
        >
          Or get a one-time code by email / SMS
        </a>
      </form>
      <p className="text-center text-sm text-muted">
        Already have an account?{" "}
        <a href="/login" className="text-ink underline decoration-mark underline-offset-4">
          Log in
        </a>
      </p>
    </div>
  );
}
