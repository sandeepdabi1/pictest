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

---

## 💵 Monthly cost

- **Railway** AI worker: ~$5/month while it's running.
  - To stop paying when you're not demoing: stop the service in the Railway
    dashboard. Face matching pauses; everything else stays up.
- **Vercel, Neon, S3**: free tier is plenty for normal testing.

---

## 📦 Moving photo storage to Backblaze B2 (cheaper than S3)

B2 costs ~$6/TB/month vs S3's ~$23, and speaks the same "S3" language, so the
app already supports it — it's just an env-var change. Steps, in order:

### 1. Things only you can do (in a browser)

1. Sign up at https://www.backblaze.com/sign-up/cloud-storage (free — first 10GB costs nothing).
2. Create a **Bucket**: name like `wesharephotos-photos`, **Private**, encryption off (default).
3. Note the bucket's **Endpoint** shown on the Buckets page, e.g.
   `s3.eu-central-003.backblazeb2.com`. The region is the middle bit: `eu-central-003`.
4. Create an **Application Key** (App Keys page): allow access to just that
   bucket, Read & Write. Save the **keyID** and **applicationKey** it shows you
   (shown only once!).
5. On the bucket's **CORS rules**, allow uploads from your site origin
   (needed for direct browser uploads, same as the S3 CORS rule).

### 2. Copy the photos over (safe — deletes nothing)

Add these lines to `web/.env.local` (keep the AWS_* lines as they are for now):

```
B2_ENDPOINT=https://s3.eu-central-003.backblazeb2.com   # yours may differ
B2_REGION=eu-central-003
B2_BUCKET=wesharephotos-photos
B2_KEY_ID=<keyID>
B2_APP_KEY=<applicationKey>
```

Then from `web/`:

```bash
npm run migrate-b2 -- --dry-run   # preview what will be copied
npm run migrate-b2                # copy S3 → B2 (safe to re-run; resumes)
```

### 3. Switch the app to B2

In `web/.env.local` AND in the Vercel dashboard's Environment Variables,
change the storage values to the B2 ones:

```
STORAGE_DRIVER=s3                                        # unchanged
S3_ENDPOINT=https://s3.eu-central-003.backblazeb2.com    # NEW — this is the switch
AWS_REGION=eu-central-003
AWS_S3_BUCKET=wesharephotos-photos
AWS_ACCESS_KEY_ID=<B2 keyID>
AWS_SECRET_ACCESS_KEY=<B2 applicationKey>
```

Check it locally with `npm run check-s3`, then redeploy the site (see above).

### 4. After a week of everything working

Delete the old AWS bucket (or just leave it as a backup — storage on a few GB
is pennies). If you delete it, also remove the old AWS keys in the IAM console.

---

## 📦 Code backup (GitHub)

The code lives in a **private** repo: https://github.com/sandeepdabi1/pictest
To back up new work: ask Claude to "push", or run `git add -A && git commit -m "message" && git push`
(pushing uses the GITHUB_TOKEN saved in web/.env.local).

## 🔐 Where your secrets live (KEEP PRIVATE)

All passwords/keys are in **`web/.env.local`**.

- This file is **gitignored** (never uploaded to GitHub) — keep it that way.
- **Never paste its contents into a chat, email, or screenshot.**
- It holds: database URL, AWS S3 keys, login secret, Vercel token, Railway token.

The same values are also set as **Environment Variables** inside the Vercel and
Railway dashboards (that's how the live site reads them).

---

## ✅ Quick test that everything works

1. Open the website URL above → **Register** → **Create an event**.
2. **Upload** a few photos → wait for them to turn **ready**.
3. **Share / QR** → scan with a phone → the public gallery opens.
4. **Find my photos** → snap/upload a selfie → matching photos appear, with
   **download** enabled.

If "Find my photos" works, the whole stack (Vercel → Neon → S3 → Railway) is
healthy.
