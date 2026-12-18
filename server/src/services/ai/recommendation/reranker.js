// Local cross-encoder reranking. The model runs in the shared inference
// worker thread (see inferenceClient.js), so reranking a request cannot block
// the rest of the API. If model loading is disabled or unavailable, the hybrid
// RRF order remains a safe fallback and the response reports that reranking
// was inactive.
import { rerankPassages, preloadInference } from "../inferenceClient.js";

const ENABLED = process.env.RERANKER_ENABLED !== "false";

const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

// Passages per worker round trip. Inference itself is sequential on CPU, so
// this only amortises IPC overhead; it is tunable for very small instances.
const BATCH_SIZE = Math.max(1, envInt("RERANK_BATCH_SIZE", 16));
// Hard cap on reranking a single request. Once it is exceeded, the remaining
// candidates keep their RRF order instead of delaying the response by minutes
// on CPU-starved hosts. 0 disables the cap.
const TIME_BUDGET_MS = envInt("RERANK_TIME_BUDGET_MS", 6000);

let active = false;

const passageFor = (scheme) =>
  [scheme.name, scheme.description, scheme.eligibility]
    .filter(Boolean)
    .join("\n")
    // The tokenizer truncates to 512 tokens (~2000 chars of English) anyway;
    // slicing here avoids tokenizing thousands of chars that get discarded.
    .slice(0, 2000);

export const rerank = async (query, candidates) => {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  if (!ENABLED) return candidates.map((candidate) => ({ ...candidate, reranked: false }));

  const startedAt = Date.now();
  const scored = [];
  const unscored = [];
  let attempted = 0;

  try {
    for (let start = 0; start < candidates.length; start += BATCH_SIZE) {
      if (start > 0 && TIME_BUDGET_MS > 0 && Date.now() - startedAt > TIME_BUDGET_MS) {
        console.warn(
          `[reranker] time budget ${TIME_BUDGET_MS}ms exhausted after ${attempted}/${candidates.length} candidates; keeping RRF order for the rest`
        );
        break;
      }

      const batch = candidates.slice(start, start + BATCH_SIZE);
      const scores = await rerankPassages(query, batch.map(passageFor));
      attempted += batch.length;

      batch.forEach((candidate, offset) => {
        const entry = {
          ...candidate,
          crossEncoderScore: scores[offset],
          _rerankIndex: start + offset,
          reranked: true,
        };
        if (Number.isFinite(entry.crossEncoderScore)) scored.push(entry);
        else unscored.push(entry);
      });
    }

    // Never drop candidates that were not scored: keep their RRF order after
    // the reranked ones so the eligibility-first ranking still sees them.
    for (let index = attempted; index < candidates.length; index++) {
      unscored.push({ ...candidates[index], reranked: false });
    }

    scored.sort((a, b) => b.crossEncoderScore - a.crossEncoderScore);
    active = scored.length > 0;
    return [...scored, ...unscored];
  } catch (error) {
    console.warn("[reranker] scoring failed; using RRF order:", error.message);
    active = false;
    return candidates.map((candidate) => ({ ...candidate, reranked: false }));
  }
};

export const isRerankerActive = () => active;

// Load the model at boot so the first user request does not pay the
// download/session-creation latency (which can exceed proxy timeouts on
// small instances and look like a crash).
export const preloadReranker = async () => {
  await preloadInference({ embedding: false, reranker: true });
};
