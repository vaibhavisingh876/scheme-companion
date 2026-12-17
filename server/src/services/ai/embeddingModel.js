import { pipeline } from "@xenova/transformers";

let extractorInstance = null;

export const getExtractor = async () => {
  if (!extractorInstance) {
    console.log("🤖 Loading embedding model (Xenova/all-MiniLM-L6-v2)...");
    // Same model, quantized weights: ~4x smaller resident memory, which is
    // what lets the embedding + reranker models coexist with the catalogue
    // cache on small instances (e.g. Render free, 512MB).
    extractorInstance = await pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", {
      quantized: true,
    });
    console.log("✅ Embedding model loaded.");
  }
  return extractorInstance;
};