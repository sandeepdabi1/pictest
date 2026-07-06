"use client";

import { useAuth } from "@/lib/useAuth";

export default function AuthNav() {
  const { user, loading, refresh } = useAuth();

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    await refresh();
    window.location.href = "/";
  }

  if (loading) return <span className="eyebrow">…</span>;

  if (!user) {
    return (
      <nav className="flex items-center gap-4">
        <a href="/login" className="text-sm text-ink/70 transition hover:text-ink">
          Log in
        </a>
        <a href="/register" className="btn btn-mark">
          Sign up
        </a>
      </nav>
    );
  }

  return (
    <nav className="flex items-center gap-4">
      <span className="text-sm text-muted">
        {user.name}
        {user.role === "guest" && <span className="eyebrow ml-1.5">guest</span>}
      </span>
      <button onClick={logout} className="text-sm text-muted transition hover:text-mark">
        Log out
      </button>
    </nav>
  );
}
