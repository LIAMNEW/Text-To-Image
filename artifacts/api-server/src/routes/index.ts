import { Router, type IRouter } from "express";
import healthRouter from "./health";
import calibrationRouter from "./calibration";
import stackRouter from "./stack";
import spendRouter from "./spend";
import adminRouter from "./admin";
import conciergeRouter from "./concierge";
import discountsRouter from "./discounts";
import receiptsRouter from "./receipts";

const router: IRouter = Router();

router.use(healthRouter);
router.use(calibrationRouter);
router.use(stackRouter);
router.use(spendRouter);
router.use(adminRouter);
router.use(conciergeRouter);
router.use(discountsRouter);
router.use(receiptsRouter);

export default router;
