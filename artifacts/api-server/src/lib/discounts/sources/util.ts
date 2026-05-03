import { logger } from "../../logger";

const FETCH_TIMEOUT_MS = 5000;
const ROBOTS_TTL_MS = 1000 * 60 * 60 * 6;
const USER_AGENT =
  "SplurgeBot/1.0 (+https://splurge.example.com; contact@splurge.example.com)";

// Shared per-host rate limit: at most one outbound request to any
// given host every MIN_HOST_INTERVAL_MS, queued across ALL sources
// (so two sources targeting the same host don't double-up). This is
// in addition to each source's own MIN_INTERVAL_MS cooldown.
const MIN_HOST_INTERVAL_MS = 1500;
const hostNextAllowedAt = new Map<string, number>();
const hostQueue = new Map<string, Promise<void>>();

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// Returns a per-acquisition release function so concurrent fetches to
// different hosts (or the same host) cannot interfere with each
// other's release tokens. Acquisitions for the same host are serialized
// through a per-host promise chain; once it's our turn, we wait out
// the MIN_HOST_INTERVAL_MS cooldown and then hand the slot to the
// caller until they invoke release().
async function acquireHostSlot(url: string): Promise<() => void> {
  const host = hostOf(url);
  const prev = hostQueue.get(host) ?? Promise.resolve();

  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });

  let started!: () => void;
  const startSignal = new Promise<void>((r) => {
    started = r;
  });

  const chained = prev.then(async () => {
    const waitUntil = hostNextAllowedAt.get(host) ?? 0;
    const wait = waitUntil - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    hostNextAllowedAt.set(host, Date.now() + MIN_HOST_INTERVAL_MS);
    started();
    await held;
  });
  hostQueue.set(host, chained);

  await startSignal;
  return release;
}

const robotsCache = new Map<string, { allowed: boolean; checkedAt: number }>();

interface FetchOptions {
  url: string;
  robotsUrl: string;
  path: string;
  accept: string;
}

export async function fetchWithGuardrails(opts: FetchOptions): Promise<string | null> {
  if (!(await checkRobots(opts.robotsUrl, opts.path))) {
    logger.debug({ url: opts.url }, "robots.txt disallows fetch — skipping");
    return null;
  }
  const release = await acquireHostSlot(opts.url);
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(opts.url, {
        signal: ctrl.signal,
        headers: { "user-agent": USER_AGENT, accept: opts.accept },
      });
      if (!res.ok) {
        logger.debug({ url: opts.url, status: res.status }, "non-OK status");
        return null;
      }
      return await res.text();
    } finally {
      clearTimeout(t);
    }
  } catch (err) {
    logger.debug({ err, url: opts.url }, "fetch failed");
    return null;
  } finally {
    release();
  }
}

const robotsTextCache = new Map<string, { text: string | null; checkedAt: number }>();

async function fetchRobotsText(robotsUrl: string): Promise<string | null> {
  const cached = robotsTextCache.get(robotsUrl);
  if (cached && Date.now() - cached.checkedAt < ROBOTS_TTL_MS) return cached.text;
  // One retry with a short backoff to absorb transient network blips
  // before we treat the host as disallowed and fall back to curated.
  const attempts = [0, 400];
  let text: string | null = null;
  for (const delay of attempts) {
    if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(robotsUrl, {
          signal: ctrl.signal,
          headers: { "user-agent": USER_AGENT },
        });
        if (res.ok) {
          text = await res.text();
          break;
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      // try again on the next iteration if any attempts remain
    }
  }
  robotsTextCache.set(robotsUrl, { text, checkedAt: Date.now() });
  return text;
}

async function checkRobots(robotsUrl: string, path: string): Promise<boolean> {
  // Cache key by (robotsUrl, path) so multiple paths under one host
  // are evaluated independently against the same robots.txt body.
  const key = `${robotsUrl}::${path}`;
  const cached = robotsCache.get(key);
  if (cached && Date.now() - cached.checkedAt < ROBOTS_TTL_MS) return cached.allowed;
  const text = await fetchRobotsText(robotsUrl);
  // If we couldn't fetch robots.txt, treat as disallowed (conservative).
  const allowed = text === null ? false : isPathAllowed(text, path);
  robotsCache.set(key, { allowed, checkedAt: Date.now() });
  return allowed;
}

function isPathAllowed(robotsTxt: string, path: string): boolean {
  const lines = robotsTxt.split(/\r?\n/);
  let inStar = false;
  const disallows: string[] = [];
  for (const raw of lines) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).toLowerCase().trim();
    const val = line.slice(idx + 1).trim();
    if (key === "user-agent") {
      inStar = val === "*";
    } else if (inStar && key === "disallow") {
      if (val) disallows.push(val);
    }
  }
  return !disallows.some((d) => path.startsWith(d));
}

export function pickTag(xml: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const v = xml.match(re)?.[1];
  if (!v) return null;
  return v.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim();
}

export function stripTags(s: string): string {
  return s
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function slug(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

export function parsePricesFromText(text: string): { original: number; discounted: number } | null {
  const wasMatch = text.match(/\$\s*([\d,]+(?:\.\d{1,2})?)\s*\(?(?:was|orig|rrp|usually)\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (wasMatch) {
    const d = num(wasMatch[1]);
    const o = num(wasMatch[2]);
    if (d > 0 && o > d) return { original: o, discounted: d };
  }
  const normallyMatch = text.match(/\$\s*([\d,]+(?:\.\d{1,2})?)[^$]*?(?:normally|usually|down from)\s*\$\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (normallyMatch) {
    const d = num(normallyMatch[1]);
    const o = num(normallyMatch[2]);
    if (d > 0 && o > d) return { original: o, discounted: d };
  }
  const pctMatch = text.match(/(\d{1,2})%\s*off[^$]*?\$\s*([\d,]+(?:\.\d{1,2})?)/i);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    const d = num(pctMatch[2]);
    if (pct > 0 && pct < 90 && d > 0) {
      const o = Math.round(d / (1 - pct / 100));
      return { original: o, discounted: d };
    }
  }
  return null;
}

function num(s: string): number {
  return Number(s.replace(/,/g, ""));
}
