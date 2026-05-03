# SPLURGE

A Tinder-style swipe app that inverts shopping. The user enters a budget, picks a vibe via 5 mood-board swipes, swipes through curated holidays / shopping / experiences / cars within their means, then hits "Spend It" to get an Anthropic-optimized bundle as a printable receipt.

## Aesthetic

Editorial / private members' club. Paper `#F4F1EB`, ink `#1A1814`, accent red `#D9412E`, mute `#8A8478`. Fraunces (300 + italic) for display, Inter (400/500) for body. Tabular numerals everywhere. No emojis, no tooltips, no onboarding text — the screen explains itself.

## Architecture

- `artifacts/splurge` — React + Vite frontend (port 22073, base `/`). Uses wouter, framer-motion, zustand (persisted), html-to-image, generated React Query hooks.
- `artifacts/api-server` — Express server. Owns paths `/api` and `/r`. API routes: `GET /healthz`, `GET /calibration`, `POST /stack`, `POST /spend`, `POST /concierge/compose`, `POST /discounts`, `POST /receipts`, `GET /receipts/:slug`, `GET /receipts/:slug/og.svg`, `GET /receipts/:slug/og.png`. Server-rendered HTML route: `GET /r/:slug`.
- `lib/db` — Drizzle schema. Tables: `items` (category, title, description, price, currency, location, scope, imageUrl, vibeVector jsonb) and `shared_receipts` (slug PK, payload jsonb, currency, subtotal, item_count, narrative, ipHash, userAgent, createdAt).
- `lib/api-spec` — OpenAPI source of truth. Run `pnpm --filter @workspace/api-spec run codegen` after edits.
- `lib/api-client-react`, `lib/api-zod` — Generated.
- `lib/integrations-anthropic-ai` — Anthropic SDK wrapper using Replit AI integration env (`AI_INTEGRATIONS_ANTHROPIC_BASE_URL` / `_API_KEY`). Model used: `claude-sonnet-4-6`.
- `scripts/src/seed-items.ts` — Seed 41 curated items. Run `pnpm --filter @workspace/scripts run seed`.
- `scripts/src/verify-images.ts` — Image-verifier CLI. Calls `POST /api/admin/verify-catalog` (bearer-auth via `REFRESH_SECRET`), merges results into `artifacts/api-server/src/lib/discounts/sources/verified-images.json`. Run `pnpm --filter @workspace/scripts run verify-images [id1,id2,...]`.

## Image verification agent

`artifacts/api-server/src/lib/image-verifier/` — vision-based catalog image guard. Each curated item's hand-picked `imageUrl` is checked against the merchant's own page: extracts og:image / twitter:image / JSON-LD image / `<link rel=image_src>` / hero `<img>` tags (and falls back to the merchant origin homepage), then asks Claude vision (`claude-sonnet-4-6` via the Replit Anthropic proxy, base64-only — the proxy rejects URL image sources) whether each candidate plausibly depicts the catalog row. First match wins → overlay records the merchant URL ("replaced"). If the current image already matches, "kept". If nothing matches, "rejected" with a human-readable reason; the overlay records `imageUrl: ""` so the frontend renders the typographic placeholder instead of a broken/wrong image. Notable details: HTML is parsed even on non-2xx (MONA serves 404 with a valid og:image); `Accept` header omits `avif` because Anthropic vision only supports jpeg/png/gif/webp; a same-origin `Referer` keeps Unsplash from serving HTML error pages. Admin endpoints `POST /api/admin/verify-image/:id` and `POST /api/admin/verify-catalog?ids=…` are bearer-auth gated by `REFRESH_SECRET`. Overlay applied at module load in `discounts/sources/curated.ts` via `applyOverlay()` and exposed through `getCuratedItems()`. Discounts page (`Discounts.tsx`) and Stack page both fall back to the same editorial typographic placeholder when `imageUrl` is empty or the `<img>` errors.

## Algorithms

- **Stack ranking** (`/stack`): cosine similarity between user's averaged calibration vibe and each item's vibeVector, blended 0.7 with a price-fit score (0.3) that prefers items in 15–40% of budget. Excludes already-seen items, filters by scope and category seed, then category-interleaves results so the deck never feels samey.
- **Spend composition** (`/spend`): sends the right-swiped items + budget to Claude with a strict JSON contract; falls back to greedy knapsack if Anthropic fails or returns invalid output. Always returns a narrative.

## Frontend pages

