import { pipeline } from "@xenova/transformers";

let extractorPromise = null;

// Cache the in-flight promise (not just the resolved instance) so the boot
// preload and a concurrent first request share ONE model load instead of
// loading the ~100MB session twice at the same time.
export const getExtractor = () => {
  if (!extractorPromise) {
    console.log("🤖 Loading embedding model (Xenova/all-MiniLM-L6-v2)...");
    // Same model, quantized weights: ~4x smaller resident memory, which is
    // what lets the embedding + reranker models coexist with the catalogue
    // cache on small instances (e.g. Render free, 512MB).
    extractorPromise = pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
      quantized: true,
    })
      .then((instance) => {
        console.log("✅ Embedding model loaded.");
        return instance;
      })
      .catch((err) => {
        extractorPromise = null; // allow a later retry
        throw err;
      });
  }
  return extractorPromise;
};