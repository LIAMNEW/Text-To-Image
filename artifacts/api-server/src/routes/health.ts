import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

const router: IRouter = Router();

const ANTHROPIC_BASE_URL = process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL;
const ANTHROPIC_API_KEY = process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY;
const anthropicConfigured = Boolean(ANTHROPIC_API_KEY && ANTHROPIC_BASE_URL);

// Cache the upstream probe so a hot deploy probe loop doesn't hammer
// the Anthropic proxy on every /healthz hit. 30s window is enough to
// catch outages quickly without amplifying load during one.
const ANTHROPIC_CACHE_MS = 30_000;
let anthropicCache: { at: number; ok: boolean } | null = null;

async function probeAnthropic(): Promise<boolean> {
  if (!anthropicConfigured) return false;
  const now = Date.now();
  if (anthropicCache && now - anthropicCache.at < ANTHROPIC_CACHE_MS) {
    return anthropicCache.ok;
  }
  // Lightweight reachability check — any HTTP response from the proxy
  // (including 4xx auth pushback) means the upstream is up. Only a
  // network-level failure or our 1s timeout counts as down.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1000);
  let ok = false;
  try {
    const res = await fetch(`${ANTHROPIC_BASE_URL}/v1/models`, {
      method: "GET",
      headers: {
        "x-api-key": ANTHROPIC_API_KEY ?? "",
        "anthropic-version": "2023-06-01",
      },
      signal: controller.signal,
    });
    ok = res.status > 0 && res.status < 600;
  } catch {
    ok = false;
  } finally {
    clearTimeout(timer);
  }
  anthropicCache = { at: now, ok };
  return ok;
}

async function pingDb(): Promise<boolean> {
  // 750ms cap so a hung DB doesn't stall the deploy probe. We can't
  // cancel pool.connect() once it's started, so when our timeout wins
  // we still attach a release-on-resolve handler to the in-flight
  // connect promise — otherwise a slow-but-eventually-successful
  // connect would leak a client back into the pool unused.
  const connectPromise = pool.connect();
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(() => {
      timedOut = true;
      reject(new Error("db_connect_timeout"));
    }, 750);
  });
  // If the connect resolves AFTER we've already given up, release the
  // orphaned client immediately so it returns to the pool. .catch is
  // a no-op — we already failed the probe via the timeout reject.
  connectPromise
    .then((c) => {
      if (timedOut) c.release();
    })
    .catch(() => {});
  let client;
  try {
    client = await Promise.race([connectPromise, timeout]);
  } catch {
    return false;
  }
  try {
    // Bound the query as well — a hung server can accept a connection
    // and then sit on the SELECT.
    await Promise.race([
      client.query("SELECT 1"),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("db_query_timeout")), 750),
      ),
    ]);
    return true;
  } catch {
    return false;
  } finally {
    client.release();
  }
}

router.get("/healthz", async (req, res) => {
  // Run both probes in parallel — neither depends on the other and we
  // don't want a slow Anthropic round-trip serialized behind a fast
  // local DB ping (or vice versa).
  const [dbOk, anthropicOk] = await Promise.all([
    pingDb().catch((err) => {
      req.log.warn({ err }, "Healthz db ping failed");
      return false;
    }),
    probeAnthropic().catch((err) => {
      req.log.warn({ err }, "Healthz Anthropic probe failed");
      return false;
    }),
  ]);
  const checks = {
    db: dbOk ? ("ok" as const) : ("fail" as const),
    anthropic: anthropicOk ? ("ok" as const) : ("fail" as const),
  };
  const status =
    checks.db === "ok" && checks.anthropic === "ok"
      ? ("ok" as const)
      : ("degraded" as const);
  // We deliberately return 200 even when degraded so deploy traffic
  // still flows; the `status` + `checks` object is for observability,
  // not for cutting the listener out of rotation on a transient blip.
  const data = HealthCheckResponse.parse({ status, checks });
  res.json(data);
});

export default router;
