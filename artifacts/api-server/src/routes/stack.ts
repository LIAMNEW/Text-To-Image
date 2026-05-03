import { Router, type IRouter } from "express";
import { db, itemsTable } from "@workspace/db";
import { GetStackBody, GetStackResponse } from "@workspace/api-zod";

const router: IRouter = Router();

type Vibe = {
  luxury: number;
  social: number;
  nature: number;
  urban: number;
  adventure: number;
  calm: number;
};

function cosineSimilarity(a: Vibe, b: Vibe): number {
  const keys: (keyof Vibe)[] = ["luxury", "social", "nature", "urban", "adventure", "calm"];
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const k of keys) {
    const av = a[k] ?? 0;
    const bv = b[k] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function priceFitScore(price: number, budget: number): number {
  if (budget <= 0) return 0;
  const pct = price / budget;
  // Sweet spot is 15-40% of budget per item.
  if (pct >= 0.15 && pct <= 0.4) return 1;
  if (pct < 0.15) return 0.6 + (pct / 0.15) * 0.4;
  if (pct <= 0.7) return 1 - (pct - 0.4) / 0.3;
  return 0.2;
}

router.post("/stack", async (req, res): Promise<void> => {
  const parsed = GetStackBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { budget, remaining, scope, category, vibe, excludeIds = [], limit = 40 } = parsed.data;

  const all = await db.select().from(itemsTable);

  const filtered = all.filter((item) => {
    if (item.price > remaining) return false;
    if (scope !== "international" && item.scope !== scope && scope !== "all") {
      // If scope is local, only local. National includes local+national. International includes all.
      if (scope === "local" && item.scope !== "local") return false;
      if (scope === "national" && !["local", "national"].includes(item.scope)) return false;
    }
    if (category !== "blended" && item.category !== category) return false;
    if (excludeIds.includes(item.id)) return false;
    return true;
  });

  const scored = filtered.map((item) => {
    const sim = cosineSimilarity(vibe, item.vibeVector as Vibe);
    const fit = priceFitScore(item.price, budget);
    const score = sim * 0.7 + fit * 0.3;
    return { item, score, sim };
  });

  scored.sort((a, b) => b.score - a.score);

  // Take top N then category-shuffle every 5 for whiplash
  const top = scored.slice(0, limit);
  const buckets = new Map<string, typeof top>();
  for (const s of top) {
    const arr = buckets.get(s.item.category) ?? [];
    arr.push(s);
    buckets.set(s.item.category, arr);
  }
  const categories = [...buckets.keys()];
  const interleaved: typeof top = [];
  let i = 0;
  while (interleaved.length < top.length && categories.length > 0) {
    const cat = categories[i % categories.length];
    const bucket = buckets.get(cat);
    if (bucket && bucket.length > 0) {
      interleaved.push(bucket.shift()!);
    } else {
      categories.splice(i % categories.length, 1);
      continue;
    }
    // Stay in same category for blocks of ~3, then rotate
    if (interleaved.length % 3 === 0) i++;
  }

  const response = interleaved.map(({ item, sim }) => ({
    id: item.id,
    category: item.category,
    title: item.title,
    description: item.description,
    price: item.price,
    currency: item.currency,
    location: item.location,
    scope: item.scope,
    imageUrl: item.imageUrl,
    externalUrl: item.externalUrl,
    priceSource: item.priceSource,
    lastVerifiedAt: item.lastVerifiedAt ? item.lastVerifiedAt.toISOString() : null,
    vibeVector: item.vibeVector as Vibe,
    whyItMatched: sim > 0.85
      ? "Matched your strongest signal."
      : sim > 0.65
        ? "A close read of what you said yes to."
        : "A different kind of want.",
  }));

  res.json(GetStackResponse.parse(response));
});

export default router;
