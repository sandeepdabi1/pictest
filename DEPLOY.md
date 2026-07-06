# PicTest — Deployment Notes

A simple cheat-sheet for the live app. This file is just notes for you —
it does **not** affect how the app runs.

---

## 🌐 Live links

| What | URL |
|------|-----|
| Your website (what guests/photographers use) | https://pictest-sandeepdabi1s-projects.vercel.app |
| AI worker (face matching, runs behind the scenes) | https://pictest-worker-production.up.railway.app |
| AI worker health check | https://pictest-worker-production.up.railway.app/health |

---

## 🧩 What runs where

| Piece | Service | What it does |
|-------|---------|--------------|
| Website + login + uploads | **Vercel** | The app people see and click |
| Database | **Neon** (Postgres) | Stores accounts, events, photo info |
| Photo files | **AWS S3** (region `eu-north-1`) | Holds the actual image files |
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
