# SyntaxShift // Humanizer

**Free AI text humanizer & rewriter.** Paste or upload up to **2,000 words**, hit one button, wait ~10–60 seconds, and copy a freshly rephrased, natural human-sounding rewrite. No login, no onboarding, no forms asking for your details.

- **Frontend:** 100% static (`index.html` + `styles.css` + `app.js`) — hosts perfectly on GitHub Pages.
- **Backend (optional):** a Cloudflare Worker (`worker.js`) that holds your LLM API key in secrets, injects the humanization system prompt, and returns `{ "rewritten": "..." }`.
- **Demo mode:** until the Worker URL is set, the site runs a local mock rewrite so it works the moment it is deployed.

---

## Features

| Feature | Details |
| --- | --- |
| Zero friction | No accounts, no popups, no personal details — paste → rewrite → copy |
| Word cap | Live counter, `0 / 2,000 words`, turns red and blocks submission over the limit |
| File upload | `.txt` and `.md` via `FileReader`, loaded straight into the input box |
| Three modes | `Natural Human Flow` (default), `Academic Rewrite`, `Concise & Direct` |
| Feedback | Elapsed timer (`Done in 14.2s`), live status line, loading spinner |
| Copy | One-click `navigator.clipboard` copy with a legacy fallback + `Copied!` state |
| Security | The LLM key lives only in Worker secrets — nothing private in the repo |

---

## Quick start (GitHub Pages)

1. Push this repository to GitHub (it already is one).
2. On the repo, open **Settings → Pages**.
3. Under **Build and deployment**, set:
   - **Source:** `Deploy from a branch`
   - **Branch:** `main` / **Folder:** `/ (root)`
4. Click **Save**. Your site goes live at `https://<your-username>.github.io/<repo>/` within a minute.

No build step is required — everything is plain HTML/CSS/JS.

---

## Deploy the Cloudflare Worker (live AI rewrites)

The frontend talks to a Worker so the LLM API key never reaches the browser. Any OpenAI-compatible endpoint works (OpenAI, OpenRouter, DeepSeek, Groq, Together, Ollama, …).

### 1. Install Wrangler

```bash
npm install -g wrangler   # or: npx wrangler ...
wrangler --version
```

### 2. Log in to Cloudflare

```bash
wrangler login
```

### 3. Deploy the Worker

```bash
wrangler deploy
```

`wrangler.toml` already points at `worker.js`, so the first deploy creates a Worker named `syntaxshift-worker` at `https://syntaxshift-worker.<your-subdomain>.workers.dev`.

### 4. Store your API key as a secret

```bash
wrangler secret put LLM_API_KEY
```

Type your key when prompted. It is encrypted and never visible in the repo, the frontend, or the Worker source.

**Prefer the browser?** In the Cloudflare dashboard: Workers & Pages → `syntaxshift-worker` → Settings → Variables → Add variable:

1. Keep **Production** selected.
2. Name it exactly `LLM_API_KEY`.
3. Paste your key as the value.
4. Tick the **Encrypt / Secret** checkbox on the row so it is stored encrypted.

Optional overrides (also secrets, not committed):

```bash
wrangler secret put LLM_BASE_URL   # e.g. https://openrouter.ai/api/v1   (default: https://api.openai.com/v1)
wrangler secret put LLM_MODEL      # e.g. anthropic/claude-3.5-sonnet   (default: gpt-4o-mini)
```

### 5. Point the frontend at the Worker

Open **`app.js`** and replace the placeholder:

```js
const API_ENDPOINT = "https://YOUR-WORKER-NAME.workers.dev/rewrite";
```

with your real URL:

```js
const API_ENDPOINT = "https://syntaxshift-worker.<your-subdomain>.workers.dev/rewrite";
```

Commit and push — GitHub Pages redeploys automatically. The yellow **Demo mode** badge disappears and real AI rewrites are live.

---

## Free-tier options (no card required)

There is no genuinely **unlimited** hosted LLM API — every provider rate-limits free usage to stop abuse. The closest options, all of which work with `worker.js` via `LLM_BASE_URL` / `LLM_MODEL`:

