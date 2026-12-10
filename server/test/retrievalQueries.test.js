import test from "node:test";
import assert from "node:assert/strict";
import { RETRIEVAL_QUERIES } from "../eval/retrievalQueries.js";

test("benchmark has 30 queries with unique ids", () => {
  assert.equal(RETRIEVAL_QUERIES.length, 30);
  const ids = RETRIEVAL_QUERIES.map((query) => query.id);
  assert.equal(new Set(ids).size, ids.length);
});

test("every query has natural-language text and a pinned profile", () => {
  for (const query of RETRIEVAL_QUERIES) {
    assert.ok(query.query.trim().length > 20, `${query.id} query text too short`);
    assert.ok(query.profile.searchQuery.trim().length > 10, `${query.id} missing searchQuery`);
    assert.ok(typeof query.profile.state === "string" && query.profile.state, `${query.id} missing state`);
    assert.ok(query.profile.primaryIntent, `${query.id} missing primaryIntent`);
  }
});

test("every query has one to five distinct externalId labels", () => {
  for (const query of RETRIEVAL_QUERIES) {
    assert.ok(query.relevant.length >= 1, `${query.id} has no labels`);
    assert.ok(query.relevant.length <= 5, `${query.id} exceeds the five-label cap`);
    const ids = query.relevant.map((label) => label.externalId);
    assert.equal(new Set(ids).size, ids.length, `${query.id} repeats an externalId`);
    for (const label of query.relevant) {
      assert.ok(label.externalId, `${query.id} label missing externalId`);
      assert.ok(label.name, `${query.id} label missing name`);
    }
  }
});
