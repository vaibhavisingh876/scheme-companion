import test from "node:test";
import assert from "node:assert/strict";
import { buildQueryText } from "../src/services/ai/recommendation/searchTextBuilder.js";

const baseProfile = {
  searchQuery: "",
  age: null,
  gender: "unknown",
  occupation: "unknown",
  state: "unknown",
  income: null,
  economicCategory: "unknown",
  institutionType: "unknown",
  supportTypes: [],
  educationLevel: "unknown",
  casteCategory: "unknown",
  primaryIntent: "unknown",
};

test("graduation abroad query uses higher-education and overseas vocabulary", () => {
  const raw =
    "i am an only girl child i want to go abroad for studies for graduation i need money for that my family income is 3 lpa i am from general category from odisha";
  const text = buildQueryText(
    {
      ...baseProfile,
      gender: "female",
      occupation: "student",
      state: "odisha",
      income: 300000,
      educationLevel: "higher_education",
      casteCategory: "general",
      primaryIntent: "scholarship",
      supportTypes: ["scholarship", "education_loan", "fee_assistance"],
    },
    raw
  );

  assert.match(text, /study abroad/);
  assert.match(text, /overseas education/);
  assert.match(text, /higher education/);
  assert.match(text, /graduation scholarship/);
  // Regression: a graduation request must not be biased toward school aid.
  assert.doesNotMatch(text, /class 11 and 12/);
  assert.doesNotMatch(text, /school education financial assistance/);
});

test("school-level request keeps Class 11/12 vocabulary and skips higher education", () => {
  const text = buildQueryText(
    { ...baseProfile, educationLevel: "school" },
    "my daughter is in class 12 and needs a scholarship for school fees"
  );

  assert.match(text, /class 11 and 12/);
  assert.match(text, /school education financial assistance/);
  assert.doesNotMatch(text, /higher education scholarship/);
});

test("education-loan intent is detected from supportTypes without the word loan", () => {
  const text = buildQueryText(
    {
      ...baseProfile,
      educationLevel: "higher_education",
      supportTypes: ["education_loan"],
    },
    "i need money for my graduation"
  );

  assert.match(text, /education loan/);
  assert.match(text, /education loan interest subsidy/);
});

test("profile with no usable signal falls back to a generic query", () => {
  assert.equal(
    buildQueryText(baseProfile, ""),
    "government scheme citizen welfare"
  );
});
