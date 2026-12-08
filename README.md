# Comment AI

A Chrome (Manifest V3) extension that writes comments and replies in comment boxes on any website, with a
**Bun + Hono** backend that deploys to **Vercel**. It replaces the earlier Nuxt + Nitro + Redis version.

```
comment-ai/
├── backend/            Hono API (Bun runtime on Vercel)
│   ├── src/index.ts    routes, auth, rate limit, cache, history
│   ├── src/lib/ai.ts   Gemini call (free tier, JSON output)
│   ├── src/lib/prompt.ts / schema.ts
│   ├── src/lib/store.ts  Redis via Bun's built-in client (falls back to memory locally)
│   └── vercel.json     { "bunVersion": "1.4.x" }
└── extension/          load unpacked in chrome://extensions
```

## How it works

1. Click into a comment or reply box on any website. A **✨ AI** button appears (or press **Alt+C**). It only appears for boxes that look like comment boxes (placeholder, label or form says comment/reply), and never on email, chat or document sites (Gmail, Outlook, WhatsApp, Slack, Discord, Google Docs, Notion...). Search boxes, contact forms and single-line inputs are skipped.
2. A small panel opens. Pick a tone, optionally add an angle, and click **Write comments**. Only then does the extension read the post around that box (or your selected text), send it to the backend and show exactly 3 options. Opening the panel alone never uses quota.
3. Pick one: **Insert** puts it into the comment box, **Copy** copies it. You can edit a variant before inserting, change tone, add an angle, or regenerate.
4. If the button doesn't show on some site, select the post text, right-click, and choose **Write a comment about this with Comment AI**.
5. The popup has an **On for this site** switch to turn it off per site.

Post images count too: the extension sends up to 2 of the post's main images (not avatars, logos or images in comments; not on YouTube), and the backend downloads them and gives them to Gemini with the text, so comments can react to photos, posters and screenshots. Only public `https` images up to 4 MB are fetched (no private addresses, no redirects, 4 s timeout); if one fails, the comment is written from the text alone. The panel shows "🖼 N images included" when this happens.

Nothing is posted automatically: you always press the site's own Post button.

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | runtime, store type, model |
| GET | `/api/options` | platforms, tones, lengths |
| POST | `/api/generate` | `{ postText, platform?, tone?, length?, language?, instructions?, replyTo?, existingComments?, emojis?, pageUrl?, images? }` → `{ comments: string[], remaining }`. Add `?fresh=1` to skip the 10 min cache. |
| GET | `/api/usage` | today's usage for this key |
| GET | `/api/history` | last 20 generations for this key |

There is no login or access key: the extension sends a random ID per install as `X-User-Id`, required on all `/api/*` calls except options. Each ID gets `DAILY_LIMIT` generations a day (default 50) and each IP address `IP_DAILY_LIMIT` (default 200), so one person can't burn the Gemini quota by faking many IDs. Only a hash of the IP is stored.

### Monitoring dashboard and API

Open `https://<your-app>/dashboard` and enter `ADMIN_KEY`. It shows totals, platforms, users and every request (click a row for the full post, page URL and the comments returned), with filters by user, platform, status and text.


Every `/api/generate` call is logged with the user ID (a random ID per extension install, sent as `X-User-Id`), platform, page URL, post text, the comments returned and the status (`ok`, `cached`, `limited`, `error`). These routes need `Authorization: Bearer <ADMIN_KEY>`:

| Method | Path | Notes |
|---|---|---|
| GET | `/admin/requests` | newest first; filters `userId`, `platform`, `status`, `q` (searches post text and URL), `limit` (max 200), `offset`. Returns `{ items, nextOffset }`. |
| GET | `/admin/requests/:id` | one logged request |
| GET | `/admin/users` | every user with request count and last seen |
| GET | `/admin/stats` | totals by platform and status, plus each Gemini key's cooldown state |

