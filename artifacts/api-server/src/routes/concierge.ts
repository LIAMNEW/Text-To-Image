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

const ALLOWED_CATEGORIES = new Set([
  "shopping",
  "experiences",
  "holiday",
  "cars",
  "food",
]);

// Reject obviously fake / placeholder hosts. We can't realistically
// HEAD-check every link inside a request budget, but we can refuse the
// model's known fabrications (example.com, localhost, bare IPs, etc.)
// and let the UI render "No direct link" rather than a guaranteed 404.
const URL_HOST_BLOCKLIST = /(^|\.)(example\.com|example\.org|test\.com|localhost)$/i;

function isPlausibleExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  if (!/^https?:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    if (!u.hostname || URL_HOST_BLOCKLIST.test(u.hostname)) return false;
    // Hostname must look like a real domain (contain a dot, not be a
    // bare IP, not be a single label).
    if (!u.hostname.includes(".")) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function sanitizeItem(it: ParsedItem, idx: number, cur: string) {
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
    // Server-validate URLs. If the model returned something we can't
    // verify as a plausible deep link, drop it — the UI shows
    // "No direct link" instead of producing a guaranteed 404.
    externalUrl: isPlausibleExternalUrl(it.externalUrl) ? (it.externalUrl as string) : null,
    // Concierge items deliberately ship without an imageUrl. The
    // editorial card uses a typographic placeholder so each item gets
    // a distinct identity instead of five shared Unsplash heroes.
    imageUrl: null,
  };
}

// Greedy budget fit. Items arrive in priority order (most important
// first) per the prompt contract. We accept items in order while they
// fit; if the headline anchor alone busts the budget, we skip it and
// keep the cheaper top-ups so the member always sees a composed day
// rather than nothing. Falls back to the single cheapest item if even
// one top-up would have fit but the loop above skipped everything.
function enforceBudget<T extends { price: number }>(
  items: T[],
  budget: number | null | undefined,
): T[] {
  if (!budget || budget <= 0) return items;
  if (items.length === 0) return items;
  const kept: T[] = [];
  let total = 0;
  for (const item of items) {
    if (total + item.price <= budget) {
      kept.push(item);
      total += item.price;
    }
  }
  if (kept.length > 0) return kept;
  const cheapest = items.slice().sort((a, b) => a.price - b.price)[0];
  return cheapest && cheapest.price <= budget ? [cheapest] : [];
}

function buildPrompt(input: {
  prompt: string;
  budget?: number | null;
  scope?: string | null;
  currency: string;
  history?: { role: string; content: string }[];
  previousItems?: { title: string; location: string; price: number }[];
}, ndjson: boolean) {
  const { prompt, budget, scope, currency: cur, history, previousItems } = input;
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

  const system = `You are the SPLURGE Concierge — a private members' club personal curator. The voice is knowing, slightly wry, quietly indulgent, vintage. Never use the words 'imagine', 'dream', 'experience', 'journey', 'unforgettable'. Avoid emojis. You compose real, plausible items — restaurants, hotels, objects, experiences — that exist in the world.`;

  if (!ndjson) {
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
    return { system: `${system} Always reply with a single JSON object.`, userMsg };
  }

  // NDJSON streaming variant: emit one compact JSON event per line.
  const userMsg = `Member's request: "${prompt}"
${constraints.join("\n")}
${historyBlock}
${previousBlock}

Compose a coherent day or collection of 3 to 6 items in response. Each item must include a real-feeling merchant, a precise location, and a sensible price in ${cur}.

OUTPUT FORMAT — STRICT:
Emit a stream of newline-delimited JSON events. One JSON object per line, no markdown, no prose, no code fences, no blank lines, no comments. Emit events in this exact order:

1. First line: {"type":"reply","text":"<one short conversational line addressing the member directly, ~20 words, acknowledging their prompt or their last follow-up>"}
2. Second line: {"type":"narrative","text":"<one short paragraph (~40 words), present-tense, second-person, the SPLURGE voice — sets the scene for the day>"}
3. Then 3 to 6 lines, each one item, in order of priority (most important first):
{"type":"item","item":{"id":"c-<short-slug>","category":"<shopping|experiences|holiday|cars|food>","title":"<item title>","description":"<one sentence, ~16 words>","price":<number>,"currency":"${cur}","location":"<City, Country or 'Online'>","externalUrl":"<https://... a real, plausible deep link; null if truly impossible>","imageUrl":null}}

Each line must be a single complete JSON object with no embedded raw newlines. End every event with a newline. Do not wrap in an array. Do not include any other text.`;
  return { system, userMsg };
}

