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
- [ ] Infinite scroll / pagination for large albums
- [ ] Gate the original (`storage_key`) behind `allow_downloads` + auth in `web/app/api/file` (web copy is already what clients see)

## Sprint 4 — SaaS business layer ⬜
- [ ] Auth (photographer + guest); replace `DEMO_USER` in selections
- [ ] Monetization / paywall gating downloads (the `allow_downloads` flag is wired)
- [x] Client proofing: favorites + comments + export (`web/app/api/selections`)
- [ ] Dynamic watermark upload per event (`events.watermark_url` column exists)
- [ ] Analytics dashboard

## Other surfaces (not in MVP)
- Mobile (Flutter / React Native) — consumes the same `/api/*`.
- Desktop one-shot uploader (Electron) — web folder upload via `webkitdirectory` already works.
