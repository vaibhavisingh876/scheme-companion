// Shared retrieval configuration. The eval harness imports these so it scores
// the same candidate window the live pipeline uses. Every knob is env-tunable
// so a small (free-tier) instance can trade recall for latency without a code
// change.
const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const VECTOR_TOP_K = envInt("VECTOR_TOP_K", 100); // semantic candidates (recall-focused)
export const KEYWORD_TOP_K = envInt("KEYWORD_TOP_K", 100); // full-text candidates (recall-focused)
export const CANDIDATE_POOL = envInt("CANDIDATE_POOL", 200); // max unique candidates after RRF fusion
export const RERANK_INPUT = envInt("RERANK_INPUT", 50); // candidates passed to the reranker stage
