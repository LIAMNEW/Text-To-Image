import { logger } from "../../logger";
import {
  fetchWithGuardrails,
  parsePricesFromText,
  slug,
  stripTags,
  pickTag,
} from "./util";
import type { DiscoverySource, RawDiscount } from "../types";

// Live RSS source: Slickdeals "Frontpage" feed. Broad shopping deals,
// US-priced. Treated as international scope so the AU/national stream
// isn't polluted unless the user opens it up.

const FEED_URL =
  "https://slickdeals.net/newsearch.php?mode=frontpage&searcharea=deals&searchin=first&rss=1";
const ROBOTS_URL = "https://slickdeals.net/robots.txt";
const FALLBACK_IMG =
  "https://images.unsplash.com/photo-1483985988355-763728e1935b?w=1200&q=80&auto=format&fit=crop";

let lastFetchAt = 0;
const MIN_INTERVAL_MS = 1000 * 60 * 60;

export const slickdealsSource: DiscoverySource = {
  id: "slickdeals",
  async fetch(): Promise<RawDiscount[]> {
    if (Date.now() - lastFetchAt < MIN_INTERVAL_MS) return [];
    try {
      const xml = await fetchWithGuardrails({
        url: FEED_URL,
        robotsUrl: ROBOTS_URL,
        path: "/newsearch.php",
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
        const id = `sd-${slug(title)}`;
        if (!id) continue;
        out.push({
          id,
          category: "shopping",
          title: title.replace(/\s+/g, " ").trim().slice(0, 140),
          merchant: parseMerchant(title) ?? "Slickdeals",
          description: description.slice(0, 200),
          originalPrice: prices.original,
          discountedPrice: prices.discounted,
          currency: "USD",
          location: "Online — US",
          scope: "international",
          imageUrl: FALLBACK_IMG,
          externalUrl: link,
          scarcity: "Frontpage deal · Slickdeals",
        });
      }
      logger.info({ src: "slickdeals", count: out.length }, "slickdeals fetch");
      return out;
    } catch (err) {
      logger.debug({ err, src: "slickdeals" }, "slickdeals degraded silently");
      return [];
    }
  },
};

function parseMerchant(title: string): string | null {
  const m = title.match(/@\s*([A-Z][^|(]+?)(?:\s+\(|$|\s*\|)/);
  return m ? m[1].trim().slice(0, 40) : null;
}
