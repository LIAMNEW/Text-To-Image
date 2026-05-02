import { Router, type IRouter } from "express";
import healthRouter from "./health";
import calibrationRouter from "./calibration";
import stackRouter from "./stack";
import spendRouter from "./spend";

const router: IRouter = Router();

router.use(healthRouter);
router.use(calibrationRouter);
router.use(stackRouter);
router.use(spendRouter);

export default router;
