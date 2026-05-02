# SPLURGE

A Tinder-style swipe app that inverts shopping. The user enters a budget, picks a vibe via 5 mood-board swipes, swipes through curated holidays / shopping / experiences / cars within their means, then hits "Spend It" to get an Anthropic-optimized bundle as a printable receipt.

## Aesthetic

Editorial / private members' club. Paper `#F4F1EB`, ink `#1A1814`, accent red `#D9412E`, mute `#8A8478`. Fraunces (300 + italic) for display, Inter (400/500) for body. Tabular numerals everywhere. No emojis, no tooltips, no onboarding text — the screen explains itself.

## Architecture

- `artifacts/splurge` — React + Vite frontend (port 22073, base `/`). Uses wouter, framer-motion, zustand (persisted), html-to-image, generated React Query hooks.
- `artifacts/api-server` — Express server at `/api`. Routes: `GET /healthz`, `GET /calibration`, `POST /stack`, `POST /spend`.
- `lib/db` — Drizzle schema. Single table `items` (category, title, description, price, currency, location, scope, imageUrl, vibeVector jsonb).
- `lib/api-spec` — OpenAPI source of truth. Run `pnpm --filter @workspace/api-spec run codegen` after edits.
- `lib/api-client-react`, `lib/api-zod` — Generated.
- `lib/integrations-anthropic-ai` — Anthropic SDK wrapper using Replit AI integration env (`AI_INTEGRATIONS_ANTHROPIC_BASE_URL` / `_API_KEY`). Model used: `claude-sonnet-4-6`.
- `scripts/src/seed-items.ts` — Seed 41 curated items. Run `pnpm --filter @workspace/scripts run seed`.

## Algorithms

- **Stack ranking** (`/stack`): cosine similarity between user's averaged calibration vibe and each item's vibeVector, blended 0.7 with a price-fit score (0.3) that prefers items in 15–40% of budget. Excludes already-seen items, filters by scope and category seed, then category-interleaves results so the deck never feels samey.
- **Spend composition** (`/spend`): sends the right-swiped items + budget to Claude with a strict JSON contract; falls back to greedy knapsack if Anthropic fails or returns invalid output. Always returns a narrative.

## Frontend pages

- `/` Threshold — budget input, scope toggle, category seed, "Begin →".
- `/calibration` — 5 full-bleed mood images, swipe right (yes) accumulates that image's vibe vector into the user's profile.
- `/stack` — single card with drag physics (rotation up to 18°, accent-red glow on yes, desaturate on no, drag-up flips for "why it matched"). Footer ledger shows `X kept · $committed of $budget`.
- `/spend` — black transition screen: "Composing your day."
- `/receipt` — paper receipt with dotted-leader line items, Subtotal / Remainder, AI narrative in italic Fraunces, accent-red rotated "WELL SPENT" stamp. "Save as image" exports a 2x PNG via html-to-image (waits for `document.fonts.ready` and double-renders for clean fonts).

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