| Provider | Free tier | Wire-up values |
| --- | --- | --- |
| **Google Gemini** | Generous free tier, no expiry, no card | `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`<br>`LLM_MODEL=gemini-2.0-flash` (check the current id in AI Studio) |
| **Groq** | Free tier with per-minute caps | `LLM_BASE_URL=https://api.groq.com/openai/v1`<br>`LLM_MODEL=llama-3.3-70b-versatile` |
| **OpenRouter** | Select `:free` models, rate-limited | `LLM_BASE_URL=https://openrouter.ai/api/v1`<br>`LLM_MODEL=<model-id>:free` |

The Gemini endpoint above is its OpenAI-compatible `/chat/completions` surface, so no code changes are needed — just add the two variables as secrets.

**Truly unlimited = your own hardware.** A local model (Ollama, LM Studio) is free forever, but a Cloudflare Worker cannot reach `localhost`, so that only works if you self-host the Worker or publicly expose your machine — not recommended for a simple Pages site.

---

## API contract

`POST /rewrite`

```json
{
  "text": "The text to rewrite…",
  "mode": "natural"
}
```

`mode` must be one of `natural`, `academic`, `concise` (invalid values fall back to `natural`).

Success (`200`):

```json
{ "rewritten": "The rewritten text…" }
```

Errors (all JSON, CORS-enabled):

| Status | Meaning |
| --- | --- |
| `400` | Invalid JSON, empty text, or more than 2,000 words |
| `405` | Method other than `POST` / `OPTIONS` |
| `429` | Upstream LLM rate limit — retry shortly |
| `500` | `LLM_API_KEY` secret missing |
| `502` | Upstream LLM error / timeout / empty response |

`OPTIONS` returns a `204` preflight with CORS headers allowing GitHub Pages origins (`https://<user>.github.io`), Cloudflare Pages previews, and localhost.

---

## Project structure

```
├── index.html        # Semantic markup: navbar, hero, editor grid, footer
├── styles.css        # Dark terminal theme, emerald ASCII grid, responsive
├── app.js            # Word counter, upload, timer, clipboard, API, demo mode
├── worker.js         # Cloudflare Worker: CORS + validation + LLM proxy
├── wrangler.toml     # Worker deploy config
├── package.json      # ESM project metadata + wrangler scripts
├── assets/
│   └── avatar.png    # Optional hero avatar (a terminal icon shows if missing)
└── README.md
```

---

## How it works

1. `app.js` counts words on every keystroke and blocks submission at `0` or `> 2,000`.
2. On submit it POSTs `{ text, mode }` to `API_ENDPOINT` and starts a timer.
3. `worker.js` validates the payload, injects the system prompt (output-only, banned filler phrases, varied rhythm, mode matching, paragraph preservation), and calls the LLM.
4. The rewritten text lands in the read-only output box; **Copy to Clipboard** uses `navigator.clipboard.writeText()` with a `document.execCommand` fallback.

---

## Security notes

- **Never** commit an API key. The only place a key belongs is `wrangler secret put LLM_API_KEY`.
- The Worker echoes the request `Origin` only for known static-hosting origins; it sends no credentials, so the fallback is `*`.
- Keep the 2,000-word cap — it bounds upstream cost per request.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| Yellow **Demo mode** badge | `API_ENDPOINT` in `app.js` still contains `YOUR-WORKER-NAME` — paste your Worker URL |
| `LLM_API_KEY is not configured` | Run `wrangler secret put LLM_API_KEY`, then retry |
| `Network error` in the UI | Worker not deployed yet, or the URL in `app.js` is wrong |
| CORS error in dev | Serve the frontend over `http://localhost` (allowed origin) or deploy to GitHub Pages |
| `Rate limit reached` | Upstream 429 — wait a few seconds and retry |
| Copy does nothing | Non-secure context (e.g. `file://`) — the legacy fallback handles most cases; serve over HTTPS |

---

## License

MIT — free to use, modify, and host.
