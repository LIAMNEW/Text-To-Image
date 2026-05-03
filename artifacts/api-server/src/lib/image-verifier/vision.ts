import { anthropic } from "@workspace/integrations-anthropic-ai";
import { logger } from "../logger";

const FETCH_TIMEOUT_MS = 10000;
const MAX_IMAGE_BYTES = 4_500_000; // ~4.5 MB hard cap pre-base64
const SUPPORTED_MEDIA = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
]);

interface FetchedImage {
  data: string; // base64
  mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp";
}

async function fetchImageAsBase64(
  url: string,
): Promise<FetchedImage | null> {
  // Some image CDNs (Unsplash) honour ?w=… for sizing — keep payload small.
  let target = url;
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("unsplash.com") && !u.searchParams.has("w")) {
      u.searchParams.set("w", "1024");
      u.searchParams.set("q", "70");
      target = u.toString();
    }
  } catch {
    return null;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(target, {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "user-agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        // Anthropic vision only supports jpeg/png/gif/webp, so we
        // explicitly do NOT advertise avif — Unsplash and other modern
        // CDNs will happily serve avif if we ask for it, and we'd then
        // have to discard the response.
        accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.5",
        // Some CDNs (notably Unsplash) start serving HTML error pages
        // when they don't see a referer or when they think we're a bot.
        // A neutral referer keeps them happy.
        referer: new URL(target).origin + "/",
      },
    });
    if (!res.ok) {
      logger.warn(
        { url: target, status: res.status },
        "image-verifier: fetch non-2xx",
      );
      return null;
    }
    const rawCt = res.headers.get("content-type") ?? "";
    const ct = rawCt.split(";")[0]?.trim().toLowerCase() ?? "";
    if (!SUPPORTED_MEDIA.has(ct)) {
      logger.warn(
        { url: target, contentType: rawCt },
        "image-verifier: unsupported content-type",
      );
      return null;
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) {
      logger.warn(
        { url: target, bytes: buf.byteLength },
        "image-verifier: empty or oversized image",
      );
      return null;
    }
    return {
      data: Buffer.from(buf).toString("base64"),
      mediaType: ct as FetchedImage["mediaType"],
    };
  } catch (err) {
    logger.warn(
      { url: target, err: (err as Error).message },
      "image-verifier: fetch threw",
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// Ask Claude vision whether a candidate image plausibly depicts the
// thing described by the SPLURGE catalog row. The merchant's own
// og:image is usually right, but a surprising number of editorial
// sites fall back to a generic hero (palm trees, a pool, a logo) and
// we'd rather show a typographic placeholder than a wrong image.

export interface VisionVerdict {
  matches: boolean;
  confidence: "high" | "medium" | "low";
  reason: string;
  // True when Claude actually saw the image and rendered a verdict.
  // False for transport failures (couldn't fetch bytes, unsupported
  // media type, malformed JSON from the model). Callers MUST use this
  // to distinguish "definite mismatch" (verifiable=true, matches=false)
  // from "couldn't tell" (verifiable=false). Blanking a catalog
  // imageUrl is only safe in the former case.
  verifiable: boolean;
}

export interface VisionInput {
  imageUrl: string;
  title: string;
  description: string;
  merchant: string;
  location: string;
  category: string;
}

const SYSTEM = [
  "You are SPLURGE's image verifier. SPLURGE is an editorial swipe-shopping app.",
  "Given a candidate hero image and a catalog row, decide whether the image",
  "plausibly depicts the specific thing in the row (the actual hotel /",
  "experience / product / car), versus an obviously-wrong stock photo of a",
  "different place or category.",
  "",
  "Be permissive: a generic close-up that fits the mood (e.g. a steaming",
  "espresso cup for a Lisbon weekend) is acceptable. Be strict only when the",
  "image is clearly the wrong place / wrong category / a logo or screenshot.",
  "",
  "Reply with a single JSON object and nothing else:",
  '  {"matches": true|false, "confidence": "high"|"medium"|"low", "reason": "<= 200 chars"}',
].join("\n");

export async function visionVerify(
  input: VisionInput,
): Promise<VisionVerdict> {
  const userText = [
    `Title: ${input.title}`,
    `Description: ${input.description}`,
    `Merchant: ${input.merchant}`,
    `Location: ${input.location}`,
    `Category: ${input.category}`,
    "",
    "Does the attached image plausibly depict the specific thing above?",
  ].join("\n");

  // The Replit-proxied Anthropic endpoint (Vertex) rejects `source.type: "url"`,
  // so we fetch the image server-side and ship base64 bytes instead. We cap
  // the body at 4 MB and the dimension via `?w=1024` where the host respects
  // it (Unsplash does), to keep token counts and latency reasonable.
  const fetched = await fetchImageAsBase64(input.imageUrl);
  if (!fetched) {
    return {
      matches: false,
      confidence: "low",
      reason: "Could not fetch candidate image bytes",
      verifiable: false,
    };
  }
  const message = await anthropic.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 300,
    system: SYSTEM,
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image",
            source: {
              type: "base64",
              media_type: fetched.mediaType,
              data: fetched.data,
            },
          },
          { type: "text", text: userText },
        ],
      },
    ],
  });

  const block = message.content[0];
  const text = block && block.type === "text" ? block.text : "";
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      matches: false,
      confidence: "low",
      reason: "Vision call returned no JSON",
      verifiable: false,
    };
  }
  try {
    const parsed = JSON.parse(jsonMatch[0]) as Partial<VisionVerdict>;
    return {
      matches: Boolean(parsed.matches),
      confidence:
        parsed.confidence === "high" ||
        parsed.confidence === "medium" ||
        parsed.confidence === "low"
          ? parsed.confidence
          : "low",
      reason: String(parsed.reason ?? "").slice(0, 240),
      verifiable: true,
    };
  } catch {
    return {
      matches: false,
      confidence: "low",
      reason: "Vision returned malformed JSON",
      verifiable: false,
    };
  }
}
