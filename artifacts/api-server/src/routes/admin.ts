import { Router, type IRouter } from "express";
import { refreshAllPrices } from "../lib/price-refresh";

const router: IRouter = Router();

router.post("/admin/refresh-prices", async (req, res): Promise<void> => {
  const expected = process.env["REFRESH_SECRET"];
  if (!expected) {
    res.status(503).json({ error: "REFRESH_SECRET not configured on server" });
    return;
  }
  const auth = req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token || token !== expected) {
    res.status(401).json({ error: "Unauthorized" });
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

export default router;
