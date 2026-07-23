"use client";

import { useState } from "react";
import GoogleButton from "@/components/GoogleButton";
import AuthShell from "@/components/AuthShell";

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
    <AuthShell
      eyebrow="Open a studio"
      title="Create your account"
      subtitle="Host events and deliver albums by face."
      footer={
        <>
          Already have an account?{" "}
          <a href="/login" className="text-ink underline decoration-mark underline-offset-4">
            Log in
          </a>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5">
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
    </AuthShell>
  );
}
