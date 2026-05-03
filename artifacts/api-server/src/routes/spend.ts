import { Router, type IRouter } from "express";
import { inArray } from "drizzle-orm";
import { db, itemsTable } from "@workspace/db";
import { ComposeSpendBody, ComposeSpendResponse } from "@workspace/api-zod";
import { anthropic } from "@workspace/integrations-anthropic-ai";

const router: IRouter = Router();

interface SelectedItem {
  id: number;
  title: string;
  price: number;
  currency: string;
  category: string;
  location: string;
  externalUrl: string | null;
  priceSource: string;
  lastVerifiedAt: string | null;
}

function greedyKnapsack(
  items: { id: number; price: number }[],
  budget: number,
): number[] {
  // Sort by price descending, greedily take items that fit
  const sorted = [...items].sort((a, b) => b.price - a.price);
  const selected: number[] = [];
  let remaining = budget;
  for (const it of sorted) {
    if (it.price <= remaining) {
      selected.push(it.id);
      remaining -= it.price;
    }
  }
  // Try to top up with smaller items
  const sortedAsc = [...items]
    .filter((it) => !selected.includes(it.id))
    .sort((a, b) => a.price - b.price);
  for (const it of sortedAsc) {
    if (it.price <= remaining) {
      selected.push(it.id);
      remaining -= it.price;
    }
  }
  return selected;
}

function fallbackNarrative(items: SelectedItem[]): string {
  if (items.length === 0) {
    return "Today you choose nothing — and that, too, is a kind of luxury.";
  }
  const titles = items.map((i) => i.title.toLowerCase()).slice(0, 3).join(", ");
  return `You take the long way home, with ${titles}. The day is unhurried; the budget, well-used. Nothing is missing.`;
}

router.post("/spend", async (req, res): Promise<void> => {
  const parsed = ComposeSpendBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { budget, itemIds } = parsed.data;
  if (itemIds.length === 0) {
    res.status(400).json({ error: "No items provided" });
    return;
  }

  const candidates = await db
    .select()
    .from(itemsTable)
    .where(inArray(itemsTable.id, itemIds));

  if (candidates.length === 0) {
    res.status(404).json({ error: "Items not found" });
    return;
  }

  const currency = candidates[0]?.currency ?? "AUD";

  let selectedIds: number[] = [];
  let narrative = "";

  // Try Claude first
  try {
    const itemSummary = candidates.map((c) => ({
      id: c.id,
      title: c.title,
      category: c.category,
      price: c.price,
      location: c.location,
    }));

    const prompt = `You are a curator composing a meaningful combination from these items. The user has $${budget.toFixed(0)} ${currency}. Select a subset whose total is as close to $${budget.toFixed(0)} as possible WITHOUT EXCEEDING IT. Maximize variety across categories.

Items:
${JSON.stringify(itemSummary, null, 2)}

Return ONLY a single JSON object (no markdown, no prose) with this exact shape:
{ "selectedIds": [<integer ids>], "narrative": "<one paragraph, present-tense, second-person, ~50 words. Tone: knowing, slightly wry, quietly indulgent — like a good sommelier describing a bottle. Never use the words 'imagine', 'dream', 'experience', 'journey', 'unforgettable'.>" }`;

    const message = await anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 8192,
      messages: [{ role: "user", content: prompt }],
    });
    const block = message.content[0];
    const text = block && block.type === "text" ? block.text : "";
    // Extract JSON
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        selectedIds: number[];
        narrative: string;
      };
      const idSet = new Set(candidates.map((c) => c.id));
      const cleanIds = parsed.selectedIds.filter((id) => idSet.has(id));
      // Validate budget
      const total = cleanIds.reduce((sum, id) => {
        const it = candidates.find((c) => c.id === id);
        return sum + (it?.price ?? 0);
      }, 0);
      if (total <= budget && cleanIds.length > 0) {
        selectedIds = cleanIds;
        narrative = parsed.narrative;
      }
    }
  } catch (err) {
    req.log.warn({ err }, "Anthropic call failed, using greedy fallback");
  }

  if (selectedIds.length === 0) {
    selectedIds = greedyKnapsack(
      candidates.map((c) => ({ id: c.id, price: c.price })),
      budget,
    );
  }

  const selected: SelectedItem[] = selectedIds
    .map((id) => candidates.find((c) => c.id === id))
    .filter((c): c is typeof candidates[0] => Boolean(c))
    .map((c) => ({
      id: c.id,
      title: c.title,
      price: c.price,
      currency: c.currency,
      category: c.category,
      location: c.location,
      externalUrl: c.externalUrl ?? null,
      priceSource: c.priceSource,
      lastVerifiedAt: c.lastVerifiedAt ? c.lastVerifiedAt.toISOString() : null,
    }));

  const subtotal = selected.reduce((s, i) => s + i.price, 0);
  const remainder = Math.max(0, budget - subtotal);

  if (!narrative) {
    narrative = fallbackNarrative(selected);
  }

  const response = {
    items: selected,
    subtotal: Math.round(subtotal * 100) / 100,
    remainder: Math.round(remainder * 100) / 100,
    currency,
    narrative,
  };

  res.json(ComposeSpendResponse.parse(response));
});

export default router;
