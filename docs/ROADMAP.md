# Development Roadmap

Maps the original 4-sprint plan onto this repo and what's done vs. pending.

## Sprint 1 — Infrastructure ✅ (MVP done)
- [x] Postgres + pgvector schema (`db/init.sql`)
- [x] docker-compose (db + ai-worker)
- [x] Upload pipeline (`web/app/api/upload`) — storage + DB rows
- [x] Storage abstraction with documented S3 presigned-URL path (`web/lib/storage.ts`)
- [ ] Swap local storage → S3 presigned PUT + ObjectCreated Lambda

## Sprint 2 — AI pipeline ✅ (MVP done)
- [x] FastAPI worker with InsightFace `buffalo_l`, 512-d embeddings (`ai-worker/`)
- [x] Per-photo face detection on ingest → `faces` vectors
- [x] Selfie → cosine-distance match scoped by `event_id` (`web/lib/faces.ts`)
- [ ] Move vector store to managed Milvus/Pinecone at scale (swap `faces.ts` queries)
- [ ] Background queue (BullMQ/Celery) so indexing is async, not inline in the request

## Sprint 3 — Frontend & performance ✅ (MVP done)
- [x] Responsive media grid, lazy loading (`web/app/events/[id]`)
- [x] Selfie matcher UI (`web/app/events/[id]/find`)
- [x] Context-menu + selection anti-theft when downloads disabled
- [x] Real thumbnail generation + watermarking (Sharp) on ingest (`web/lib/watermark.ts`) — compressed, watermarked web copy; originals stay pristine
- [x] Folders / albums within an event — owner creates folders + "Organize" mode
      (multi-select → move) on the event page; folder tabs filter owner & guest
      galleries. `folders` table + `photos.folder_id` (ON DELETE SET NULL →
      deleting a folder returns photos to Unsorted). CRUD under
      `api/events/[id]/folders`, bulk move at `api/events/[id]/photos/move`
      (db/migrations/006).
- [ ] Infinite scroll / pagination for large albums
- [x] Gate the original (`storage_key`) behind `allow_downloads` + auth in `web/app/api/file` (web copy stays public; non-owner gets 403 when downloads are off)

## Sprint 4 — SaaS business layer ⬜
- [x] Auth (photographer email/password + lightweight guest); `DEMO_USER` replaced by session cookie (`lib/auth.ts`, `api/auth/*`). Events are owner-scoped; uploads/exports owner-gated.
- [ ] Monetization / paywall gating downloads (the `allow_downloads` flag is wired)
- [x] Client proofing: favorites + comments + export (`web/app/api/selections`)
- [x] Guest photo contributions — owner flips `allow_guest_uploads` in the share
      sheet; guests add photos from `/g/<slug>` via `POST /api/g/<slug>/upload`
      (rate-limited, image-only), which flow through the same async pipeline and
      are indexed for selfie match. Attributed via `photos.uploaded_by`
      (db/migrations/005). Turns proofs into a shared album.
- [ ] Dynamic watermark upload per event (`events.watermark_url` column exists)
- [ ] Analytics dashboard

## Other surfaces (not in MVP)
- Mobile (Flutter / React Native) — consumes the same `/api/*`.
- Desktop one-shot uploader (Electron) — web folder upload via `webkitdirectory` already works.
