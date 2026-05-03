import { eq } from "drizzle-orm";
import { db, itemsTable, type Item } from "@workspace/db";
import { logger } from "./logger";

const PARSEABLE_DOMAINS = [
  "aesop.com",
  "lecreuset.com.au",
  "teklafabrics.com",
  "bang-olufsen.com",
  "persol.com",
  "globe-trotter.com",
  "mrporter.com",
  "mecca.com",
  "danmurphys.com.au",
  "hasamiporcelain.com",
];

const FRESH_WINDOW_MS = 1000 * 60 * 60 * 24 * 7;
const FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 5;
const USER_AGENT =
  "Mozilla/5.0 (compatible; SplurgeBot/1.0; +https://splurge.example.com)";

let refreshInFlight: Promise<{ checked: number; updated: number; failed: number }> | null = null;

function isAllowedHost(host: string): boolean {
  const h = host.toLowerCase();
  return PARSEABLE_DOMAINS.some((d) => h === d || h.endsWith("." + d));
}

function isAllowedUrl(url: string | null): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    return isAllowedHost(u.hostname);
  } catch {
    return false;
  }
}

async function safeFetch(initialUrl: string): Promise<Response | null> {
  let url = initialUrl;
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    if (!isAllowedUrl(url)) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(url, {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html,application/xhtml+xml",
        },
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return null;
      url = new URL(loc, url).toString();
      continue;
    }
    return res;
  }
  return null;
}

type Extracted = { price: number; currency: string | null };

function extractFromHtml(html: string): Extracted | null {
  const blocks = html.matchAll(
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  );
  for (const match of blocks) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const found = walkForOffer(parsed);
    if (found && found.price > 0) return found;
  }
  // Fallback: og meta. Read currency too if present.
  const og = html.match(
    /<meta[^>]+property=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([\d.,]+)["']/i,
  );
  if (og && og[1]) {
    const num = Number(og[1].replace(/,/g, ""));
    if (!Number.isNaN(num) && num > 0) {
      const cm = html.match(
        /<meta[^>]+property=["'](?:product:price:currency|og:price:currency)["'][^>]+content=["']([A-Z]{3})["']/i,
      );
      return { price: num, currency: cm?.[1] ?? null };
    }
  }
  return null;
}

function walkForOffer(node: unknown): Extracted | null {
  if (!node) return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const r = walkForOffer(child);
      if (r) return r;
    }
    return null;
  }
  if (typeof node !== "object") return null;
  const obj = node as Record<string, unknown>;
  const type = obj["@type"];
  const isOffer =
    type === "Offer" ||
    type === "AggregateOffer" ||
    (Array.isArray(type) && type.some((t) => t === "Offer" || t === "AggregateOffer"));
  if (isOffer) {
    const candidate = obj.price ?? obj.lowPrice ?? obj.highPrice;
    let price: number | null = null;
    if (typeof candidate === "number") price = candidate;
    else if (typeof candidate === "string") {
      const num = Number(candidate.replace(/[^0-9.]/g, ""));
      if (!Number.isNaN(num) && num > 0) price = num;
    }
    if (price !== null) {
      const cur =
        (typeof obj.priceCurrency === "string" ? obj.priceCurrency : null) ?? null;
      return { price, currency: cur };
    }
  }
  for (const v of Object.values(obj)) {
    const r = walkForOffer(v);
    if (r) return r;
  }
  return null;
}

async function markStale(id: number): Promise<void> {
  await db
    .update(itemsTable)
    .set({ priceSource: "stale", lastVerifiedAt: new Date() })
    .where(eq(itemsTable.id, id));
}

async function refreshOne(item: Item): Promise<"updated" | "unchanged" | "stale"> {
  if (!isAllowedUrl(item.externalUrl)) return "unchanged";
  try {
    const res = await safeFetch(item.externalUrl!);
    if (!res || !res.ok) {
      await markStale(item.id);
      return "stale";
    }
    const html = await res.text();
    const extracted = extractFromHtml(html);
    if (!extracted) {
      await markStale(item.id);
      return "stale";
    }
    // Currency must match or be absent (treat absent as same currency).
    if (extracted.currency && extracted.currency !== item.currency) {
      logger.warn(
        { itemId: item.id, expected: item.currency, got: extracted.currency },
        "Price refresh skipped: currency mismatch",
      );
      await markStale(item.id);
      return "stale";
    }
    const rounded = Math.round(extracted.price * 100) / 100;
    await db
      .update(itemsTable)
      .set({
        price: rounded,
        priceSource: "live",
        lastVerifiedAt: new Date(),
      })
      .where(eq(itemsTable.id, item.id));
    logger.info(
      { itemId: item.id, title: item.title, oldPrice: item.price, newPrice: rounded },
      "Price refreshed",
    );
    return "updated";
  } catch (err) {
    logger.warn({ err, itemId: item.id, url: item.externalUrl }, "Price refresh failed");
    await markStale(item.id);
    return "stale";
  }
}

async function runRefresh(): Promise<{ checked: number; updated: number; failed: number }> {
  const all = await db.select().from(itemsTable);
  const eligible = all.filter((i) => isAllowedUrl(i.externalUrl));
  let updated = 0;
  let failed = 0;
  for (const item of eligible) {
    const r = await refreshOne(item);
    if (r === "updated") updated++;
    else if (r === "stale") failed++;
  }
  logger.info({ checked: eligible.length, updated, failed }, "Price refresh batch complete");
  return { checked: eligible.length, updated, failed };
}

export async function refreshAllPrices(): Promise<{
  checked: number;
  updated: number;
  failed: number;
}> {
  if (refreshInFlight) {
    logger.info("Price refresh already in flight, joining existing run");
    return refreshInFlight;
  }
  refreshInFlight = runRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

export function startPriceRefreshSchedule(): void {
  // Fire immediately on boot, then every 24h.
  refreshAllPrices().catch((err) =>
    logger.error({ err }, "Initial price refresh failed"),
  );
  setInterval(
    () => {
      refreshAllPrices().catch((err) =>
        logger.error({ err }, "Scheduled price refresh failed"),
      );
    },
    1000 * 60 * 60 * 24,
  );
}

export function isFresh(lastVerifiedAt: Date | string | null): boolean {
  if (!lastVerifiedAt) return false;
  const t =
    typeof lastVerifiedAt === "string" ? Date.parse(lastVerifiedAt) : lastVerifiedAt.getTime();
  if (Number.isNaN(t)) return false;
  return Date.now() - t < FRESH_WINDOW_MS;
}
