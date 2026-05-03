import { Router, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { eq } from "drizzle-orm";
import { createHash, randomBytes } from "crypto";
import { Resvg } from "@resvg/resvg-js";
import {
  db,
  sharedReceiptsTable,
  sharedReceiptPayloadSchema,
  type SharedReceiptPayload,
} from "@workspace/db";

const router: IRouter = Router();

const shareLimiter = rateLimit({
  windowMs: 60_000,
  max: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many shares — slow down." },
});

const SLUG_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function mintSlug(): string {
  const buf = randomBytes(8);
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    out += SLUG_ALPHABET[buf[i] % SLUG_ALPHABET.length];
  }
  return out;
}

function hashIp(ip: string | undefined): string | null {
  if (!ip) return null;
  return createHash("sha256").update(ip).digest("hex").slice(0, 16);
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtMoney(n: number, c: string): string {
  const sym = c === "USD" ? "$" : c === "EUR" ? "€" : c === "GBP" ? "£" : "$";
  return `${sym}${Math.round(n).toLocaleString("en-AU")}`;
}

function isHttpUrl(s: string | undefined | null): s is string {
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

router.post("/receipts", shareLimiter, async (req, res) => {
  const parsed = sharedReceiptPayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid receipt payload" });
    return;
  }
  const payload: SharedReceiptPayload = parsed.data;

  // Try a few times in the unlikely case of slug collision.
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = mintSlug();
    try {
      await db.insert(sharedReceiptsTable).values({
        slug,
        payload,
        currency: payload.currency,
        subtotal: payload.subtotal,
        itemCount: payload.items.length,
        narrative: payload.narrative,
        userAgent: (req.get("user-agent") ?? "").slice(0, 200) || null,
        ipHash: hashIp(req.ip),
      });
      res.status(201).json({ slug });
      return;
    } catch (err) {
      lastErr = err;
      // Retry on PK collision; bail on anything else.
      const msg = String((err as { message?: string })?.message ?? "");
      if (!/duplicate key|unique constraint/i.test(msg)) break;
    }
  }
  req.log.error({ err: lastErr }, "Failed to persist shared receipt");
  res.status(500).json({ error: "Failed to share receipt" });
});

