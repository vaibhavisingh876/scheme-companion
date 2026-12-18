import { embedText } from "./inferenceClient.js";

// Returns a pipeline-compatible callable
// (`extractor(text, { pooling, normalize })` -> `{ data }`), but the ONNX
// session itself lives in the inference worker thread so embedding a query
// never blocks the HTTP event loop.
export const getExtractor = async () =>
  async (text, options = { pooling: "mean", normalize: true }) => {
    const data = await embedText(text, options);
    return { data };
  };
