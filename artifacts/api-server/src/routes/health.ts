import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { pool } from "@workspace/db";

const router: IRouter = Router();

// Cache the Anthropic env check on boot — it doesn't change at runtime
// and we don't want every probe doing string lookups in process.env.
const anthropicConfigured = Boolean(
  process.env.AI_INTEGRATIONS_ANTHROPIC_API_KEY &&
    process.env.AI_INTEGRATIONS_ANTHROPIC_BASE_URL,
);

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
  let dbOk = false;
  try {
    dbOk = await pingDb();
  } catch (err) {
    req.log.warn({ err }, "Healthz db ping failed");
  }
  const checks = {
    db: dbOk ? ("ok" as const) : ("fail" as const),
    anthropic: anthropicConfigured ? ("ok" as const) : ("fail" as const),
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