router.get("/receipts/:slug", async (req, res) => {
  const slug = String(req.params.slug ?? "").toLowerCase();
  if (!/^[a-z0-9]{4,32}$/.test(slug)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const rows = await db
    .select()
    .from(sharedReceiptsTable)
    .where(eq(sharedReceiptsTable.slug, slug))
    .limit(1);
  const row = rows[0];
  if (!row) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const payload = row.payload as SharedReceiptPayload;
  // Slugs are immutable once minted, so cache aggressively.
  res.set("Cache-Control", "public, max-age=86400, s-maxage=604800, immutable");
  res.json({
    slug: row.slug,
    items: payload.items,
    subtotal: payload.subtotal,
    remainder: payload.remainder,
    currency: payload.currency,
    narrative: payload.narrative,
    createdAt: row.createdAt.toISOString(),
  });
});

// Build the editorial 1200×630 OG card as SVG. Used both directly
// (/og.svg) and as the input to the rasteriser (/og.png).
function buildOgSvg(payload: SharedReceiptPayload): string {
  const top = payload.items.slice(0, 3);
  const rowsSvg = top
    .map((it, i) => {
      const y = 280 + i * 64;
      const title = it.title.length > 38 ? it.title.slice(0, 37) + "…" : it.title;
      return `
        <text x="120" y="${y}" font-family="Georgia, serif" font-size="32" fill="#1A1814">${esc(title)}</text>
        <text x="1080" y="${y}" font-family="Georgia, serif" font-size="32" fill="#1A1814" text-anchor="end">${esc(fmtMoney(it.price, it.currency))}</text>
      `;
    })
    .join("");

  const moreLine =
    payload.items.length > 3
      ? `<text x="120" y="${280 + 3 * 64}" font-family="sans-serif" font-size="20" fill="#8A8478" letter-spacing="2">+ ${payload.items.length - 3} MORE</text>`
      : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#F4F1EB"/>
  <rect x="80" y="80" width="1040" height="470" fill="#FBF8F1" stroke="#1A1814" stroke-opacity="0.08"/>
  <text x="120" y="140" font-family="sans-serif" font-size="18" fill="#8A8478" letter-spacing="3">SPLURGE — A RECORD OF GOOD DECISIONS</text>
  <line x1="120" y1="200" x2="1080" y2="200" stroke="#1A1814" stroke-opacity="0.18" stroke-dasharray="4 4"/>
  ${rowsSvg}
  ${moreLine}
  <line x1="120" y1="${280 + Math.max(top.length, 3) * 64 + 16}" x2="1080" y2="${280 + Math.max(top.length, 3) * 64 + 16}" stroke="#1A1814" stroke-opacity="0.18" stroke-dasharray="4 4"/>
  <text x="120" y="540" font-family="sans-serif" font-size="18" fill="#8A8478" letter-spacing="3">SUBTOTAL</text>
  <text x="1080" y="540" font-family="Georgia, serif" font-size="44" fill="#1A1814" text-anchor="end">${esc(fmtMoney(payload.subtotal, payload.currency))}</text>
  <g transform="translate(900 480) rotate(-8)">
    <rect x="-10" y="-30" width="220" height="56" fill="none" stroke="#D9412E" stroke-width="3"/>
    <text x="100" y="6" font-family="Georgia, serif" font-style="italic" font-size="32" fill="#D9412E" text-anchor="middle" letter-spacing="2">WELL SPENT</text>
  </g>
</svg>`;
}

async function loadPayload(slug: string) {
  const rows = await db
    .select()
    .from(sharedReceiptsTable)
    .where(eq(sharedReceiptsTable.slug, slug))
    .limit(1);
  return rows[0] ?? null;
}

router.get("/receipts/:slug/og.svg", async (req, res) => {
  const slug = String(req.params.slug ?? "").toLowerCase();
  if (!/^[a-z0-9]{4,32}$/.test(slug)) {
    res.status(404).end();
    return;
  }
  const row = await loadPayload(slug);
  if (!row) {
    res.status(404).end();
    return;
  }
  const svg = buildOgSvg(row.payload as SharedReceiptPayload);
  res.set("Content-Type", "image/svg+xml; charset=utf-8");
  res.set("Cache-Control", "public, max-age=86400, s-maxage=604800, immutable");
  res.send(svg);
});

// Rasterised 1200×630 PNG for Twitter/X, which doesn't honour SVG og:image.
router.get("/receipts/:slug/og.png", async (req, res) => {
  const slug = String(req.params.slug ?? "").toLowerCase();
  if (!/^[a-z0-9]{4,32}$/.test(slug)) {
    res.status(404).end();
    return;
  }
  const row = await loadPayload(slug);
  if (!row) {
    res.status(404).end();
    return;
  }
  try {
    const svg = buildOgSvg(row.payload as SharedReceiptPayload);
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: 1200 },
      font: {
        loadSystemFonts: true,
        defaultFontFamily: "DejaVu Sans",
        serifFamily: "DejaVu Serif",
        sansSerifFamily: "DejaVu Sans",
      },
    });
    const png = resvg.render().asPng();
    res.set("Content-Type", "image/png");
    res.set("Cache-Control", "public, max-age=86400, s-maxage=604800, immutable");
    res.send(png);
  } catch (err) {
    req.log.error({ err }, "Failed to render PNG OG card");
    res.status(500).end();
  }
});

// ----------------------------------------------------------------------------
// Server-rendered HTML for /r/:slug.
//
// Mounted at the bare /r prefix (not /api) — the api-server's artifact.toml
// claims both /api and /r so this handler receives the request *before* the
// React SPA does. That gives us crawler-friendly per-slug og:* meta tags in
// the initial HTML (SPA route mutations only fire after JS executes, which
// most social unfurlers do not run).
// ----------------------------------------------------------------------------
function renderSharedHtml(opts: {
  slug: string;
  origin: string;
  payload: SharedReceiptPayload;
  createdAt: Date;
}): string {
  const { slug, origin, payload, createdAt } = opts;
  const ogUrl = `${origin}/api/receipts/${slug}/og.png`;
  const shareUrl = `${origin}/r/${slug}`;
  const title = "A receipt for a day worth keeping";
  const description = `${payload.items.length} items · ${fmtMoney(
    payload.subtotal,
    payload.currency,
  )} · composed on SPLURGE.`;

  const dateLabel = createdAt.toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const itemRows = payload.items
    .map((it) => {
      const titleHtml = isHttpUrl(it.externalUrl)
        ? `<a href="${esc(it.externalUrl!)}" target="_blank" rel="noopener noreferrer nofollow">${esc(it.title)}</a>`
        : esc(it.title);
      return `
        <div class="row">
          <span class="row-title">${titleHtml}</span>
          <span class="row-leader"></span>
          <span class="row-price">${esc(fmtMoney(it.price, it.currency))}</span>
        </div>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${esc(title)} — SPLURGE</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="description" content="${esc(description)}" />
  <meta name="robots" content="index,follow" />
  <link rel="canonical" href="${esc(shareUrl)}" />

  <meta property="og:type" content="website" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:url" content="${esc(shareUrl)}" />
  <meta property="og:image" content="${esc(ogUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:site_name" content="SPLURGE" />

  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${esc(ogUrl)}" />

  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,wght@0,400;0,500;1,400;1,500&family=Inter:wght@400;500&display=swap" rel="stylesheet" />

  <style>
    :root {
      --paper: #F4F1EB;
      --card: #FBF8F1;
      --ink: #1A1814;
      --mute: #8A8478;
      --rule: rgba(26, 24, 20, 0.18);
      --accent: #D9412E;
    }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; }
    body {
      background: var(--paper);
      color: var(--ink);
      font-family: "Inter", system-ui, -apple-system, sans-serif;
      min-height: 100vh;
      -webkit-font-smoothing: antialiased;
    }
    .eyebrow {
      font-family: "Inter", sans-serif;
      font-size: 11px;
      letter-spacing: 0.18em;
      text-transform: uppercase;
      color: var(--ink);
    }
    .eyebrow.mute { color: var(--mute); }
    .eyebrow.accent { color: var(--accent); text-decoration: none; }
    .eyebrow.accent:hover { color: var(--ink); }
    .serif { font-family: "Fraunces", Georgia, serif; }
    .serif-it { font-family: "Fraunces", Georgia, serif; font-style: italic; }
    .num { font-variant-numeric: tabular-nums; }

    header {
      padding: 24px;
      display: flex; align-items: center; justify-content: space-between;
    }

    .stage {
      display: flex; justify-content: center;
      padding: 32px 16px 24px;
    }
    .card {
      width: 100%; max-width: 560px;
      background: var(--card);
      padding: 48px 32px;
      box-shadow: 0 1px 2px rgba(26,24,20,0.04), 0 24px 60px rgba(26,24,20,0.10);
      position: relative;
    }
    @media (min-width: 480px) { .card { padding: 48px 48px; } }

    .card-header { text-align: center; margin-bottom: 4px; }
    .card-date { text-align: center; color: var(--mute); font-size: 12px; margin-bottom: 40px; }

    .rule {
      border: none;
      border-top: 1px dashed var(--rule);
      margin: 0 0 24px;
    }

    .row {
      display: flex; align-items: baseline;
      gap: 8px;
      margin-bottom: 12px;
      font-size: 14px;
    }
    .row-title {
      font-family: "Fraunces", Georgia, serif;
      font-size: 18px;
      line-height: 1.2;
      max-width: 70%;
    }
    .row-title a {
      color: var(--ink);
      text-decoration: none;
      transition: color 0.2s;
    }
    .row-title a:hover {
      color: var(--accent);
      text-decoration: underline;
      text-underline-offset: 4px;
    }
    .row-leader {
      flex: 1 1 auto;
      border-bottom: 1px dotted var(--rule);
      transform: translateY(-3px);
    }
    .row-price {
      font-family: "Fraunces", Georgia, serif;
      font-size: 18px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .totals { margin-top: 16px; }
    .total-row {
      display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px;
    }
    .total-row .leader { flex: 1 1 auto; border-bottom: 1px dotted var(--rule); transform: translateY(-3px); }
    .total-amount { font-family: "Fraunces", Georgia, serif; font-size: 22px; font-variant-numeric: tabular-nums; }
    .total-amount.mute { color: var(--mute); }

    .narrative {
      font-family: "Fraunces", Georgia, serif; font-style: italic;
      font-size: 19px; line-height: 1.4;
      color: rgba(26,24,20,0.85);
      text-align: center;
      margin: 32px 0 48px;
    }

    .stamp-wrap { display: flex; justify-content: center; margin-top: 16px; }
    .stamp {
      border: 3px solid var(--accent);
      color: var(--accent);
      font-family: "Fraunces", Georgia, serif;
      font-style: italic;
      font-size: 28px;
      letter-spacing: 0.06em;
      padding: 4px 24px;
      transform: rotate(-8deg);
      user-select: none;
    }

    .footer-meta {
      text-align: center;
      margin-top: 40px;
      color: var(--mute);
    }

    .cta-wrap {
      display: flex; justify-content: center;
      padding: 16px 24px 56px;
    }
    .cta {
      font-family: "Fraunces", Georgia, serif;
      font-style: italic;
      font-size: 18px;
      color: var(--ink);
      text-decoration: none;
      border-bottom: 1px solid var(--ink);
      padding-bottom: 2px;
      transition: color 0.3s, border-color 0.3s;
    }
    .cta:hover { color: var(--accent); border-color: var(--accent); }

    .empty { padding: 96px 24px; text-align: center; }
  </style>
</head>
<body>
  <header>
    <div class="eyebrow mute">SHARED RECEIPT</div>
    <div class="eyebrow">SPLURGE</div>
    <a class="eyebrow accent" href="/">Make your own →</a>
  </header>

  <main class="stage">
    <article class="card" data-slug="${esc(slug)}">
      <div class="card-header">
        <div class="eyebrow">SPLURGE — A RECORD OF GOOD DECISIONS</div>
      </div>
      <div class="card-date num">${esc(dateLabel)}</div>

      <hr class="rule" />

      <div class="items">${itemRows}</div>

      <hr class="rule" />

      <div class="totals">
        <div class="total-row">
          <span class="eyebrow">Subtotal</span>
          <span class="leader"></span>
          <span class="total-amount">${esc(fmtMoney(payload.subtotal, payload.currency))}</span>
        </div>
        <div class="total-row">
          <span class="eyebrow">Remainder</span>
          <span class="leader"></span>
          <span class="total-amount mute">${esc(fmtMoney(payload.remainder, payload.currency))}</span>
        </div>
      </div>

      <hr class="rule" style="margin-top: 24px;" />

      <p class="narrative">“${esc(payload.narrative)}”</p>

      <div class="stamp-wrap">
        <div class="stamp">WELL SPENT</div>
      </div>

      <div class="footer-meta eyebrow num">
        ${payload.items.length} ITEMS · COMPOSED BY SPLURGE
      </div>
    </article>
  </main>

  <div class="cta-wrap">
    <a class="cta" href="/">Compose a receipt of your own</a>
  </div>
</body>
</html>`;
}

function renderNotFoundHtml(origin: string): string {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8" />
<title>Receipt not found — SPLURGE</title>
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex" />
<link rel="canonical" href="${esc(origin)}/" />
<style>
  body { background: #F4F1EB; color: #1A1814; font-family: system-ui, sans-serif;
         min-height: 100vh; display: flex; flex-direction: column; align-items: center;
         justify-content: center; padding: 24px; margin: 0; }
  .eyebrow { font-size: 11px; letter-spacing: 0.18em; text-transform: uppercase; color: #8A8478; margin-bottom: 24px; }
  h1 { font-family: Georgia, serif; font-size: 34px; line-height: 1.05; text-align: center; margin: 0 0 24px; font-weight: 400; }
  a { font-family: Georgia, serif; font-style: italic; font-size: 18px; color: #1A1814; text-decoration: none; border-bottom: 1px solid currentColor; }
  a:hover { color: #D9412E; }
</style>
</head><body>
<div class="eyebrow">— Not found —</div>
<h1>This receipt has slipped away.</h1>
<a href="/">Make your own →</a>
</body></html>`;
}

export const sharedPageRouter: IRouter = Router();

sharedPageRouter.get("/r/:slug", async (req, res) => {
  const slug = String(req.params.slug ?? "").toLowerCase();
  // Use the externally-visible origin so og:image URLs absolute-resolve
  // from the proxy host, not from the local API port.
  const proto = (req.get("x-forwarded-proto") ?? req.protocol ?? "https").split(",")[0].trim();
  const host = (req.get("x-forwarded-host") ?? req.get("host") ?? "").split(",")[0].trim();
  const origin = host ? `${proto}://${host}` : "";

  if (!/^[a-z0-9]{4,32}$/.test(slug)) {
    res.status(404).type("html").send(renderNotFoundHtml(origin));
    return;
  }
  const row = await loadPayload(slug);
  if (!row) {
    res.status(404).type("html").send(renderNotFoundHtml(origin));
    return;
  }
  const html = renderSharedHtml({
    slug,
    origin,
    payload: row.payload as SharedReceiptPayload,
    createdAt: row.createdAt,
  });
  // Public, anonymous, immutable per slug — let the CDN hold it for a week.
  res.set("Cache-Control", "public, max-age=3600, s-maxage=604800");
  res.type("html").send(html);
});

export default router;
