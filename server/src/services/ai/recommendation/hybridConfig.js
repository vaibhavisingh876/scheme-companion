// Shared retrieval configuration. The eval harness imports these so it scores
// the same candidate window the live pipeline uses.
export const VECTOR_TOP_K = 100; // semantic candidates (recall-focused)
export const KEYWORD_TOP_K = 100; // full-text candidates (recall-focused)
export const CANDIDATE_POOL = 200; // max unique candidates after RRF fusion
export const RERANK_INPUT = 50; // candidates passed to the reranker stage
