import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import compression from "compression";
import rateLimit from "express-rate-limit";
import pinoHttp from "pino-http";
import router from "./routes";
import { sharedPageRouter } from "./routes/receipts";
import { logger } from "./lib/logger";

const app: Express = express();

// Behind Replit's reverse proxy / shared mTLS proxy.
app.set("trust proxy", 1);
app.disable("x-powered-by");

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Security headers. CSP is owned by the frontend host, so we leave it off here.
app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
    crossOriginEmbedderPolicy: false,
  }),
);

app.use(compression());
app.use(cors());
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true, limit: "256kb" }));

// Global API rate limit: shapes traffic against runaway clients.
const globalLimiter = rateLimit({
  windowMs: 60_000,
  max: 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many requests" },
  // Health checks should never be throttled.
  skip: (req) => req.path === "/healthz",
});
app.use("/api", globalLimiter);

// Tighter limit on the AI-backed concierge endpoint.
const conciergeLimiter = rateLimit({
  windowMs: 60_000,
  max: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Slow down — the concierge is composing." },
});
app.use("/api/concierge", conciergeLimiter);

// Tight limit on the manual price refresh trigger.
const adminLimiter = rateLimit({
  windowMs: 60_000,
  max: 6,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Too many refresh attempts" },
});
app.use("/api/admin", adminLimiter);

app.use("/api", router);

// Server-rendered shared-receipt pages live at the bare /r prefix so
// social-media crawlers receive per-slug og:* metadata without executing
// any client JS. The api-server's artifact.toml claims /r alongside /api.
app.use(sharedPageRouter);

// 404 for unknown /api routes
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// Centralized error handler — never leak stacks to clients.
app.use((err: unknown, req: Request, res: Response, _next: NextFunction): void => {
  const e = err as { status?: number; statusCode?: number; message?: string; type?: string };
  const status =
    typeof e.status === "number"
      ? e.status
      : typeof e.statusCode === "number"
        ? e.statusCode
        : 500;
  if (e.type === "entity.too.large") {
    res.status(413).json({ error: "Payload too large" });
    return;
  }
  req.log?.error({ err }, "Unhandled error");
  res.status(status).json({ error: status >= 500 ? "Internal server error" : e.message ?? "Bad request" });
});

export default app;
