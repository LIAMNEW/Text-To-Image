import { logger } from "../../logger";
import { fetchWithGuardrails, slug, stripTags } from "./util";
import type {
  DiscountCategory,
  DiscountScope,
  DiscoverySource,
  RawDiscount,
} from "../types";

// Live HTML source: scrapes Schema.org Product/Offer JSON-LD blocks
// from public deal/sale pages. Many retailers (especially travel,
// experience, and large retail) embed structured pricing this way.
// Each instance targets one URL; multiple instances can be composed.

interface JsonLdConfig {
  id: string;
  url: string;
  robotsUrl: string;
  robotsPath: string;
  category: DiscountCategory;
  scope: DiscountScope;
  defaultMerchant: string;
  currency: string;
  location: string;
  fallbackImage: string;
  scarcity?: string;
}

const FALLBACK_IMG: Record<DiscountCategory, string> = {
  shopping:
    "https://images.unsplash.com/photo-1483985988355-763728e1935b?w=1200&q=80&auto=format&fit=crop",
  experiences:
    "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
  holiday:
    "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=1200&q=80&auto=format&fit=crop",
  cars:
    "https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=1200&q=80&auto=format&fit=crop",
};

const MIN_INTERVAL_MS = 1000 * 60 * 60 * 2;
const lastFetch = new Map<string, number>();

function makeJsonLdSource(cfg: JsonLdConfig): DiscoverySource {
  return {
    id: cfg.id,
    async fetch(): Promise<RawDiscount[]> {
      const last = lastFetch.get(cfg.id) ?? 0;
      if (Date.now() - last < MIN_INTERVAL_MS) return [];
      try {
        const html = await fetchWithGuardrails({
          url: cfg.url,
          robotsUrl: cfg.robotsUrl,
          path: cfg.robotsPath,
          accept: "text/html, */*;q=0.5",
        });
        if (!html) return [];
        lastFetch.set(cfg.id, Date.now());
        const blocks = extractJsonLd(html);
        const out: RawDiscount[] = [];
        for (const node of blocks) {
          for (const product of iterateProducts(node)) {
            const card = productToCard(product, cfg);
            if (card) out.push(card);
          }
        }
        logger.info({ src: cfg.id, count: out.length }, "json-ld scrape");
        return out.slice(0, 20);
      } catch (err) {
        logger.debug({ err, src: cfg.id }, "json-ld source degraded silently");
        return [];
      }
    },
  };
}

function extractJsonLd(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const raw = m[1].trim();
    try {
      const parsed = JSON.parse(raw);
      out.push(parsed);
    } catch {
      // tolerate malformed blocks
    }
  }
  return out;
}

function iterateProducts(node: unknown): Record<string, unknown>[] {
  const products: Record<string, unknown>[] = [];
  const walk = (n: unknown) => {
    if (!n) return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (typeof n !== "object") return;
    const obj = n as Record<string, unknown>;
    const t = obj["@type"];
    const types = Array.isArray(t) ? t : [t];
    if (types.some((x) => typeof x === "string" && /Product|Offer|TouristTrip|LodgingReservation|Trip/.test(x))) {
      products.push(obj);
    }
    if (Array.isArray(obj["@graph"])) walk(obj["@graph"]);
    if (Array.isArray(obj["itemListElement"])) walk(obj["itemListElement"]);
    if (obj["item"]) walk(obj["item"]);
  };
  walk(node);
  return products;
}

function productToCard(
  p: Record<string, unknown>,
  cfg: JsonLdConfig,
): RawDiscount | null {
  const name = pickString(p["name"]) ?? pickString(p["title"]);
  const url = pickString(p["url"]);
  if (!name || !url) return null;
  const offers = collectOffers(p["offers"]);
  if (offers.length === 0) return null;
  const offer = offers[0];
  const price = pickNumber(offer["price"]) ?? pickNumber(offer["lowPrice"]);
  const original =
    pickNumber(offer["priceSpecification"]) ??
    pickNumber((offer["priceSpecification"] as Record<string, unknown> | undefined)?.["price"]) ??
    pickNumber(p["highPrice"]) ??
    pickNumber(offer["highPrice"]) ??
    pickNumber(p["originalPrice"]);
  if (!price || !original || original <= price) return null;
  const description = pickString(p["description"]) ?? "";
  const imageRaw = p["image"];
  const image =
    pickString(imageRaw) ??
    (Array.isArray(imageRaw) ? pickString(imageRaw[0]) : null) ??
    cfg.fallbackImage ??
    FALLBACK_IMG[cfg.category];
  return {
    id: `${cfg.id}-${slug(name)}`,
    category: cfg.category,
    title: name.slice(0, 140),
    merchant:
      pickString((p["brand"] as Record<string, unknown> | undefined)?.["name"]) ??
      cfg.defaultMerchant,
    description: stripTags(description).slice(0, 200),
    originalPrice: Math.round(original),
    discountedPrice: Math.round(price),
    currency: pickString(offer["priceCurrency"]) ?? cfg.currency,
    location: cfg.location,
    scope: cfg.scope,
    imageUrl: image,
    externalUrl: url,
    scarcity: cfg.scarcity ?? null,
  };
}

function collectOffers(o: unknown): Record<string, unknown>[] {
  if (!o) return [];
  if (Array.isArray(o)) return o.filter((x) => x && typeof x === "object") as Record<string, unknown>[];
  if (typeof o === "object") {
    const obj = o as Record<string, unknown>;
    if (Array.isArray(obj["offers"])) return collectOffers(obj["offers"]);
    return [obj];
  }
  return [];
}

function pickString(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && typeof v[0] === "string") return v[0];
  return null;
}

function pickNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const n = Number(v.replace(/[^\d.]/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  return null;
}

// Pre-configured live HTML sources covering categories under-served by
// the RSS feeds. Each scrapes JSON-LD only; if a target page changes
// shape or returns no structured data, the source degrades silently.

export const travelzooSource = makeJsonLdSource({
  id: "travelzoo",
  url: "https://www.travelzoo.com/au/top20/",
  robotsUrl: "https://www.travelzoo.com/robots.txt",
  robotsPath: "/au/top20/",
  category: "holiday",
  scope: "international",
  defaultMerchant: "Travelzoo",
  currency: "AUD",
  location: "Travelzoo Top 20",
  fallbackImage: FALLBACK_IMG.holiday,
  scarcity: "Top 20 · this week",
});

export const redballoonSource = makeJsonLdSource({
  id: "redballoon",
  url: "https://www.redballoon.com.au/sale",
  robotsUrl: "https://www.redballoon.com.au/robots.txt",
  robotsPath: "/sale",
  category: "experiences",
  scope: "national",
  defaultMerchant: "RedBalloon",
  currency: "AUD",
  location: "Australia · experiences",
  fallbackImage: FALLBACK_IMG.experiences,
  scarcity: "On sale · while listed",
});

export const carsalesSource = makeJsonLdSource({
  id: "carsales",
  url: "https://www.carsales.com.au/dealer/used/",
  robotsUrl: "https://www.carsales.com.au/robots.txt",
  robotsPath: "/dealer/used/",
  category: "cars",
  scope: "national",
  defaultMerchant: "carsales.com.au",
  currency: "AUD",
  location: "Australia · used",
  fallbackImage: FALLBACK_IMG.cars,
  scarcity: "Dealer pricing",
});
