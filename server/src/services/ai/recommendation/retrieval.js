import { cosineSimilarity, normalizeState } from "../../../utils/helpers.js";

const ALL_STATE_TOKENS = new Set(["all", "allindia", "any"]);

// A scheme is usable when it is all-India or listed for the user's state.
// Filtering must happen BEFORE retrieval so out-of-state schemes do not
// consume the fixed-size candidate pool.
export const stateAllowed = (schemeState, userState) => {
  if (!userState || userState === "unknown") return true;
  const state = normalizeState(schemeState) || "all";
  return ALL_STATE_TOKENS.has(state) || state === userState;
};

/**
 * Ranks in-memory candidates by the dual cosine similarity the scorer uses
 * (0.5 * description + 0.5 * eligibility), returning the top-K best first.
 * Pure and synchronous; the eval harness reuses this exact function.
 */
export const vectorSearchRank = (candidates, queryEmbedding, topK) => {
  const scored = [];
  for (const s of candidates) {
    const hasDesc = Array.isArray(s.descriptionEmbedding) && s.descriptionEmbedding.length > 0;
    const hasElig = Array.isArray(s.eligibilityEmbedding) && s.eligibilityEmbedding.length > 0;
    if (!hasDesc && !hasElig) continue;

    const descSim = hasDesc ? cosineSimilarity(queryEmbedding, s.descriptionEmbedding) : 0;
    const eligSim = hasElig ? cosineSimilarity(queryEmbedding, s.eligibilityEmbedding) : 0;

    let sim;
    if (hasDesc && hasElig) sim = 0.5 * descSim + 0.5 * eligSim;
    else if (hasDesc) sim = descSim;
    else sim = eligSim;

    scored.push({ id: s.id, score: sim });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
};
