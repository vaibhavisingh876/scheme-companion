import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateRanking,
  aggregateMetrics,
  formatPercent,
} from "../eval/retrievalMetrics.js";

const close = (actual, expected, epsilon = 1e-9) =>
  assert.ok(Math.abs(actual - expected) < epsilon, `${actual} != ${expected}`);

test("perfect top-5 ranking scores 1 on every metric", () => {
  const metrics = evaluateRanking(["a", "c", "b", "d", "e"], ["a", "c"], { k: 5 });
  assert.equal(metrics.hit, 1);
  close(metrics.recall, 1);
  close(metrics.ndcg, 1);
  close(metrics.mrr, 1);
  assert.equal(metrics.hits, 2);
});

test("relevant results below the ideal positions lose nDCG", () => {
  const metrics = evaluateRanking(["a", "b", "c", "d", "e"], ["a", "c"], { k: 5 });
  close(metrics.ndcg, 1.5 / (1 + 1 / Math.log2(3)));
});

test("first relevant at rank 3 gives MRR 1/3 and binary nDCG 0.5", () => {
  const metrics = evaluateRanking(["a", "b", "c"], ["c"], { k: 5 });
  assert.equal(metrics.hit, 1);
  close(metrics.recall, 1);
  close(metrics.mrr, 1 / 3);
  close(metrics.ndcg, 0.5);
});

test("no relevant result scores zero", () => {
  const metrics = evaluateRanking(["a", "b"], ["x"], { k: 5 });
  assert.equal(metrics.hit, 0);
  close(metrics.recall, 0);
  close(metrics.mrr, 0);
  close(metrics.ndcg, 0);
});

test("cutoff k caps hits and nDCG ideal list", () => {
  const metrics = evaluateRanking(["a", "b", "c"], ["a", "b", "c"], { k: 2 });
  assert.equal(metrics.hits, 2);
  close(metrics.recall, 2 / 3);
  close(metrics.ndcg, 1);
});

test("cutoff truncates a relevant result below k", () => {
  const metrics = evaluateRanking(["a", "b"], ["b"], { k: 1 });
  assert.equal(metrics.hit, 0);
  close(metrics.recall, 0);
  close(metrics.mrr, 0.5);
});

test("empty gold set yields zeros instead of NaN", () => {
  const metrics = evaluateRanking(["a"], [], { k: 5 });
  assert.equal(metrics.hit, 0);
  assert.equal(metrics.recall, 0);
  assert.equal(metrics.ndcg, 0);
  assert.equal(metrics.mrr, 0);
});

test("aggregateMetrics macro-averages query scores", () => {
  const summary = aggregateMetrics(
    [
      { metrics: { hit: 1, recall: 1, ndcg: 1, mrr: 1 } },
      { metrics: { hit: 0, recall: 0, ndcg: 0, mrr: 0 } },
    ],
    { k: 5 }
  );
  assert.equal(summary.queries, 2);
  close(summary.hitRate, 0.5);
  close(summary.recall, 0.5);
  close(summary.ndcg, 0.5);
  close(summary.mrr, 0.5);
});

test("formatPercent renders one decimal place", () => {
  assert.equal(formatPercent(0.75), "75.0%");
  assert.equal(formatPercent(0), "0.0%");
});
