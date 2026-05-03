import { logger } from "../../logger";
import {
  fetchWithGuardrails,
  parsePricesFromText,
  pickTag,
  slug,
  stripTags,
} from "./util";
import type { DiscountCategory, DiscoverySource, RawDiscount } from "../types";

// Live source: Cheapies.nz — OzBargain's NZ sister site, same Drupal
// RSS shape. Adds genuine NZ deal coverage to the deck. All fetches
// gated by robots, UA, timeouts, and per-host rate limit via util.
// Degrades silently to [] on any failure so the agent falls back to
// curated.

const FEED_URL = "https://www.cheapies.nz/deals/feed";
const ROBOTS_URL = "https://www.cheapies.nz/robots.txt";
const MIN_INTERVAL_MS = 1000 * 60 * 60;

const FALLBACK_IMAGE: Record<DiscountCategory, string> = {
  shopping:
    "https://images.unsplash.com/photo-1483985988355-763728e1935b?w=1200&q=80&auto=format&fit=crop",
  experiences:
    "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
  holiday:
    "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=1200&q=80&auto=format&fit=crop",
  cars:
    "https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=1200&q=80&auto=format&fit=crop",
};

let lastFetchAt = 0;

function classify(text: string): DiscountCategory {
  const t = text.toLowerCase();
  if (/(flight|hotel|holiday|resort|airbnb|stay|night|cruise|jetstar|airnz)/.test(t))
    return "holiday";
  if (/(rental car|car hire|tesla|toyota|hyundai|kia|porsche|fuel|servic)/.test(t))
    return "cars";
  if (/(restaurant|tasting|tour|class|workshop|spa|cinema|ticket|concert|festival)/.test(t))
    return "experiences";
  return "shopping";
}

function parseMerchant(title: string): string {
  const at = title.match(/@\s*([A-Z][^|(]+?)(?:\s+\(|$|\s*\|)/);
  if (at) return at[1].trim().slice(0, 40);
  const bracket = title.match(/\[([^\]]{2,40})\]/);
  if (bracket) return bracket[1].trim();
  return "Cheapies.nz";
}

function pickAttr(xml: string, tag: string, attr: string): string | null {
  const re = new RegExp(`<${tag}[^>]*\\b${attr}=\"([^\"]+)\"`, "i");
  return xml.match(re)?.[1] ?? null;
}

function cleanTitle(t: string): string {
  return t.replace(/^\[[^\]]+\]\s*/, "").trim().slice(0, 140);
}

export const cheapiesSource: DiscoverySource = {
  id: "cheapies",
  async fetch(): Promise<RawDiscount[]> {
    if (Date.now() - lastFetchAt < MIN_INTERVAL_MS) return [];
    try {
      const xml = await fetchWithGuardrails({
        url: FEED_URL,
        robotsUrl: ROBOTS_URL,
        path: "/deals/feed",
        accept: "application/rss+xml, application/xml;q=0.9, */*;q=0.5",
      });
      if (!xml) return [];
      lastFetchAt = Date.now();
      const items = xml.match(/<item[\s\S]*?<\/item>/g) ?? [];
      const out: RawDiscount[] = [];
      for (const block of items.slice(0, 30)) {
        const title = pickTag(block, "title");
        const link = pickTag(block, "link");
        const description = stripTags(pickTag(block, "description") ?? "");
        if (!title || !link) continue;
        const prices = parsePricesFromText(`${title} ${description}`);
        if (!prices) continue;
        const category = classify(`${title} ${description}`);
        const id = `cz-${slug(title)}`;
        if (!id) continue;
        const enclosure =
          pickAttr(block, "enclosure", "url") ??
          pickAttr(block, "media:thumbnail", "url");
        out.push({
          id,
          category,
          title: cleanTitle(title),
          merchant: parseMerchant(title),
          description: description.slice(0, 200),
          originalPrice: prices.original,
          discountedPrice: prices.discounted,
          currency: "NZD",
          location: "Online — NZ",
          scope: "international",
          imageUrl: enclosure || FALLBACK_IMAGE[category],
          externalUrl: link,
          scarcity: "Live deal · Cheapies.nz",
        });
      }
      logger.info({ src: "cheapies", count: out.length }, "cheapies fetch");
      return out;
    } catch (err) {
      logger.debug({ err, src: "cheapies" }, "cheapies degraded silently");
      return [];
    }
  },
};
