import app from "./app";
import { logger } from "./lib/logger";
import { startPriceRefreshSchedule } from "./lib/price-refresh";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const server = app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  startPriceRefreshSchedule();
});

server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;
const shutdown = (signal: string, exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down");
  server.close((err) => {
    if (err) {
      logger.error({ err }, "Error during shutdown");
      process.exit(1);
    }
    process.exit(exitCode);
  });
  // Hard exit if close hangs
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

// After uncaughtException, Node's state is undefined — log and exit.
// The process manager (workflow / deploy) will restart us cleanly.
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "uncaughtException — terminating");
  shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (reason) => {
  logger.fatal({ err: reason }, "unhandledRejection — terminating");
  shutdown("unhandledRejection", 1);
});
