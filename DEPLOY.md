# PicTest — Deployment Notes

A simple cheat-sheet for the live app. This file is just notes for you —
it does **not** affect how the app runs.

---

## 🌐 Live links

| What | URL |
|------|-----|
| Your website (what guests/photographers use) | https://www.wesharephotos.com |
| AI worker (face matching, runs behind the scenes) | https://pictest-worker-production.up.railway.app |
| AI worker health check | https://pictest-worker-production.up.railway.app/health |

---

## 🧩 What runs where

| Piece | Service | What it does |
|-------|---------|--------------|
| Website + login + uploads | **Vercel** | The app people see and click |
| Database | **Neon** (Postgres) | Stores accounts, events, photo info |
| Photo files | **Backblaze B2** (region `eu-central-003`) | Holds the actual image files |
| Public image CDN | **Cloudflare Worker** (`img.wesharephotos.com`) | Serves gallery images fast from edge cache; B2→Cloudflare egress is free |
| DNS | **Cloudflare** (moved from GoDaddy 2026-07-19) | Manages all wesharephotos.com records incl. email |
| Face matching | **Railway** (Python worker) | Powers "Find my photos" |

The live database is **separate from your local computer**. Data you create on
localhost does NOT appear on the live site, and vice-versa.

---

## 🚀 How to update the live site after you change code

Everything below runs from a terminal, inside the project folder
(`/Users/sandeep/pictest`).

### If you changed the WEBSITE (anything in `web/`)
```bash
cd web
source .env.local        # loads your saved Vercel token
vercel --prod --token "$VERCEL_TOKEN"
```
Wait ~1–2 minutes; the new version goes live at the same URL.

### If you changed the AI WORKER (anything in `ai-worker/`)
```bash
cd ai-worker
railway up
```
(Use the Railway login token saved in `web/.env.local` if it asks.)

### If you changed the IMAGE CDN (anything in `cdn-worker/`)
```bash
cd cdn-worker
CLOUDFLARE_API_TOKEN=<from web/.env.local> CLOUDFLARE_ACCOUNT_ID=b92fe11e7a28b845e74afd9bd89eb0a5 npx wrangler deploy
```
Only the watermarked `web/` copies go through the CDN — originals and videos
stay on the app's own gated `/api/file` route. Gallery pages pick the CDN via
`NEXT_PUBLIC_IMG_CDN` (set in `web/.env.local` and Vercel).

---

## 💵 Monthly cost

- **Railway** AI worker: ~$5/month while it's running.
  - To stop paying when you're not demoing: stop the service in the Railway
    dashboard. Face matching pauses; everything else stays up.
- **Vercel, Neon, B2**: free tier is plenty for normal testing.

---

## 📦 Photo storage: Backblaze B2

Photos moved from AWS S3 to Backblaze B2 on 2026-07-19 (~4x cheaper, same
"S3-compatible" API). The storage driver ([web/lib/storage.ts](web/lib/storage.ts))
talks to B2 via the `S3_ENDPOINT` env var — present it points at B2, remove it
and it talks to plain AWS S3. Current values (also set in the Vercel
dashboard's Environment Variables):

```
STORAGE_DRIVER=s3
S3_ENDPOINT=https://s3.eu-central-003.backblazeb2.com
AWS_REGION=eu-central-003
AWS_S3_BUCKET=wesharephotos
AWS_ACCESS_KEY_ID=<B2 keyID>
AWS_SECRET_ACCESS_KEY=<B2 applicationKey>
```

Check connectivity anytime with `npm run check-s3` (from `web/`).

The bucket needs a **CORS rule** allowing `GET/PUT/HEAD` from
`https://www.wesharephotos.com` (and the bare domain) — without it, uploads
fail with no clear error. If you ever recreate the bucket, re-add that rule.

The old AWS S3 bucket was emptied and is being decommissioned — no longer part
of the stack. `web/scripts/migrate-s3-to-b2.mjs` (`npm run migrate-b2`) exists
if you ever need to migrate storage providers again.

---

## 📦 Code backup (GitHub)

The code lives in a **private** repo: https://github.com/sandeepdabi1/pictest
To back up new work: ask Claude to "push", or run `git add -A && git commit -m "message" && git push`
(pushing uses the GITHUB_TOKEN saved in web/.env.local).

## 🔐 Where your secrets live (KEEP PRIVATE)

All passwords/keys are in **`web/.env.local`**.

- This file is **gitignored** (never uploaded to GitHub) — keep it that way.
- **Never paste its contents into a chat, email, or screenshot.**
- It holds: database URL, B2 storage keys, login secret, Vercel token, Railway token.

The same values are also set as **Environment Variables** inside the Vercel and
Railway dashboards (that's how the live site reads them).

---

## ✅ Quick test that everything works

1. Open the website URL above → **Register** → **Create an event**.
2. **Upload** a few photos → wait for them to turn **ready**.
3. **Share / QR** → scan with a phone → the public gallery opens.
4. **Find my photos** → snap/upload a selfie → matching photos appear, with
   **download** enabled.

If "Find my photos" works, the whole stack (Vercel → Neon → B2 → Railway) is
healthy.