- `/` Threshold — budget input, scope toggle, category seed, "Begin →".
- `/calibration` — 5 full-bleed mood images, swipe right (yes) accumulates that image's vibe vector into the user's profile.
- `/stack` — single card with drag physics (rotation up to 18°, accent-red glow on yes, desaturate on no, drag-up flips for "why it matched"). Footer ledger shows `X kept · $committed of $budget`.
- `/spend` — black transition screen: "Composing your day."
- `/receipt` — paper receipt with dotted-leader line items, Subtotal / Remainder, AI narrative in italic Fraunces, accent-red rotated "WELL SPENT" stamp. Items reveal in a printer-style sequential animation (~90ms stagger; dotted leader scales in, stamp lands last with rotation overshoot). "Save as image" exports a 2x PNG via html-to-image (waits for `document.fonts.ready` and double-renders for clean fonts). "Share →" persists the receipt to `/api/receipts`, copies `/r/:slug` to clipboard.
- `/r/:slug` — **server-rendered by api-server** (not the SPA). Self-contained editorial HTML page (inline CSS, Google Fonts) with per-slug `og:*` and `twitter:*` meta tags in the initial response so social-media crawlers (which don't execute JS) get the right unfurl. The api-server's `artifact.toml` claims both `/api` and `/r` so the proxy routes /r/* to it before falling through to the SPA.

  **ADR (intentional):** the public share page is *not* the SPA `<ReceiptView />` mounted at a `/r/:slug` route. We chose SSR HTML over component reuse because (a) Twitter/X, iMessage, Slack, LinkedIn previews never execute JS, so og/twitter meta must exist in the initial response; (b) it removes a second client-side fetch + `react-query` cache + auth/token surface from a fully public, anonymous read; (c) the SSR template is ~150 lines of inline CSS and is intentionally allowed to drift from the in-app `ReceiptView` look (no swipe controls, no Save/Share/Begin-again buttons). If the two ever need to share more, lift presentation primitives into a tiny shared lib rather than mounting the React tree on the share page.

## Sound design

**ADR (intentional):** the original sketch called for a single lazy `AudioContext` decoded into shared `AudioBuffer`s. We deliberately ship a pooled `HTMLAudioElement` engine instead because (a) the cues are short MP3s, not procedural audio, so we get nothing from `AudioContext`'s graph; (b) `<audio>` decoding is browser-managed and free; (c) a 3-element pool per cue handles the printer-row stagger (90ms) without allocations and without holding an `AudioContext` open after the share page is closed; (d) autoplay-policy gating (silent on `/r/:slug` until interaction) is identical between the two approaches because we just swallow the `.play()` rejection.

`artifacts/splurge/src/lib/sound.ts` exposes `useSound()` and `playSound(name)` for `swipe | commit | print`. Three royalty-free MP3s live in `artifacts/splurge/public/sounds/` (`swipe.mp3`, `commit.mp3`, `print-row.mp3`) — generated in-house with `ffmpeg` (band-passed white-noise envelopes for swipe/print, low-frequency thump for commit), so there's no licensing concern. Each cue has a small pre-decoded `HTMLAudioElement` pool (`POOL_SIZE = 3`) for rapid overlap (the printer-row stagger fires every 90ms). Preference persisted to `localStorage` key `splurge-sound` (default on). Auto-mutes when the system reports `prefers-reduced-motion: reduce`. Browser autoplay policy is respected — `.play()` rejections are swallowed, so the public `/r/:slug` page is silent until the visitor interacts. The `<SoundToggle />` mute button is in the eyebrow row of `/stack`, `/discounts`, `/concierge`, and `/receipt`.

## OG / share unfurls

Two endpoints share one SVG template (`buildOgSvg`):

- `/api/receipts/:slug/og.svg` — hand-built 1200×630 SVG (subtotal, top three items, "WELL SPENT" stamp).
- `/api/receipts/:slug/og.png` — same SVG rasterised through `@resvg/resvg-js` into a 1200×630 PNG. **PNG is canonical for `og:image` / `twitter:image`** so Twitter/X (which silently rejects SVG) renders the card. SVG is kept for any consumer that prefers vector.

## Public-share security

POST `/api/receipts` payload is Zod-validated (`sharedReceiptPayloadSchema` in `lib/db/src/schema/shared-receipts.ts`); `externalUrl` is constrained to syntactically valid `http(s)` URLs to keep `javascript:`/`data:` schemes out of the anchor tags rendered on the public `/r/:slug` page. All HTML sinks in the server-rendered page go through an `esc()` helper. POST is rate-limited at 20/min/IP, with the requesting IP hashed (sha-256, first 16 hex chars) for abuse logging only.

## State

`useStore` (zustand + persist) keeps `budget`, `scope`, `category`, `vibe` (sum), `vibeCount`, `rightSwiped[]`, and `receipt`. `reset()` is called on Threshold mount and "Begin again".

## Reliability

- Stack refill uses a `reqSeqRef` token + `seenIdsRef` Set to prevent stale responses overwriting a fresher fetch and to dedupe items across refills.
- Calibration shows an explicit error state with retry on fetch failure.
- Spend shows "A moment of static." with retry / back-to-stack on AI failure.
- Receipt save shows Saving… / Saved ✓ / Try again → status.

## Commands

- `pnpm install --no-frozen-lockfile` — install workspace.
- `pnpm --filter @workspace/api-spec run codegen` — regen client + zod after openapi.yaml edits.
- `pnpm --filter @workspace/db run push` — push Drizzle schema.
- `pnpm --filter @workspace/scripts run seed` — seed items.
- `pnpm run typecheck` — full repo typecheck.

Workflows are managed by Replit; never run `pnpm dev` at root.
