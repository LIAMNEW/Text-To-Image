// CLI driver for the SPLURGE image-verifier agent.
//
// Calls POST /api/admin/verify-catalog on the running api-server, merges
// the resulting verified URLs into the on-disk overlay, and writes it back.
// The api-server picks up the new overlay on its next restart.
//
// Usage:
//   pnpm --filter @workspace/scripts run verify-images               # all items
//   pnpm --filter @workspace/scripts run verify-images -- exp-mona-overnight
//   pnpm --filter @workspace/scripts run verify-images -- a,b,c
//
// Env:
//   REFRESH_SECRET   required; matches the api-server's REFRESH_SECRET
//   API_BASE         optional; defaults to http://localhost:80 (the proxy)

import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const OVERLAY_PATH = resolve(
  process.cwd(),
  "../artifacts/api-server/src/lib/discounts/sources/verified-images.json",
);

interface Attempt {
  url: string;
  source: string;
  verdict: { matches: boolean; confidence: string; reason: string } | null;
}
interface CatalogResult {
  id: string;
  outcome: "replaced" | "kept" | "rejected" | "no-candidates" | "unverifiable";
  imageUrl: string;
  attempts: Attempt[];
  reasoning: string;
  // True only for "rejected" with vision-verifiable mismatch — i.e. we
  // KNOW the image is wrong. Transport / unsupported-media failures
  // come back with definiteMismatch=false so we don't blank a possibly
  // fine catalog image just because our fetch was flaky.
  definiteMismatch?: boolean;
}
interface CatalogResponse {
  summary: {
    total: number;
    replaced: number;
    kept: number;
    rejected: number;
    noCandidates: number;
    unverifiable?: number;
  };
  results: CatalogResult[];
}

interface OverlayFile {
  $schema?: string;
  items: Record<
    string,
    {
      imageUrl: string;
      verifiedAt: string;
      reasoning?: string;
      source?: string;
      rejected?: boolean;
    }
  >;
}

async function main(): Promise<void> {
  const secret = process.env["REFRESH_SECRET"];
  if (!secret) {
    console.error("REFRESH_SECRET env var is required");
    process.exit(2);
  }
  const base = process.env["API_BASE"] ?? "http://localhost:80";
  const idsArg = process.argv
    .slice(2)
    .filter((a) => a !== "--")
    .join(",")
    .trim();
  const url = new URL("/api/admin/verify-catalog", base);
  if (idsArg) url.searchParams.set("ids", idsArg);

  console.log(`POST ${url.toString()}${idsArg ? ` (ids=${idsArg})` : ""}`);
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  });
  if (!res.ok) {
    const body = await res.text();
    console.error(`HTTP ${res.status}: ${body.slice(0, 500)}`);
    process.exit(1);
  }
  const data = (await res.json()) as CatalogResponse;

  const now = new Date().toISOString();
  const existingRaw = await readFile(OVERLAY_PATH, "utf8");
  const existing = JSON.parse(existingRaw) as OverlayFile;
  const overlay: OverlayFile = {
    $schema: existing.$schema,
    items: { ...(existing.items ?? {}) },
  };

  for (const r of data.results) {
    const line = `  ${r.outcome.padEnd(13)} ${r.id}  — ${r.reasoning}`;
    console.log(line);
    if (r.outcome === "replaced" || r.outcome === "kept") {
      const winningAttempt = r.attempts.find((a) => a.url === r.imageUrl);
      overlay.items[r.id] = {
        imageUrl: r.imageUrl,
        verifiedAt: now,
        reasoning: r.reasoning,
        source: winningAttempt?.source,
      };
    } else if (r.outcome === "rejected" && r.definiteMismatch) {
      // Vision saw the current image and decided it doesn't depict the
      // offer. Blank the imageUrl so the SPLURGE typographic placeholder
      // renders instead of a wrong photo. The reasoning is preserved so
      // a human can pick a real image later.
      overlay.items[r.id] = {
        imageUrl: "",
        verifiedAt: now,
        reasoning: r.reasoning,
        rejected: true,
      };
    }
    // For "no-candidates" / "unverifiable" / non-definite "rejected" we
    // intentionally leave the overlay untouched. Blanking on a transport
    // failure (CDN 404, AVIF, timeout) would over-claim a mismatch we
    // never actually verified. Re-run after fixing the fetch path.
  }

  await writeFile(OVERLAY_PATH, JSON.stringify(overlay, null, 2) + "\n");
  console.log("");
  console.log(
    `Done. total=${data.summary.total} replaced=${data.summary.replaced} kept=${data.summary.kept} rejected=${data.summary.rejected} no-candidates=${data.summary.noCandidates}`,
  );
  console.log(`Overlay written: ${OVERLAY_PATH}`);
  console.log(
    "Restart `artifacts/api-server: API Server` to serve the updated images.",
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
