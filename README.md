# PicTest — AI Photo-Sharing Platform (Kwikpic-style MVP)

AI face-match photo sharing: photographers upload event albums, guests upload a
selfie and instantly get their photos back. This repo is a **runnable MVP** that
proves the core value, structured so the larger architecture (mobile, desktop
uploader, dedicated NestJS API, managed vector DB) slots in later.

## Stack (MVP)

| Concern | Choice | Notes |
|---|---|---|
| Web + API | Next.js 15 (App Router, TS) | Frontend and backend API routes in one app |
| Relational + Vector DB | Postgres 16 + `pgvector` | Collapses Postgres + Milvus/Pinecone for the MVP |
| Face detection / embeddings | Python FastAPI + InsightFace (`buffalo_l`, 512-d) | Isolated worker service |
| Storage | Local disk (S3-swappable interface) | See `web/lib/storage.ts` for the S3 presigned path |
| Orchestration | docker-compose | Postgres + AI worker; web runs on host for fast DX |

## Quick start

```bash
cp .env.example .env
docker compose up -d db ai-worker     # Postgres(+pgvector) and the AI worker
cd web && npm install && npm run dev   # http://localhost:3000
```

The first AI-worker boot downloads the InsightFace model (~300 MB); give it a minute.

## Core flow

1. Photographer creates an **event** and uploads photos (`/api/upload`).
2. Each photo is stored, sent to the AI worker, which returns one 512-d embedding
   per detected face. Embeddings are upserted into the `faces` table (`pgvector`).
3. A guest uploads a **selfie** (`/events/{id}/find`). Its embedding is compared
   against `faces` for that event via cosine distance; matching `photo_id`s return.

## Sharing with guests (QR + link)

Every event has a short, unguessable `share_slug`. The photographer hits
**Share / QR** on the event page to get a copyable guest link and a scannable QR
code; guests land on a no-signup page and find their photos with a selfie:

- **Guest landing:** `/g/<share_slug>` — server-rendered teaser + selfie CTA, no app/login.
- **QR (SVG):** `GET /api/share/<share_slug>/qr` — public; absolute URL is derived
  from the request host (set `APP_URL` in prod, LAN host in dev so phone scans resolve).
- **Revoke:** `POST /api/events/<id>/share` (owner-only) rotates the slug, instantly
  killing every previously shared link or printed QR.

Downloads of pristine originals stay gated by the event's `allow_downloads` flag
(watermarked web copies are always viewable).

## Mapping to the full architecture

- **Dedicated backend (NestJS/Go):** lift `web/app/api/*` into a standalone service.
- **Managed vector DB (Milvus/Pinecone):** swap the `pgvector` queries in `web/lib/faces.ts`.
- **S3 + CDN + presigned uploads:** implement the S3 branch in `web/lib/storage.ts`.
- **Watermarking pipeline:** implemented on ingest with Sharp (`web/lib/watermark.ts`) — a compressed, watermarked web copy is generated per upload while the original stays pristine. In the S3/Lambda design this same function moves into the ObjectCreated handler.
- **Mobile (Flutter/RN) / Desktop one-shot uploader (Electron):** consume the same API.

See `docs/ROADMAP.md` for the sprint breakdown.
