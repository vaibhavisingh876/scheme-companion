// Worker thread that owns the local ONNX models (embedding + cross-encoder).
// Running inference here keeps the Express event loop free, so one slow AI
// request can never freeze the whole API on a single-core instance.
import { parentPort } from "node:worker_threads";
import { pipeline } from "@xenova/transformers";

const EMBED_MODEL = "Xenova/all-MiniLM-L6-v2";
const RERANK_MODEL = process.env.RERANKER_MODEL || "Xenova/ms-marco-MiniLM-L-6-v2";
const RERANKER_ENABLED = process.env.RERANKER_ENABLED !== "false";

let embedderPromise = null;
let rerankerPromise = null;

const getEmbedder = () => {
  if (!embedderPromise) {
    console.log(`[inference] loading embedding model ${EMBED_MODEL}`);
    embedderPromise = pipeline("feature-extraction", EMBED_MODEL, {
      quantized: true,
    }).catch((error) => {
      embedderPromise = null;
      throw error;
    });
  }
  return embedderPromise;
};

const getReranker = () => {
  if (!RERANKER_ENABLED) return Promise.resolve(null);
  if (!rerankerPromise) {
    console.log(`[inference] loading reranker model ${RERANK_MODEL}`);
    rerankerPromise = pipeline("text-classification", RERANK_MODEL, {
      quantized: true,
    }).catch((error) => {
      rerankerPromise = null;
      throw error;
    });
  }
  return rerankerPromise;
};

const handlers = {
  async embed({ text, options }) {
    const embedder = await getEmbedder();
    const output = await embedder(text, options || { pooling: "mean", normalize: true });
    return { data: Array.from(output.data) };
  },

  async rerank({ query, passages }) {
    const model = await getReranker();
    if (!model) return { scores: passages.map(() => null) };

    const scores = [];
    for (const passage of passages) {
      // TextClassificationPipeline only accepts a string. This model is a
      // cross-encoder, so tokenize the query and passage as a true text pair
      // and run its underlying sequence-classification model directly.
      const inputs = model.tokenizer(query, {
        text_pair: passage,
        truncation: true,
        max_length: 512,
      });
      const output = await model.model(inputs);
      const score = output?.logits?.data?.[0];
      scores.push(Number.isFinite(score) ? score : null);
    }
    return { scores };
  },

  async preload({ embedding, reranker }) {
    if (embedding) await getEmbedder();
    if (reranker) await getReranker();
    return {};
  },
};

parentPort.on("message", async ({ id, type, ...payload }) => {
  try {
    const handler = handlers[type];
    if (!handler) throw new Error(`unknown inference request: ${type}`);
    const result = await handler(payload);
    parentPort.postMessage({ id, ok: true, ...result });
  } catch (error) {
    parentPort.postMessage({
      id,
      ok: false,
      error: String(error?.message || error),
    });
  }
});
