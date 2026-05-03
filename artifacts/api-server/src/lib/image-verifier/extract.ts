// Extract candidate hero-image URLs from a merchant page.
//
// Strategy, in priority order:
//   1. <meta property="og:image"> / og:image:secure_url
//   2. <meta name="twitter:image">
//   3. JSON-LD `image` on the most specific Schema.org type we recognise
//      (Hotel, LodgingBusiness, TouristAttraction, Product, Event …)
//   4. <link rel="image_src">
//
// Returns absolute URLs only (resolved against the page URL), de-duped,
// in priority order. The merchant's own choice is treated as authoritative
// — we *only* fall back to web image search if extraction yields nothing
// (handled by the orchestrator, not here).

const FETCH_TIMEOUT_MS = 8000;
// Many merchant sites (and edge networks like Cloudflare) serve very
// different responses to bot-shaped user agents — sometimes 403, sometimes
// a stripped page with no og:image. We send a real-looking browser UA so
// the metadata we get back is the same metadata Facebook / Twitter would
// see when crawling the page for a share preview.
const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface Candidate {
  url: string;
  source:
    | "og:image"
    | "og:image:secure_url"
    | "twitter:image"
    | "json-ld"
    | "link:image_src"
    | "img-tag";
}

// Extract candidates from the given page URL AND, separately, the
// merchant's homepage. The orchestrator tries page candidates first
// (most specific to the offer), then falls back to origin candidates
// (often a stronger brand hero) before giving up. We keep the two
// lists distinct so the orchestrator can stage them, instead of
// crowding higher-quality origin candidates out of the page-first cap.
export interface StagedCandidates {
  page: Candidate[];
  origin: Candidate[];
}
export async function extractCandidatesFromMerchant(
  pageUrl: string,
): Promise<StagedCandidates> {
  const page = await extractCandidatesFromPage(pageUrl);
  let origin: string | null = null;
  try {
    const u = new URL(pageUrl);
    const root = u.origin + "/";
    if (root !== pageUrl) origin = root;
  } catch {
    // pageUrl was not parseable; nothing to do.
  }
  const originList = origin ? await extractCandidatesFromPage(origin) : [];
  // De-dupe: any URL already in `page` should not appear in `origin`.
  const seen = new Set(page.map((c) => c.url));
  const dedupedOrigin = originList.filter((c) => !seen.has(c.url));
  return { page, origin: dedupedOrigin };
}

// Source-priority order used to sort within a page (lower = better).
const SOURCE_RANK: Record<Candidate["source"], number> = {
  "og:image:secure_url": 0,
  "og:image": 1,
  "twitter:image": 2,
  "json-ld": 3,
  "link:image_src": 4,
  "img-tag": 5,
};

export function sortByPriority(candidates: Candidate[]): Candidate[] {
  // Stable-sort by rank so the orchestrator sees the most authoritative
  // sources first, regardless of the order the regexes happened to find
  // them in the HTML.
  return [...candidates].sort(
    (a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source],
  );
}

