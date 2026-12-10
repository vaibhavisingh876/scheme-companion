// Ranking metrics for the retrieval benchmark. Pure functions so the same
// implementation can be unit tested without a database or model.

const rankMetrics = (rankedIds, goldIds, k, mrrK = 10) => {
  const gold = goldIds instanceof Set ? goldIds : new Set(goldIds);
  const topK = rankedIds.slice(0, k);
  const hits = topK.reduce((count, id) => count + (gold.has(id) ? 1 : 0), 0);

  const dcg = topK.reduce(
    (sum, id, index) => (gold.has(id) ? sum + 1 / Math.log2(index + 2) : sum),
    0
  );
  const idealHits = Math.min(gold.size, k);
  const idcg = Array.from({ length: idealHits }, (_, index) => 1 / Math.log2(index + 2))
    .reduce((sum, value) => sum + value, 0);

  const firstRelevant = rankedIds.slice(0, mrrK).findIndex((id) => gold.has(id));

  return {
    hit: hits > 0 ? 1 : 0,
    recall: gold.size ? hits / gold.size : 0,
    ndcg: idcg ? dcg / idcg : 0,
    mrr: firstRelevant >= 0 ? 1 / (firstRelevant + 1) : 0,
    hits,
  };
};

/**
 * Scores one ranked list against one gold set.
 * Recall@k uses |gold| as the denominator (standard IR definition). The
 * benchmark caps labels at five, so Recall@5 can reach 1.0.
 */
export const evaluateRanking = (rankedIds, goldIds, { k = 5, mrrK = 10 } = {}) =>
  rankMetrics(rankedIds, goldIds, k, mrrK);

const mean = (values) =>
  values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

/**
 * Aggregates per-query results (each with .metrics) into macro averages.
 */
export const aggregateMetrics = (perQuery, { k = 5, mrrK = 10 } = {}) => {
  const metricRows = perQuery.map((row) => row.metrics);
  return {
    queries: perQuery.length,
    k,
    mrrK,
    hitRate: mean(metricRows.map((m) => m.hit)),
    recall: mean(metricRows.map((m) => m.recall)),
    ndcg: mean(metricRows.map((m) => m.ndcg)),
    mrr: mean(metricRows.map((m) => m.mrr)),
  };
};

export const formatPercent = (value) => `${(value * 100).toFixed(1)}%`;
export const formatScore = (value) => value.toFixed(3);
