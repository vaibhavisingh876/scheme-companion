// Promise-based RPC to the inference worker. The worker owns the ONNX models,
// so this module never imports @xenova/transformers on the main thread.
import { Worker } from "node:worker_threads";

let worker = null;
let nextId = 0;
const pending = new Map();

const rejectAll = (error) => {
  for (const { reject } of pending.values()) reject(error);
  pending.clear();
};

const getWorker = () => {
  if (worker) return worker;

  const created = new Worker(new URL("./inferenceWorker.js", import.meta.url));

  created.on("message", (message) => {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.ok) entry.resolve(message);
    else entry.reject(new Error(message.error || "inference failed"));
    // Idle worker must not keep one-off scripts (eval, backfill) alive.
    if (pending.size === 0) created.unref();
  });

  created.on("error", (error) => {
    rejectAll(error);
    worker = null;
  });

  created.on("exit", (code) => {
    if (pending.size) {
      rejectAll(new Error(`inference worker exited with code ${code}`));
    }
    worker = null;
  });

  created.unref();
  worker = created;
  return worker;
};

const call = (payload) => {
  const target = getWorker();
  target.ref();
  const id = ++nextId;

  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    target.postMessage({ id, ...payload });
  });
};

// Pipeline-compatible embedding call: returns the flat vector as an array.
export const embedText = async (text, options = { pooling: "mean", normalize: true }) => {
  const message = await call({ type: "embed", text, options });
  return message.data;
};

// Scores how well each passage matches the query with the cross-encoder.
export const rerankPassages = async (query, passages) => {
  const message = await call({ type: "rerank", query, passages });
  return message.scores;
};

export const preloadInference = async ({ embedding = true, reranker = true } = {}) => {
  await call({ type: "preload", embedding, reranker });
};