export async function extractCandidatesFromPage(
  pageUrl: string,
): Promise<Candidate[]> {
  const html = await fetchHtml(pageUrl);
  if (!html) return [];

  const found: Candidate[] = [];
  const seen = new Set<string>();
  const push = (raw: string | undefined, source: Candidate["source"]) => {
    if (!raw) return;
    const abs = absolutize(raw, pageUrl);
    if (!abs) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    found.push({ url: abs, source });
  };

  // Walk all <meta> tags once with a permissive matcher; attribute order
  // varies wildly across CMSes so we capture both attributes per tag and
  // dispatch by name/property.
  const metaRe =
    /<meta\b[^>]*?(?:name|property)\s*=\s*["']([^"']+)["'][^>]*?content\s*=\s*["']([^"']*)["'][^>]*>|<meta\b[^>]*?content\s*=\s*["']([^"']*)["'][^>]*?(?:name|property)\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = metaRe.exec(html))) {
    const key = (mm[1] ?? mm[4] ?? "").toLowerCase();
    const value = mm[2] ?? mm[3] ?? "";
    if (key === "og:image" || key === "og:image:url") push(value, "og:image");
    else if (key === "og:image:secure_url")
      push(value, "og:image:secure_url");
    else if (key === "twitter:image" || key === "twitter:image:src")
      push(value, "twitter:image");
  }

  // JSON-LD blocks. Pull out anything with `image` on relevant @types.
  // Walked BEFORE <img>-tag scraping so structured data wins on the
  // ordered list (the orchestrator also re-sorts by source priority,
  // but doing it here keeps the de-dupe set behaving the way you'd
  // expect when reading the function top-to-bottom).
  const jsonLdRe =
    /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let jm: RegExpExecArray | null;
  while ((jm = jsonLdRe.exec(html))) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripJsonComments(jm[1] ?? ""));
    } catch {
      continue;
    }
    walkJsonLd(parsed, (img) => push(img, "json-ld"));
  }

  // <link rel="image_src">
  const linkRe =
    /<link\b[^>]*?rel\s*=\s*["']image_src["'][^>]*?href\s*=\s*["']([^"']+)["'][^>]*>/gi;
  let lm: RegExpExecArray | null;
  while ((lm = linkRe.exec(html))) push(lm[1], "link:image_src");

  // <img> tags from the page body. Many merchant sites (Cape Lodge,
  // boutique hotels, gallery-style sites) don't bother with og:image but
  // do hardcode hero/gallery photos in static markup. We only consider
  // images that look "hero-sized" — width hint >= 600 OR a typical hero
  // path keyword — and skip anything that looks like a logo, icon, or
  // pixel tracker. Vision then sorts wheat from chaff.
  const imgRe = /<img\b[^>]*>/gi;
  let im: RegExpExecArray | null;
  let imgCount = 0;
  while ((im = imgRe.exec(html)) && imgCount < 20) {
    const tag = im[0];
    const src = matchAttr(tag, "src");
    const widthAttr = matchAttr(tag, "width");
    const width = widthAttr ? parseInt(widthAttr, 10) : NaN;
    const lower = (src ?? "").toLowerCase();
    if (!src) continue;
    if (lower.endsWith(".svg")) continue;
    if (
      lower.includes("logo") ||
      lower.includes("icon") ||
      lower.includes("/favicon") ||
      lower.includes("sprite") ||
      lower.includes("pixel.gif") ||
      lower.includes("data:image")
    )
      continue;
    const heroKeyword =
      /\/(hero|gallery|banner|cover|feature|hotel|villa|suite|pavilion|exterior|interior|view)/i.test(
        lower,
      );
    const looksLargeEnough = (Number.isFinite(width) && width >= 600) || heroKeyword;
    if (!looksLargeEnough) continue;
    push(src, "img-tag");
    imgCount++;
  }

  return found;
}

async function fetchHtml(url: string): Promise<string | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal,
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
      },
    });
    // Parse HTML even on non-2xx responses: sites like mona.net.au return
    // 404 for some sub-pages but still ship a complete <head> with a valid
    // og:image we can use. Hard fail only on 5xx and on non-HTML bodies.
    if (res.status >= 500) return null;
    const ct = res.headers.get("content-type") ?? "";
    if (!ct.includes("html")) return null;
    // Cap: 2 MB is plenty for <head>; keeps memory bounded against
    // accidentally fetching a video gallery page or similar.
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 2_000_000) {
      return new TextDecoder("utf-8", { fatal: false }).decode(
        buf.slice(0, 2_000_000),
      );
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(buf);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function matchAttr(tag: string, name: string): string | undefined {
  const re = new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i");
  const m = tag.match(re);
  return m ? m[1] : undefined;
}

function absolutize(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed, base);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    return u.toString();
  } catch {
    return null;
  }
}

function stripJsonComments(s: string): string {
  // Some sites wrap JSON-LD in HTML comments to escape it.
  return s.replace(/^\s*<!--/, "").replace(/-->\s*$/, "").trim();
}

const RELEVANT_TYPES = new Set(
  [
    "Product",
    "Offer",
    "AggregateOffer",
    "Hotel",
    "LodgingBusiness",
    "Resort",
    "BedAndBreakfast",
    "Restaurant",
    "Event",
    "MusicEvent",
    "TouristAttraction",
    "TouristTrip",
    "TouristDestination",
    "Place",
    "LocalBusiness",
    "Movie",
    "TVEpisode",
    "Service",
    "Trip",
  ].map((s) => s.toLowerCase()),
);

function walkJsonLd(node: unknown, onImage: (url: string) => void): void {
  if (!node) return;
  if (Array.isArray(node)) {
    for (const child of node) walkJsonLd(child, onImage);
    return;
  }
  if (typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  const type = obj["@type"];
  const types = Array.isArray(type) ? type : type ? [type] : [];
  const isRelevant = types.some(
    (t) => typeof t === "string" && RELEVANT_TYPES.has(t.toLowerCase()),
  );
  if (isRelevant && "image" in obj) {
    extractImageField(obj["image"], onImage);
  }
  // Always recurse so nested @graph / mainEntity blocks are reached.
  for (const v of Object.values(obj)) walkJsonLd(v, onImage);
}

function extractImageField(
  v: unknown,
  onImage: (url: string) => void,
): void {
  if (!v) return;
  if (typeof v === "string") {
    onImage(v);
    return;
  }
  if (Array.isArray(v)) {
    for (const x of v) extractImageField(x, onImage);
    return;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    // Schema.org ImageObject
    if (typeof o["url"] === "string") onImage(o["url"] as string);
    if (typeof o["contentUrl"] === "string")
      onImage(o["contentUrl"] as string);
  }
}