The log keeps the newest `MONITOR_MAX_LOGS` requests (default 2000) and 200 per user.

### Several Gemini keys

Add keys as `GEMINI_API_KEY`, `GEMINI_API_KEY1`, `GEMINI_API_KEY2`... (or comma separated in `GEMINI_API_KEYS`). Keys are used in order: key 1 serves every request until it hits a limit, then key 2 takes over, then key 3. When a key hits its limit (429) it is put on cooldown (Gemini's retry delay for a per-minute limit, or until the midnight Pacific reset for the daily quota) and the next key is tried in the same request, so the user only sees a normal response. Overloaded (5xx) or timed-out keys (12 s) also fall through to the next key.

The dashboard's **Gemini keys** table shows each key's status (available, daily limit reached, per-minute limit, rejected, timed out) and when it comes back, requests served today (Gemini's quota day, midnight to midnight Pacific), limit hits, errors, the last 7 days and the last error. A red banner appears at the top while any key is limited. Set `GEMINI_KEY_DAILY_QUOTA` (e.g. `500`) to also draw a used/limit bar for each key. Free-tier quota is per Google Cloud project, so create each key in a different project. Cooldowns are kept in Redis; without Redis they only last until the server restarts.

## Run locally

```bash
cd backend
bun install
cp .env.example .env      # fill in GEMINI_API_KEY and ADMIN_KEY
bun run dev               # http://localhost:3000
```

Then in Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → pick `extension/`.
The extension calls the URL in `API_URL` at the top of `extension/background.js`. To use a local backend, set it to `http://localhost:3000` and reload the extension.

## Deploy to Vercel

1. Put `backend/` in a Git repo (or deploy the folder directly with the CLI).
2. Create the Vercel project with **Root Directory = `backend`**. Vercel detects Hono from `src/index.ts`, and `vercel.json` sets the Bun runtime.
3. Add Redis: set `REDIS_URL` to any Redis connection URL (`redis://user:pass@host:port`, or `rediss://` for TLS), e.g. from Redis Cloud, Upstash or the Vercel Marketplace (which sets `REDIS_URL` / `KV_URL`; both names work). Bun's built-in Redis client is used, so no extra package.
4. Add environment variables: `GEMINI_API_KEY` (free key from https://aistudio.google.com/apikey), `ADMIN_KEY`, `REDIS_URL`, optionally `GEMINI_API_KEYS`, `DAILY_LIMIT` (default 50 per user per day), `IP_DAILY_LIMIT` (default 200) and `GEMINI_MODEL`.
5. Deploy: `bunx vercel deploy --prod` from `backend/` (or push to Git).
6. Check `https://<your-app>.vercel.app/health`: it should say `"runtime":"bun …"` and `"store":"redis"`.
7. Set `API_URL` in `extension/background.js` and the matching entry in `host_permissions` in `extension/manifest.json` to your production URL (not a per-deployment URL, which is behind Vercel login), then reload the extension.

## Notes

- AI: Google Gemini via `@google/genai`, model `gemini-3.5-flash-lite` by default (override with `GEMINI_MODEL`, e.g. `gemini-3.6-flash`). Free-tier limits are set by Google per project; check them in AI Studio. When Gemini's own limit is hit the API returns 429 "Gemini free-tier limit reached", separate from the app's own `DAILY_LIMIT`.
- Usage only counts successful generations. Identical requests within 10 minutes come from cache and don't count.
- Site layouts change often. If the ✨ AI panel grabs the wrong text, open "Post text sent to AI" in the panel and fix it, or adjust `POST_SELECTORS` in `extension/content.js`. Other people's comments are kept out of the post text (`COMMENT_ITEM_SELECTORS`, `COMMENTS_START`) and sent separately so the AI doesn't repeat them. Comment-box detection words are `COMMENT_WORDS` / `NOT_COMMENT_WORDS`, and blocked sites are `BLOCKED_HOSTS`, in the same file.
