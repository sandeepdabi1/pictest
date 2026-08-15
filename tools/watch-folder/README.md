# Watch folder

Photos appear in the gallery seconds after they are shot.

Tether the camera (or point Lightroom's auto-import at a folder), run this
against that folder, and every new frame uploads by itself. Guests can find
themselves at the reception instead of waiting for delivery.

## Setup

1. Sign in at the site and go to **Settings → API tokens**.
2. Create a token, scoped to the event you're shooting. Copy it — it is shown
   once.
3. Run:

```sh
node watch.mjs \
  --dir   ~/Pictures/Capture \
  --event 8f3c…              \
  --token wsp_…
```

Leave it running. Ctrl-C stops it.

## Options

| Flag | Meaning |
|---|---|
| `--dir` | Folder to watch (sub-folders included, 4 deep) |
| `--event` | Event id — the uuid in the gallery URL |
| `--token` | API token from Settings |
| `--url` | Site origin (default `https://www.wesharephotos.com`) |
| `--folder` | Gallery folder to file photos into |
| `--once` | Scan once and exit — useful for a cron job or a test |

Each has an environment variable equivalent: `WSP_DIR`, `WSP_EVENT`,
`WSP_TOKEN`, `WSP_URL`, `WSP_FOLDER`.

## What it does about the awkward cases

**Half-written files.** A tethered 30MB JPEG takes a moment to land on disk, and
a scan will happily catch it at 4MB. Nothing is uploaded until it has been
unmodified for 2.5 seconds, because a truncated upload produces an image that
makes a fine thumbnail and fails on full view — the worst kind of failure.

**Restarts.** What has been sent is remembered in
`~/.wesharephotos/watch-<event>.json`, so restarting mid-reception doesn't
re-hash and re-offer two thousand files. If that file is lost, nothing breaks:
the server rejects duplicates by content hash, so the cost is re-uploading, not
duplicate photos.

**Dropped wifi.** A failed pass is logged and the next one picks up whatever is
still outstanding. A rejected token or an exhausted daily quota stops the run
instead of printing the same error two thousand times.

**RAW files** are skipped. The gallery serves JPEGs; shoot RAW+JPEG and this
picks up the JPEGs.

## Requirements

Node 18 or newer. No `npm install` — it is one file using only Node built-ins,
deliberately, so there is nothing to break on a hotel connection.
