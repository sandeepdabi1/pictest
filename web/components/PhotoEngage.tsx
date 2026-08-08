"use client";

import { useCallback, useEffect, useState } from "react";
import { Star, MessageCircle, Flag, Send, Check } from "lucide-react";

type Comment = { id: string; author_label: string; body: string; created_at: string };

/**
 * The guest's actions on one photo: star it, say something about it, or ask for
 * it to be taken down.
 *
 * All three sit together because they are the same gesture from the guest's
 * side — "this one matters to me" — and because they share one round trip and
 * one identity. A guest never signs up, so the server attributes everything to
 * a signed anonymous key; the only thing asked for is a display name, and only
 * when they actually write something.
 *
 * Rendered inside the lightbox, which is where someone has stopped to look.
 */
export default function PhotoEngage({
  slug,
  photoId,
  allowDeleteRequests,
}: {
  slug: string;
  photoId: string;
  allowDeleteRequests: boolean;
}) {
  const [isFavorite, setIsFavorite] = useState(false);
  const [count, setCount] = useState(0);
  const [comments, setComments] = useState<Comment[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [draft, setDraft] = useState("");
  const [name, setName] = useState("");
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [requested, setRequested] = useState(false);

  const base = `/api/g/${slug}/photos/${photoId}/engage`;

  const refresh = useCallback(async () => {
    const res = await fetch(base).catch(() => null);
    if (!res?.ok) return;
    const j = await res.json();
    setIsFavorite(Boolean(j.isFavorite));
    setCount(j.favoriteCount ?? 0);
    setComments(j.comments ?? []);
    setEnabled(Boolean(j.commentsEnabled));
  }, [base]);

  // Reset per photo — the lightbox reuses this component as you arrow through.
  useEffect(() => {
    setDraft("");
    setOpen(false);
    setRequested(false);
    refresh();
  }, [photoId, refresh]);

  async function toggleFavorite() {
    const next = !isFavorite;
    setIsFavorite(next); // optimistic — a star should feel instant
    setCount((c) => Math.max(0, c + (next ? 1 : -1)));
    const res = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ favorite: next }),
    }).catch(() => null);
    if (!res?.ok) {
      setIsFavorite(!next);
      setCount((c) => Math.max(0, c + (next ? -1 : 1)));
      return;
    }
    const j = await res.json().catch(() => null);
    if (j) setCount(j.favoriteCount ?? 0);
  }

  async function send() {
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    const res = await fetch(base, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comment: text, name: name.trim() || undefined }),
    }).catch(() => null);
    setSending(false);
    if (res?.ok) {
      const j = await res.json().catch(() => null);
      if (j?.comments) setComments(j.comments);
      setDraft("");
    }
  }

  async function requestRemoval() {
    if (!confirm("Ask the photographer to remove this photo?")) return;
    const res = await fetch(`/api/g/${slug}/delete-request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ photoId, name: name.trim() || undefined }),
    }).catch(() => null);
    if (res?.ok) setRequested(true);
  }

  return (
    <div className="flex flex-col gap-2 text-paper">
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={toggleFavorite}
          className="data inline-flex items-center gap-1.5 text-xs uppercase tracking-wider transition hover:text-mark"
          aria-pressed={isFavorite}
        >
          <Star
            className={`h-4 w-4 ${isFavorite ? "text-mark" : ""}`}
            fill={isFavorite ? "currentColor" : "none"}
          />
          {isFavorite ? "Favourited" : "Favourite"}
          {count > 0 && <span className="opacity-60">· {count}</span>}
        </button>

        {enabled && (
          <button
            onClick={() => setOpen((v) => !v)}
            className="data inline-flex items-center gap-1.5 text-xs uppercase tracking-wider transition hover:text-mark"
          >
            <MessageCircle className="h-4 w-4" />
            {comments.length > 0 ? `${comments.length} comments` : "Comment"}
          </button>
        )}

        {allowDeleteRequests && (
          <button
            onClick={requestRemoval}
            disabled={requested}
            className="data ml-auto inline-flex items-center gap-1.5 text-xs uppercase tracking-wider opacity-70 transition hover:opacity-100"
            title="Ask the photographer to take this photo down"
          >
            {requested ? <Check className="h-4 w-4" /> : <Flag className="h-4 w-4" />}
            {requested ? "Request sent" : "Ask to remove"}
          </button>
        )}
      </div>

      {enabled && open && (
        <div className="max-h-52 space-y-2 overflow-y-auto rounded-lg bg-paper/5 p-3">
          {comments.map((c) => (
            <p key={c.id} className="text-sm leading-relaxed">
              <span className="data text-xs uppercase tracking-wider opacity-60">
                {c.author_label}
              </span>
              <br />
              {c.body}
            </p>
          ))}
          {comments.length === 0 && (
            <p className="text-sm opacity-60">Be the first to say something.</p>
          )}

          <div className="flex flex-wrap gap-2 pt-1">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className="field w-32 bg-paper/10 py-1.5 text-sm"
              aria-label="Your name"
            />
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder="Say something…"
              className="field flex-1 bg-paper/10 py-1.5 text-sm"
              aria-label="Comment"
            />
            <button
              onClick={send}
              disabled={sending || !draft.trim()}
              className="btn btn-mark px-3 py-1.5"
              aria-label="Send comment"
            >
              <Send className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
