import { Router, type IRouter } from "express";
import rateLimit from "express-rate-limit";
import { eq } from "drizzle-orm";
import { createHash, randomBytes } from "crypto";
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
  res.set("Cache-Control", "public, max-age=60, s-maxage=300");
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

// OG card as SVG. SVG og:image is rendered by iMessage, Slack, Discord,
// and LinkedIn; Twitter falls back to a plain link card. We accept that
// trade-off rather than pulling in a headless rasteriser just for an
// editorial unfurl image.
router.get("/receipts/:slug/og.svg", async (req, res) => {
  const slug = String(req.params.slug ?? "").toLowerCase();
  if (!/^[a-z0-9]{4,32}$/.test(slug)) {
    res.status(404).end();
    return;
  }
  const rows = await db
    .select()
    .from(sharedReceiptsTable)
    .where(eq(sharedReceiptsTable.slug, slug))
    .limit(1);
  const row = rows[0];
  if (!row) {
    res.status(404).end();
    return;
  }
  const payload = row.payload as SharedReceiptPayload;
  const top = payload.items.slice(0, 3);
  const fmt = (n: number, c: string) => {
    const sym = c === "USD" ? "$" : c === "EUR" ? "€" : c === "GBP" ? "£" : "$";
    return `${sym}${Math.round(n).toLocaleString("en-AU")}`;
  };
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const rowsSvg = top
    .map((it, i) => {
      const y = 280 + i * 64;
      return `
        <text x="120" y="${y}" font-family="Georgia, serif" font-size="32" fill="#1A1814">${esc(
          it.title.length > 38 ? it.title.slice(0, 37) + "…" : it.title,
        )}</text>
        <text x="1080" y="${y}" font-family="Georgia, serif" font-size="32" fill="#1A1814" text-anchor="end">${esc(
          fmt(it.price, it.currency),
        )}</text>
      `;
    })
    .join("");

  const moreLine =
    payload.items.length > 3
      ? `<text x="120" y="${280 + 3 * 64}" font-family="Inter, sans-serif" font-size="20" fill="#8A8478" letter-spacing="2">+ ${payload.items.length - 3} MORE</text>`
      : "";

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#F4F1EB"/>
  <rect x="80" y="80" width="1040" height="470" fill="#FBF8F1" stroke="#1A1814" stroke-opacity="0.08"/>
  <text x="120" y="140" font-family="Inter, sans-serif" font-size="18" fill="#8A8478" letter-spacing="3">SPLURGE — A RECORD OF GOOD DECISIONS</text>
  <line x1="120" y1="200" x2="1080" y2="200" stroke="#1A1814" stroke-opacity="0.18" stroke-dasharray="4 4"/>
  ${rowsSvg}
  ${moreLine}
  <line x1="120" y1="${280 + Math.max(top.length, 3) * 64 + 16}" x2="1080" y2="${280 + Math.max(top.length, 3) * 64 + 16}" stroke="#1A1814" stroke-opacity="0.18" stroke-dasharray="4 4"/>
  <text x="120" y="540" font-family="Inter, sans-serif" font-size="18" fill="#8A8478" letter-spacing="3">SUBTOTAL</text>
  <text x="1080" y="540" font-family="Georgia, serif" font-size="44" fill="#1A1814" text-anchor="end">${esc(fmt(payload.subtotal, payload.currency))}</text>
  <g transform="translate(900 480) rotate(-8)">
    <rect x="-10" y="-30" width="220" height="56" fill="none" stroke="#D9412E" stroke-width="3"/>
    <text x="100" y="6" font-family="Georgia, serif" font-style="italic" font-size="32" fill="#D9412E" text-anchor="middle" letter-spacing="2">WELL SPENT</text>
  </g>
</svg>`;
  res.set("Content-Type", "image/svg+xml; charset=utf-8");
  res.set("Cache-Control", "public, max-age=300, s-maxage=3600");
  res.send(svg);
});

export default router;