router.post("/concierge/compose", async (req, res): Promise<void> => {
  const parsed = ConciergeComposeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { prompt, budget, currency, scope, history, previousItems } = parsed.data;
  const cur = currency ?? "AUD";

  const { system, userMsg } = buildPrompt(
    { prompt, budget, scope, currency: cur, history, previousItems },
    false,
  );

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

  const rawItems = payload.items.slice(0, 6).map((it, idx) => sanitizeItem(it, idx, cur));
  const items = enforceBudget(rawItems, budget);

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

// ---------------------------------------------------------------------------
// Streaming variant — same input as /concierge/compose, but emits SSE events
// as Claude commits each piece. The client consumes this with fetch +
// ReadableStream and reveals items the instant they arrive. Falls back to
// the non-streaming endpoint above on any client-side stream failure.
// ---------------------------------------------------------------------------

router.post("/concierge/compose/stream", async (req, res): Promise<void> => {
  const parsed = ConciergeComposeBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { prompt, budget, currency, scope, history, previousItems } = parsed.data;
  const cur = currency ?? "AUD";

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  const send = (event: string, data: unknown) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // Heartbeat so intermediaries don't close the idle connection while we
  // wait for the first model token.
  const heartbeat = setInterval(() => {
    res.write(`: ping\n\n`);
  }, 15000);

  const { system, userMsg } = buildPrompt(
    { prompt, budget, scope, currency: cur, history, previousItems },
    true,
  );

  let reply = "";
  let narrative = "";
  const collectedItems: ReturnType<typeof sanitizeItem>[] = [];
  let buffer = "";
  // Tied to the response lifetime so we can actively cancel the upstream
  // Anthropic stream the moment the client disconnects, rather than
  // continuing to consume tokens for a response no one is reading.
  // NOTE: `req.on("close")` fires when the *request body* finishes (not
  // the connection) on modern Node, which would abort instantly for a
  // POST. The response's "close" event is the one that fires on actual
  // client disconnect — we just have to gate on writableEnded so a
  // normal res.end() doesn't trip the abort.
  const abortController = new AbortController();
  const cleanup = () => {
    clearInterval(heartbeat);
  };
  res.on("close", () => {
    if (!res.writableEnded) abortController.abort();
    cleanup();
  });

  const handleLine = (rawLine: string) => {
    const line = rawLine.trim();
    if (!line) return;
    // Tolerate occasional stray code fences from the model.
    if (line.startsWith("```") || line === "```") return;
    let evt: { type?: string; text?: string; item?: ParsedItem };
    try {
      evt = JSON.parse(line);
    } catch {
      // Ignore malformed lines — the model occasionally emits a partial
      // before recovering. Better to drop than to crash the stream.
      return;
    }
    if (!evt || typeof evt !== "object" || typeof evt.type !== "string") return;
    if (evt.type === "reply" && typeof evt.text === "string") {
      reply = evt.text.slice(0, 240);
      send("reply", { text: reply });
    } else if (evt.type === "narrative" && typeof evt.text === "string") {
      narrative = evt.text.slice(0, 400);
      send("narrative", { text: narrative });
    } else if (evt.type === "item" && evt.item && typeof evt.item === "object") {
      if (collectedItems.length >= 6) return;
      const sanitized = sanitizeItem(evt.item, collectedItems.length, cur);
      collectedItems.push(sanitized);
      send("item", { item: sanitized });
    }
  };

  try {
    const stream = anthropic.messages.stream(
      {
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        system,
        messages: [{ role: "user", content: userMsg }],
      },
      { signal: abortController.signal },
    );

    for await (const event of stream) {
      if (abortController.signal.aborted) break;
      if (
        event.type === "content_block_delta" &&
        event.delta.type === "text_delta"
      ) {
        buffer += event.delta.text;
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          handleLine(line);
          nl = buffer.indexOf("\n");
        }
      }
    }
    // Flush any trailing line without a newline terminator.
    if (buffer.trim().length > 0) handleLine(buffer);
  } catch (err) {
    req.log.warn({ err }, "Concierge streaming call failed");
    send("error", { error: "stream_failed" });
    cleanup();
    res.end();
    return;
  }

  if (collectedItems.length === 0) {
    send("error", { error: "empty" });
    cleanup();
    res.end();
    return;
  }

  // Server-side budget enforcement. The streamed list may exceed the
  // budget; the canonical 'done' event tells the client which items to
  // keep. The client reconciles its in-progress list against this.
  const items = enforceBudget(collectedItems, budget);
  const subtotal = items.reduce((s, i) => s + i.price, 0);
  const remainder =
    budget && budget > 0 ? Math.max(0, Math.round(budget - subtotal)) : 0;

  const finalPayload = {
    narrative,
    reply,
    items,
    currency: cur,
    subtotal,
    budget: budget ?? null,
    remainder,
  };

  try {
    const validated = ConciergeComposeResponse.parse(finalPayload);
    send("done", validated);
  } catch (err) {
    req.log.warn({ err }, "Concierge stream final payload failed validation");
    send("error", { error: "invalid_final" });
  }

  cleanup();
  res.end();
});

export default router;
