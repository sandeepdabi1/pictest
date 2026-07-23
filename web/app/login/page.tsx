"use client";

import { useEffect, useState } from "react";
import GoogleButton from "@/components/GoogleButton";
import AuthShell from "@/components/AuthShell";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // The Google callback lands back on /login?error=… when the flow fails.
  useEffect(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    if (code) {
      setError(
        code === "google-not-configured"
          ? "Google sign-in is not set up yet."
          : "Google sign-in didn't complete — please try again.",
      );
    }
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error ?? "Login failed");
      setBusy(false);
      return;
    }
    window.location.href = "/";
  }

  return (
    <AuthShell
      eyebrow="Studio access"
      title="Log in"
      footer={
        <>
          No account?{" "}
          <a href="/register" className="text-ink underline decoration-mark underline-offset-4">
            Sign up
          </a>
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5">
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
            className="field"
            required
          />
        </label>
        {error && <p className="data text-sm text-mark">{error}</p>}
        <button disabled={busy} className="btn btn-mark w-full justify-center">
          {busy ? "Developing…" : "Log in"}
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
