import { Router, type IRouter } from "express";
import { GetDiscountsBody, GetDiscountsResponse } from "@workspace/api-zod";
import { filterDiscounts, getDiscounts } from "../lib/discounts/agent";

const router: IRouter = Router();

router.post("/discounts", async (req, res): Promise<void> => {
  const parsed = GetDiscountsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const { scope, budget, category, excludeIds, limit } = parsed.data;

  let all;
  try {
    all = await getDiscounts();
  } catch (err) {
    req.log.error({ err }, "Discount discovery failed");
    res.status(503).json({ error: "Discount agent unavailable" });
    return;
  }

  const filtered = filterDiscounts(all, {
    scope: (scope as "local" | "national" | "international") ?? "national",
    budget: budget ?? null,
    category: category ?? null,
    excludeIds: excludeIds ?? [],
    limit: limit ?? 30,
  });

  res.json(GetDiscountsResponse.parse(filtered));
});

export default router;
