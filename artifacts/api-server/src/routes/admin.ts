import { Router, type IRouter } from "express";
import { refreshAllPrices } from "../lib/price-refresh";
import { verifyItemImage, type VerifyResult } from "../lib/image-verifier";
import { getCuratedItems } from "../lib/discounts/sources/curated";

const router: IRouter = Router();

function checkAuth(req: { header(k: string): string | undefined }): string | null {
  const expected = process.env["REFRESH_SECRET"];
  if (!expected) return "REFRESH_SECRET not configured on server";
  const auth = req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || token !== expected) return "Unauthorized";
  return null;
}

router.post("/admin/refresh-prices", async (req, res): Promise<void> => {
  const err = checkAuth(req);
  if (err) {
    res.status(err === "Unauthorized" ? 401 : 503).json({ error: err });
    return;
  }
  try {
    const summary = await refreshAllPrices();
    res.json(summary);
  } catch (err) {
    req.log.error({ err }, "Manual price refresh failed");
    res.status(500).json({ error: "Refresh failed" });
  }
});

// Verify a single item by curated id. Returns the verifier's full audit so
// the caller can decide whether to persist the new URL into the overlay.
router.post("/admin/verify-image/:id", async (req, res): Promise<void> => {
  const err = checkAuth(req);
  if (err) {
    res.status(err === "Unauthorized" ? 401 : 503).json({ error: err });
    return;
  }
  const id = req.params["id"];
  const item = getCuratedItems().find((i) => i.id === id);
  if (!item) {
    res.status(404).json({ error: "Unknown curated item id" });
    return;
  }
  try {
    const result = await verifyItemImage({
      title: item.title,
      description: item.description,
      merchant: item.merchant,
      location: item.location,
      category: item.category,
      externalUrl: item.externalUrl,
      currentImageUrl: item.imageUrl,
    });
    res.json({ id, ...result });
  } catch (err) {
    req.log.error({ err, id }, "verify-image failed");
    res.status(500).json({ error: "Verification failed" });
  }
});

// Verify the whole curated catalog (or a subset by ?ids=a,b,c). This is the
// endpoint the bulk CLI script calls. Items are processed sequentially to
// stay polite with both Anthropic and merchant servers.
router.post("/admin/verify-catalog", async (req, res): Promise<void> => {
  const err = checkAuth(req);
  if (err) {
    res.status(err === "Unauthorized" ? 401 : 503).json({ error: err });
    return;
  }
  const idsParam = (req.query["ids"] as string | undefined)?.trim();
  const onlyIds = idsParam ? new Set(idsParam.split(",").map((s) => s.trim())) : null;
  const items = getCuratedItems().filter(
    (i) => !onlyIds || onlyIds.has(i.id),
  );

  const results: Array<{ id: string } & VerifyResult> = [];
  for (const item of items) {
    try {
      const result = await verifyItemImage({
        title: item.title,
        description: item.description,
        merchant: item.merchant,
        location: item.location,
        category: item.category,
        externalUrl: item.externalUrl,
        currentImageUrl: item.imageUrl,
      });
      results.push({ id: item.id, ...result });
      req.log.info(
        { id: item.id, outcome: result.outcome },
        "image verified",
      );
    } catch (e) {
      req.log.error({ err: e, id: item.id }, "verify-catalog item failed");
      results.push({
        id: item.id,
        outcome: "no-candidates",
        imageUrl: item.imageUrl,
        attempts: [],
        reasoning: "verifier threw",
        definiteMismatch: false,
      });
    }
  }

  const summary = {
    total: results.length,
    replaced: results.filter((r) => r.outcome === "replaced").length,
    kept: results.filter((r) => r.outcome === "kept").length,
    rejected: results.filter((r) => r.outcome === "rejected").length,
    noCandidates: results.filter((r) => r.outcome === "no-candidates").length,
  };
  res.json({ summary, results });
});

export default router;
