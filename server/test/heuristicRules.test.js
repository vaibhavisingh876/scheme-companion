import test from "node:test";
import assert from "node:assert/strict";
import {
  extractHeuristicRules,
  HEURISTIC_MODEL_VERSION,
} from "../src/services/ai/recommendation/heuristicRules.js";

const extract = (text) => extractHeuristicRules(text);

test("extracts gender, age band, and income from one clause", () => {
  const rules = extract(
    "Applicant must be a female candidate aged between 18 and 35 years with annual family income below Rs. 2.5 lakh."
  );

  assert.deepEqual(rules.gender, ["female"]);
  assert.deepEqual(rules.age, { min: 18, max: 35 });
  assert.equal(rules.maxAnnualIncome, 250000);
  assert.equal(rules.minAnnualIncome, null);
});

test("keeps an inline value after an 'Age Limit' heading", () => {
  const rules = extract("Age Limit: 18-35 years");
  assert.deepEqual(rules.age, { min: 18, max: 35 });
});

test("parses 'Upper age limit NN' without splitting the clause", () => {
  const rules = extract("Candidates must be at least 21 years. Upper age limit 32.");
  assert.equal(rules.age.max, 32);
});

test("extracts reserved categories only when explicitly required", () => {
  const rules = extract("Only for women applicants belonging to SC/ST categories.");
  assert.deepEqual(rules.gender, ["female"]);
  assert.deepEqual([...rules.casteCategory].sort(), ["sc", "st"]);
});

test("age relaxation text never becomes an age band", () => {
  const rules = extract(
    "The applicant should belong to OBC category and annual family income below 3 lakh. Age relaxation for SC/ST candidates as per rules."
  );
  assert.equal(rules.age, null);
  assert.deepEqual(rules.casteCategory, ["obc"]);
  assert.equal(rules.maxAnnualIncome, 300000);
});

test("tenure years are not mistaken for an age limit", () => {
  assert.equal(extract("The fellowship tenure is 3 to 5 years."), null);
});

test("returns null when nothing explicit is found", () => {
  assert.equal(extract(""), null);
  assert.equal(extract("A scheme for the welfare of the people of the state."), null);
});

test("extracts education level alongside age", () => {
  const rules = extract("The applicant must have passed 10th class and be below 18 years.");
  assert.deepEqual(rules.educationLevel, ["10th"]);
  assert.equal(rules.age.max, 18);
});

test("heuristic rows carry a distinct model version", () => {
  assert.equal(HEURISTIC_MODEL_VERSION, "regex:eligibility-rules-v1");
});
