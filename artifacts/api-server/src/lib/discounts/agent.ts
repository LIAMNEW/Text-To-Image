import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "../logger";
import { cheapiesSource } from "./sources/cheapies";
import { curatedSource } from "./sources/curated";
import {
  carsalesSource,
  redballoonSource,
  travelzooSource,
} from "./sources/jsonLd";
import { ozbargainSource } from "./sources/ozbargain";
import { slickdealsSource } from "./sources/slickdeals";
import type { DiscoverySource, NormalizedDiscount, RawDiscount } from "./types";

const CACHE_DIR = path.resolve(process.cwd(), ".cache");
const CACHE_FILE = path.join(CACHE_DIR, "discounts.json");
const CACHE_TTL_MS = 1000 * 60 * 60 * 6; // 6 hours
const MIN_DISCOUNT_PCT = 5;

const SOURCES: DiscoverySource[] = [
  // Live RSS sources (broad shopping, AU + NZ + US).
  ozbargainSource,
  cheapiesSource,
  slickdealsSource,
  // Live HTML scrapers (JSON-LD) covering categories under-served by
  // RSS — holidays, experiences, cars. All gated by robots + per-host
  // rate limits; degrade silently to [] on any failure.
  travelzooSource,
  redballoonSource,
  carsalesSource,
  // Editorial baseline — guarantees the deck is never empty.
  curatedSource,
];

interface CachePayload {
  fetchedAt: string;
  items: NormalizedDiscount[];
}

let memoryCache: CachePayload | null = null;
let inFlight: Promise<NormalizedDiscount[]> | null = null;

function normalize(raw: RawDiscount, sourceId: string, fetchedAt: string): NormalizedDiscount | null {
  if (raw.originalPrice <= 0 || raw.discountedPrice <= 0) return null;
  if (raw.discountedPrice >= raw.originalPrice) return null;
  const pct = Math.round(((raw.originalPrice - raw.discountedPrice) / raw.originalPrice) * 100);
  if (pct < MIN_DISCOUNT_PCT) return null;
  return {
    ...raw,
    percentOff: pct,
    source: sourceId,
    fetchedAt,
    expiresAt: raw.expiresAt ?? null,
    scarcity: raw.scarcity ?? null,
  };
}

async function readDiskCache(): Promise<CachePayload | null> {
  try {
    const buf = await fs.readFile(CACHE_FILE, "utf8");
    const parsed = JSON.parse(buf) as CachePayload;
    if (!parsed.fetchedAt || !Array.isArray(parsed.items)) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeDiskCache(payload: CachePayload): Promise<void> {
  try {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(CACHE_FILE, JSON.stringify(payload), "utf8");
  } catch (err) {
    logger.warn({ err }, "Failed to write discount cache");
  }
}

function isFresh(payload: CachePayload | null): boolean {
  if (!payload) return false;
  const t = Date.parse(payload.fetchedAt);
  if (Number.isNaN(t)) return false;
  return Date.now() - t < CACHE_TTL_MS;
}

function isSafeUrl(u: unknown): u is string {
  if (typeof u !== "string") return false;
  try {
    const parsed = new URL(u);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function refresh(): Promise<NormalizedDiscount[]> {
  const fetchedAt = new Date().toISOString();
  const all: NormalizedDiscount[] = [];
  for (const src of SOURCES) {
    try {
      const raws = await src.fetch();
      for (const raw of raws) {
        // Hard reject any source-supplied URL that isn't http/https
        // before we let it touch normalization or the response body.
        if (!isSafeUrl(raw.externalUrl)) continue;
        if (raw.imageUrl !== null && !isSafeUrl(raw.imageUrl)) continue;
        const norm = normalize(raw, src.id, fetchedAt);
        if (norm) all.push(norm);
      }
    } catch (err) {
      logger.warn({ err, src: src.id }, "Discount source failed; skipping");
    }
  }
  // de-dupe by id (later sources cannot overwrite earlier ones)
  const seen = new Set<string>();
  const unique = all.filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)));
  const payload: CachePayload = { fetchedAt, items: unique };
  memoryCache = payload;
  await writeDiskCache(payload);
  return unique;
}

export async function getDiscounts(): Promise<NormalizedDiscount[]> {
  if (isFresh(memoryCache)) return memoryCache!.items;
  if (!memoryCache) {
    const disk = await readDiskCache();
    if (disk) memoryCache = disk;
  }
  if (isFresh(memoryCache)) return memoryCache!.items;
  if (inFlight) return inFlight;
  inFlight = refresh().finally(() => {
    inFlight = null;
  });
  try {
    return await inFlight;
  } catch (err) {
    logger.error({ err }, "Discount refresh failed");
    return memoryCache?.items ?? [];
  }
}

export interface DiscountFilter {
  scope: "local" | "national" | "international";
  budget?: number | null;
  category?: string | null;
  excludeIds?: string[];
  limit?: number;
}

export function filterDiscounts(items: NormalizedDiscount[], f: DiscountFilter): NormalizedDiscount[] {
  const exclude = new Set(f.excludeIds ?? []);
  const limit = f.limit && f.limit > 0 ? f.limit : 30;
  const filtered = items.filter((d) => {
    if (exclude.has(d.id)) return false;
    if (f.scope === "local" && d.scope !== "local") return false;
    if (f.scope === "national" && d.scope === "international") return false;
    if (f.budget && f.budget > 0 && d.discountedPrice > f.budget) return false;
    if (f.category && f.category !== "blended" && d.category !== f.category) return false;
    return true;
  });
  // Mix categories so the deck doesn't cluster.
  return interleaveByCategory(filtered).slice(0, limit);
}

function interleaveByCategory(items: NormalizedDiscount[]): NormalizedDiscount[] {
  const buckets = new Map<string, NormalizedDiscount[]>();
  for (const it of items) {
    const arr = buckets.get(it.category) ?? [];
    arr.push(it);
    buckets.set(it.category, arr);
  }
  const cats = [...buckets.keys()];
  const out: NormalizedDiscount[] = [];
  let i = 0;
  while (cats.length > 0) {
    const cat = cats[i % cats.length];
    const arr = buckets.get(cat)!;
    if (arr.length === 0) {
      cats.splice(i % cats.length, 1);
      continue;
    }
    out.push(arr.shift()!);
    i++;
  }
  return out;
}
