import {
  extractCandidatesFromMerchant,
  sortByPriority,
  type Candidate,
} from "./extract";
import { visionVerify, type VisionVerdict } from "./vision";

export type { Candidate, VisionVerdict };

export interface VerifyInput {
  title: string;
  description: string;
  merchant: string;
  location: string;
  category: string;
  externalUrl: string;
  currentImageUrl: string;
}

export interface CandidateAttempt extends Candidate {
  verdict: VisionVerdict | null; // null = not yet checked / skipped
}

export type VerifyOutcome =
  | "replaced" // we found a strictly better match on the merchant page
  | "kept" // current image already verified as a match
  | "rejected" // current image was a DEFINITE mismatch (vision saw it)
  | "no-candidates" // couldn't reach any image we could verify either way
  | "unverifiable"; // candidates existed but vision couldn't see any of them

export interface VerifyResult {
  outcome: VerifyOutcome;
  imageUrl: string; // the URL the catalog should serve
  attempts: CandidateAttempt[]; // ordered: candidates first, current last
  reasoning: string; // top-line, ~200 chars
  // True only when the catalog should blank the imageUrl. Set when
  // outcome === "rejected" with verifiable=true matches=false. The CLI
  // uses this to decide whether to overwrite the overlay with "".
  definiteMismatch: boolean;
}

const MAX_PAGE_CANDIDATES = 6;
const MAX_ORIGIN_CANDIDATES = 4;

// Strategy:
//   1. Try the offer page's own candidates (sorted by source priority).
//   2. If none of those match, try the merchant homepage's candidates.
//   3. If still nothing, vision-check the CURRENT imageUrl as a "keep".
//   4. Only mark "rejected" when vision *successfully looked at the current
//      image* and decided it didn't match. Transport failures fall to
//      "no-candidates" / "unverifiable" so the CLI knows not to clobber.
export async function verifyItemImage(
  input: VerifyInput,
): Promise<VerifyResult> {
  const staged = await extractCandidatesFromMerchant(input.externalUrl);
  const pageCandidates = sortByPriority(staged.page).slice(
    0,
    MAX_PAGE_CANDIDATES,
  );
  const originCandidates = sortByPriority(staged.origin).slice(
    0,
    MAX_ORIGIN_CANDIDATES,
  );
  const totalExtracted = pageCandidates.length + originCandidates.length;

  const attempts: CandidateAttempt[] = [];

  // Stage 1+2: page candidates, then origin (homepage) candidates. Earlier
  // matches win because they're more specific to the offer.
  for (const c of [...pageCandidates, ...originCandidates]) {
    if (c.url === input.currentImageUrl) continue; // dedupe vs. current
    const verdict = await safeVerify({
      imageUrl: c.url,
      title: input.title,
      description: input.description,
      merchant: input.merchant,
      location: input.location,
      category: input.category,
    });
    attempts.push({ ...c, verdict });
    if (
      verdict &&
      verdict.verifiable &&
      verdict.matches &&
      verdict.confidence !== "low"
    ) {
      return {
        outcome: "replaced",
        imageUrl: c.url,
        attempts,
        reasoning: `${c.source}: ${verdict.reason}`,
        definiteMismatch: false,
      };
    }
  }

  // Stage 3: re-verify the current image so we don't replace a perfectly
  // fine existing photo just because the merchant page didn't expose a
  // better one.
  const currentVerdict = input.currentImageUrl
    ? await safeVerify({
        imageUrl: input.currentImageUrl,
        title: input.title,
        description: input.description,
        merchant: input.merchant,
        location: input.location,
        category: input.category,
      })
    : null;
  if (input.currentImageUrl) {
    attempts.push({
      url: input.currentImageUrl,
      source: "og:image", // placeholder source label for the kept entry
      verdict: currentVerdict,
    });
  }

  if (currentVerdict && currentVerdict.verifiable && currentVerdict.matches) {
    return {
      outcome: "kept",
      imageUrl: input.currentImageUrl,
      attempts,
      reasoning: `kept current: ${currentVerdict.reason}`,
      definiteMismatch: false,
    };
  }

  if (
    currentVerdict &&
    currentVerdict.verifiable &&
    !currentVerdict.matches
  ) {
    return {
      outcome: "rejected",
      imageUrl: input.currentImageUrl,
      attempts,
      reasoning: currentVerdict.reason,
      definiteMismatch: true,
    };
  }

  if (totalExtracted === 0 && !currentVerdict?.verifiable) {
    return {
      outcome: "no-candidates",
      imageUrl: input.currentImageUrl,
      attempts,
      reasoning:
        "Merchant page exposed no og:image / twitter:image / JSON-LD image and current image could not be fetched",
      definiteMismatch: false,
    };
  }

  return {
    outcome: "unverifiable",
    imageUrl: input.currentImageUrl,
    attempts,
    reasoning:
      "Candidates existed but vision could not see any of them (likely transport / unsupported media type)",
    definiteMismatch: false,
  };
}

async function safeVerify(
  args: Parameters<typeof visionVerify>[0],
): Promise<VisionVerdict | null> {
  try {
    return await visionVerify(args);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      matches: false,
      confidence: "low",
      reason: `vision-error: ${msg.slice(0, 180)}`,
      verifiable: false,
    };
  }
}
