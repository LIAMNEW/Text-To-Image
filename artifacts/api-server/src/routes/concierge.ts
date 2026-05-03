import { Router, type IRouter } from "express";
import { ConciergeComposeBody, ConciergeComposeResponse } from "@workspace/api-zod";
import { anthropic } from "@workspace/integrations-anthropic-ai";

const router: IRouter = Router();

interface ParsedItem {
  id: string;
  category: string;
  title: string;
  description: string;
  price: number;
  currency: string;
  location: string;
  externalUrl?: string | null;
  imageUrl?: string | null;
}

const FALLBACK_IMAGES: Record<string, string> = {
  shopping:
    "https://images.unsplash.com/photo-1483985988355-763728e1935b?w=1200&q=80&auto=format&fit=crop",
  experiences:
    "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
  holiday:
    "https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=1200&q=80&auto=format&fit=crop",
  cars: "https://images.unsplash.com/photo-1503376780353-7e6692767b70?w=1200&q=80&auto=format&fit=crop",
  food: "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
};

function imageFor(category: string): string {
  const k = category.toLowerCase();
  return FALLBACK_IMAGES[k] ?? FALLBACK_IMAGES.experiences;
}

router.post("/concierge/compose", async (req, res): Promise<void> => {
  const parsed = ConciergeComposeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { prompt, budget, currency, scope, history, previousItems } = parsed.data;
  const cur = currency ?? "AUD";

  const historyBlock =
    history && history.length > 0
      ? "\nConversation so far:\n" +
        history
          .map((m) => `${m.role === "user" ? "Member" : "Concierge"}: ${m.content}`)
          .join("\n")
      : "";

  const previousBlock =
    previousItems && previousItems.length > 0
      ? "\nThe day you composed last turn (you may revise it):\n" +
        previousItems
          .map((p) => `- ${p.title} · ${p.location} · ${cur} ${p.price.toFixed(0)}`)
          .join("\n")
      : "";

  const constraints: string[] = [];
  if (budget && budget > 0) constraints.push(`Budget: ${cur} ${budget.toFixed(0)} (do not exceed).`);
  if (scope) constraints.push(`Scope preference: ${scope}.`);

  const system = `You are the SPLURGE Concierge — a private members' club personal curator. The voice is knowing, slightly wry, quietly indulgent, vintage. Never use the words 'imagine', 'dream', 'experience', 'journey', 'unforgettable'. Avoid emojis. You compose real, plausible items — restaurants, hotels, objects, experiences — that exist in the world. Always reply with a single JSON object.`;

  const userMsg = `Member's request: "${prompt}"
${constraints.join("\n")}
${historyBlock}
${previousBlock}

Compose a coherent day or collection of 3 to 6 items in response. Each item must include a real-feeling merchant, a precise location, and a sensible price in ${cur}.

Return ONLY a single JSON object (no markdown, no prose) with this exact shape:
{
  "narrative": "<one short paragraph (~40 words), present-tense, second-person, the SPLURGE voice — sets the scene for the day>",
  "reply": "<one short conversational line addressing the member directly, ~20 words, acknowledging their prompt or their last follow-up>",
  "items": [
    {
      "id": "c-<short-slug>",
      "category": "<shopping|experiences|holiday|cars|food>",
      "title": "<item title>",
      "description": "<one sentence, ~16 words>",
      "price": <number>,
      "currency": "${cur}",
      "location": "<City, Country or 'Online'>",
      "externalUrl": "<https://... a real, plausible deep link to a booking or product page; null if truly impossible>",
      "imageUrl": null
    }
  ]
}`;

  let payload: { narrative: string; reply: string; items: ParsedItem[] } | null = null;
  try {
    const message = await anthropic.messages.create({
      model: "claude-sonnet-4-6",
      max_tokens: 4096,
      system,
      messages: [{ role: "user", content: userMsg }],
    });
    const block = message.content[0];
    const text = block && block.type === "text" ? block.text : "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      payload = JSON.parse(jsonMatch[0]);
    }
  } catch (err) {
    req.log.warn({ err }, "Concierge Anthropic call failed");
  }

  if (!payload || !Array.isArray(payload.items) || payload.items.length === 0) {
    res.status(503).json({
      error: "The concierge is stepping away. Try again in a moment.",
    });
    return;
  }

  // Sanitize + enrich. Constraints mirror the OpenAPI schema so the
  // response always validates: category is clamped to the published
  // enum, and title/description/location respect their declared
  // maxLengths. Anything the model returns outside these bounds is
  // truncated or coerced rather than rejected.
  const ALLOWED_CATEGORIES = new Set([
    "shopping",
    "experiences",
    "holiday",
    "cars",
    "food",
  ]);
  const rawItems = payload.items.slice(0, 6).map((it, idx) => {
    const id = (it.id && typeof it.id === "string" ? it.id : `c-${Date.now()}-${idx}`).slice(0, 60);
    const price = Number(it.price) || 0;
    const rawCat = String(it.category || "experiences").toLowerCase();
    const category = ALLOWED_CATEGORIES.has(rawCat) ? rawCat : "experiences";
    return {
      id,
      category,
      title: String(it.title || "Untitled").slice(0, 120),
      description: String(it.description || "").slice(0, 240),
      price: Math.round(price),
      currency: it.currency || cur,
      location: String(it.location || "").slice(0, 80),
      externalUrl:
        typeof it.externalUrl === "string" && /^https?:\/\//.test(it.externalUrl)
          ? it.externalUrl
          : null,
      imageUrl:
        typeof it.imageUrl === "string" && /^https?:\/\//.test(it.imageUrl)
          ? it.imageUrl
          : imageFor(category),
    };
  });

  // Server-side budget enforcement: trim items from the tail (the
  // model is prompted to put higher-priority anchors first, so the
  // tail is the most disposable) until the total fits the requested
  // budget. The model is also instructed to respect the budget, but we
  // cannot trust that, so we enforce it here.
  let items = rawItems;
  if (budget && budget > 0) {
    let total = items.reduce((s, i) => s + i.price, 0);
    while (total > budget && items.length > 1) {
      const popped = items[items.length - 1];
      items = items.slice(0, -1);
      total -= popped.price;
    }
    // If a lone item still exceeds the budget, drop it entirely rather
    // than returning a negative remainder. An empty items array signals
    // the UI to ask the member for either a higher budget or a less
    // ambitious brief — strict adherence over silent overspend.
    if (items.length === 1 && items[0].price > budget) {
      items = [];
    }
  }

  const subtotal = items.reduce((s, i) => s + i.price, 0);
  const remainder =
    budget && budget > 0 ? Math.max(0, Math.round(budget - subtotal)) : 0;

  const response = {
    narrative: String(payload.narrative ?? "").slice(0, 400),
    reply: String(payload.reply ?? "").slice(0, 240),
    items,
    currency: cur,
    subtotal,
    budget: budget ?? null,
    remainder,
  };

  res.json(ConciergeComposeResponse.parse(response));
});

export default router;
