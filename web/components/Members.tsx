"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Users, Shield, ShieldOff, Ban, UserMinus, BellOff, Bell,
  UploadCloud, Check, X, Inbox,
} from "lucide-react";

type Member = {
  user_id: string;
  name: string;
  email: string | null;
  role: "owner" | "admin" | "guest";
  can_upload: boolean;
  all_photos: boolean;
  is_muted: boolean;
  blocked: boolean;
  joined_at: string;
};

type AccessRequest = {
  id: string;
  requester_label: string | null;
  name: string | null;
  message: string | null;
  created_at: string;
};

/**
 * Who is in this event, and what each of them may do.
 *
 * The gallery used to have no answer to that question: holding the link WAS the
 * permission, so everyone holding it was identical. This is where a second
 * shooter gets upload rights without owning the gallery, a guest who keeps
 * sharing photos gets blocked without revoking the link for everybody, and the
 * people waiting outside a private gallery get let in.
 */
export default function Members({
  eventId,
  isOwner,
}: {
  eventId: string;
  isOwner: boolean;
}) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [requests, setRequests] = useState<AccessRequest[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [m, r] = await Promise.all([
      fetch(`/api/events/${eventId}/members`).then((x) => (x.ok ? x.json() : null)).catch(() => null),
      fetch(`/api/events/${eventId}/access-requests`).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    ]);
    if (m) setMembers(m.members ?? []);
    if (r) setRequests(r.requests ?? []);
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  async function act(userId: string, action: string, value?: boolean) {
    setBusy(userId);
    await fetch(`/api/events/${eventId}/members`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, action, value }),
    }).catch(() => {});
    setBusy(null);
    load();
  }

  async function decide(ids: string[], decision: "approve" | "reject") {
    setBusy("requests");
    await fetch(`/api/events/${eventId}/access-requests`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, decision }),
    }).catch(() => {});
    setBusy(null);
    load();
  }

  if (members === null) return null;

  const roleChip = (m: Member) =>
    m.blocked
      ? "border-mark/40 bg-mark/10 text-mark"
      : m.role === "owner"
        ? "border-mark/40 bg-mark/10 text-mark"
        : m.role === "admin"
          ? "border-line bg-white/[0.04] text-ink"
          : "border-line text-muted";

  return (
    <section className="panel space-y-4 p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex items-center gap-2 font-display text-lg font-semibold tracking-tight">
          <Users className="h-4 w-4 text-mark" />
          People with access
        </h2>
        <span className="data text-xs text-muted">
          {members.length} {members.length === 1 ? "person" : "people"}
        </span>
      </div>

      {requests.length > 0 && (
        <div className="space-y-2 rounded-lg border border-mark/30 bg-mark/[0.06] p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-mark">
            <Inbox className="h-4 w-4" />
            {requests.length} waiting to be let in
          </p>
          <ul className="space-y-1.5">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">{r.requester_label || r.name || "Someone"}</span>
                {r.message && (
                  <span className="truncate text-xs italic text-muted">
                    &ldquo;{r.message}&rdquo;
                  </span>
                )}
                <span className="ml-auto flex gap-1.5">
                  <button
                    onClick={() => decide([r.id], "approve")}
                    disabled={busy === "requests"}
                    className="btn btn-mark px-2.5 py-1 text-xs"
                  >
                    <Check className="h-3.5 w-3.5" />
                    Let in
                  </button>
                  <button
                    onClick={() => decide([r.id], "reject")}
                    disabled={busy === "requests"}
                    className="btn btn-line px-2.5 py-1 text-xs"
                  >
                    <X className="h-3.5 w-3.5" />
                    Decline
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <ul className="divide-y divide-line">
        {members.map((m) => (
          <li key={m.user_id} className="flex flex-wrap items-center gap-2 py-2.5">
            <span className="min-w-0 flex-1">
              <span className={`block truncate text-sm ${m.blocked ? "line-through opacity-60" : ""}`}>
                {m.name}
              </span>
              {m.email && <span className="block truncate text-xs text-muted">{m.email}</span>}
            </span>

            <span className={`data rounded-md border px-2 py-0.5 text-[11px] ${roleChip(m)}`}>
              {m.blocked ? "blocked" : m.role}
            </span>

            {/* The owner is deliberately immune to all of this — without that,
                an admin could remove the photographer from their own gallery
                and nobody would be left who could undo it. */}
            {m.role !== "owner" && (
              <span className="flex flex-wrap gap-1">
                {!m.blocked && (
                  <>
                    <button
                      onClick={() => act(m.user_id, m.role === "admin" ? "demote" : "promote")}
                      disabled={busy === m.user_id || (m.role === "admin" && !isOwner)}
                      title={m.role === "admin" ? "Back to guest" : "Make an admin (can upload and organise)"}
                      className="rounded p-1 text-muted transition hover:text-ink disabled:opacity-30"
                    >
                      {m.role === "admin" ? <ShieldOff className="h-4 w-4" /> : <Shield className="h-4 w-4" />}
                    </button>
                    {m.role === "guest" && (
                      <button
                        onClick={() => act(m.user_id, "set_upload", !m.can_upload)}
                        disabled={busy === m.user_id}
                        title={m.can_upload ? "Stop them adding photos" : "Let them add photos"}
                        className={`rounded p-1 transition hover:text-ink disabled:opacity-30 ${
                          m.can_upload ? "text-mark" : "text-muted"
                        }`}
                      >
                        <UploadCloud className="h-4 w-4" />
                      </button>
                    )}
                    <button
                      onClick={() => act(m.user_id, m.is_muted ? "unmute" : "mute")}
                      disabled={busy === m.user_id}
                      title={m.is_muted ? "Notify them again" : "Stop notifying them about uploads"}
                      className={`rounded p-1 transition hover:text-ink disabled:opacity-30 ${
                        m.is_muted ? "text-mark" : "text-muted"
                      }`}
                    >
                      {m.is_muted ? <BellOff className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                    </button>
                  </>
                )}
                <button
                  onClick={() => act(m.user_id, m.blocked ? "unblock" : "block")}
                  disabled={busy === m.user_id}
                  title={m.blocked ? "Restore their access" : "Block — keeps them out even with the link"}
                  className={`rounded p-1 transition disabled:opacity-30 ${
                    m.blocked ? "text-mark" : "text-muted hover:text-mark"
                  }`}
                >
                  <Ban className="h-4 w-4" />
                </button>
                <button
                  onClick={() => {
                    if (confirm(`Remove ${m.name}? They can rejoin with the link — block them instead to keep them out.`))
                      act(m.user_id, "remove");
                  }}
                  disabled={busy === m.user_id}
                  title="Remove from this event"
                  className="rounded p-1 text-muted transition hover:text-mark disabled:opacity-30"
                >
                  <UserMinus className="h-4 w-4" />
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>

      {members.length <= 1 && requests.length === 0 && (
        <p className="text-sm text-muted">
          Only you so far. People appear here once they open the gallery with an
          account, or when you let them in from a request.
        </p>
      )}
    </section>
  );
}
