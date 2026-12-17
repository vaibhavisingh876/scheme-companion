import NodeCache from "node-cache";

export const profileCache = new NodeCache({ stdTTL: 3600, checkperiod: 120, maxKeys: 5000 });
export const embeddingCache = new NodeCache({ stdTTL: 600, checkperiod: 120, maxKeys: 5000 });
// NOTE: the scheme candidate catalogue is intentionally NOT stored here.
// NodeCache clones values on read, which corrupts Float32Array embeddings
// into prototype shells whose .length access throws. The catalogue lives in
// a plain module variable in recommendationService.js instead.