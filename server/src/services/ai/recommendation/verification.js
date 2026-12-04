// Deterministic eligibility VERIFICATION (kept separate from extraction).
// Input: extracted rules (from eligibilityService) + a user profile.
// Output: 'match' | 'no_match' | 'unknown' plus per-criterion detail.
//
// Design rules honored here:
//  - UNKNOWN is never treated as eligible. A stated criterion the profile
//    cannot confirm yields 'unknown', not 'match'.
//  - Only clear failures of HARD criteria produce 'no_match'. Soft/targeting
//    criteria (occupation, marital status, and unspecified residency) do not
//    hard-exclude. Explicit school stage/type and regional residence are hard.

import { normalizeState as normState } from "../../../utils/helpers.js";
import {
  checkTextGenderHeuristics,
  checkTextReservedCasteHeuristics,
  checkTextTargetGroupHeuristics,
} from "./eligibilityHeuristics.js";

const ALL_TOKENS = new Set(["all", "allindia", "any", "everyone"]);

const push = (checks, field, result, reason) => checks.push({ field, result, reason });

const normalizeLabel = (value) =>
  String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const categoryAliases = {
  vjnt: /\b(?:vjnt|vimukta jati|denotified tribes?)\b/i,
  sbc: /\b(?:sbc|special backward class(?:es)?)\b/i,
  sebc: /\b(?:sebc|socially and educationally backward classes?)\b/i,
  nt: /\b(?:nt|nomadic tribes?)\b/i,
  ebc: /\b(?:ebc|economically backward classes?)\b/i,
  obc: /\b(?:obc|other backward classes?)\b/i,
  sc: /\b(?:sc|scheduled castes?)\b/i,
  st: /\b(?:st|scheduled tribes?)\b/i,
  ews: /\b(?:ews|economically weaker section)\b/i,
  minority: /\bminorit(?:y|ies)\b/i,
  general: /\b(?:general|open category)\b/i,
};

const canonicalCategory = (value) => {
  const raw = String(value || "");
  return Object.entries(categoryAliases).find(([, pattern]) => pattern.test(raw))?.[0] || normalizeLabel(raw);
};

const NORTH_EASTERN_STATES = new Set([
  "arunachalpradesh", "assam", "manipur", "meghalaya", "mizoram",
  "nagaland", "sikkim", "tripura",
]);

const checkNorthEasternRequirement = (text, profile, checks, isResidencyRule = false) => {
  if (!/\b(?:north[ -]?eastern|north east|n\.?e\.?)(?: states?)?\b/i.test(text) ||
      (!isResidencyRule && !/\b(?:residents?|residence|domicile)\b/i.test(text))) return;
  const state = normState(profile.state);
  if (!state || state === "unknown") {
    push(checks, "state", "unknown", "scheme requires North-Eastern residency but user state is unknown");
  } else if (NORTH_EASTERN_STATES.has(state)) {
    push(checks, "state", "match", "user state is in the North-Eastern region");
  } else {
    push(checks, "state", "no_match", "scheme requires North-Eastern residency");
  }
};

const profileCategories = (profile) => {
  const values = new Set();
  for (const value of [profile.casteCategory, profile.economicCategory]) {
    const normalized = canonicalCategory(value);
    if (normalized && normalized !== "unknown") values.add(normalized);
  }
  return values;
};

const classifyEducationTargets = (values) => {
  // "Post-matric" is post-secondary study, but the bare word "matric" would
  // otherwise match the school pattern and wrongly exclude college students.
  const text = (values || [])
    .map(normalizeLabel)
    .join(" ")
    .replace(/post\s*matric/g, " postsecondary ");
  return {
    school: /\b(?:pre\s*matric|school|class\s*(?:[6-9]|1[0-2])|[6-9]th|1[0-2]th|10th|12th|secondary|higher secondary|matric|10\s*\+\s*2)\b/.test(text),
    higher: /\b(?:postsecondary|undergraduate|postgraduate|post graduate|post graduation|graduate|degree|diploma|college|university|higher education|m\s*phil|ph\s*d|professional course|higher professional)\b/.test(text),
  };
};

const verifyEducationStage = (profile, targets) => {
  if (profile.educationLevel === "school") {
    if (targets.higher && !targets.school) {
      return { result: "no_match", reason: "scheme is for post-secondary study, not school-level study" };
    }
    if (targets.school) return { result: "match", reason: "scheme includes school-level study" };
  } else if (profile.educationLevel === "higher_education") {
    if (targets.school && !targets.higher) {
      return { result: "no_match", reason: "scheme is limited to school-level study" };
    }
    if (targets.higher) return { result: "match", reason: "scheme includes post-secondary study" };
  } else {
    return { result: "unknown", reason: "scheme states an education stage but user education stage is unknown" };
  }
  return null;
};

const normalizeSchoolType = (value) => {
  const text = normalizeLabel(value);
  if (/\b(?:private|unaided|self financed)\b/.test(text)) return "private";
  if (/\b(?:government aided|govt aided|aided)\b/.test(text)) return "government-aided";
  if (/\b(?:local body|municipal|panchayat)\b/.test(text)) return "local-body";
  if (/\b(?:government|govt|public)\b/.test(text)) return "government";
  if (/\bresidential\b/.test(text)) return "residential";
  return text;
};

const verifySpecificCategoryText = (criteria, profile, checks) => {
  const available = profileCategories(profile);
  if (!available.size) return;
  for (const criterion of criteria || []) {
    const text = String(criterion || "");
    const category = Object.keys(categoryAliases).find((key) => categoryAliases[key].test(text));
    if (!category || !/(?:must|only|belong|category|reserved|eligible|students?)/i.test(text)) continue;
    if (![...available].some((value) => categoryAliases[category].test(value))) {
      push(checks, "casteCategory", "no_match", `scheme requires ${category.toUpperCase()} category`);
    }
  }
};

/**
 * @param {object|null} rules validated extractedRules (or null)
 * @param {object} profile extracted user profile
 * @returns {{status:'match'|'no_match'|'unknown', checks:Array, unknownCriteria:Array}}
 */
export const verifyEligibility = (rules, profile) => {
  if (!rules || typeof rules !== "object") {
    // No rules available (extraction missing/failed/no eligibility text).
    return { status: "unknown", checks: [], unknownCriteria: [], reason: "no_rules" };
  }

  const checks = [];
  const unknownCriteria = (Array.isArray(rules.unknownCriteria) ? rules.unknownCriteria : [])
    // Inclusive notes do not add a condition for the applicant. Some stored
    // extractions incorrectly turned statements such as “NRI applicants are
    // eligible” into an unverified requirement.
    .filter((criterion) => !/^\s*n\.?r\.?i\.?\s+applicants?\s+(?:are\s+)?eligible\b/i.test(String(criterion)));

  // ── AGE (hard) ────────────────────────────────────────────────
  const age = rules.age;
  if (age && (age.min != null || age.max != null)) {
    if (profile.age == null) {
      push(checks, "age", "unknown", "scheme states an age limit but user age is unknown");
    } else {
      if (age.min != null && profile.age < age.min) push(checks, "age", "no_match", `age ${profile.age} below min ${age.min}`);
      else if (age.max != null && profile.age > age.max) push(checks, "age", "no_match", `age ${profile.age} above max ${age.max}`);
      else push(checks, "age", "match", `age ${profile.age} within ${age.min ?? "*"}-${age.max ?? "*"}`);
    }
  }

  // ── GENDER (hard) ─────────────────────────────────────────────
  const gender = Array.isArray(rules.gender) ? rules.gender.map((g) => String(g).toLowerCase()) : null;
  if (gender && gender.length && !gender.some((g) => ALL_TOKENS.has(g))) {
    const userGender = String(profile.gender || "unknown").toLowerCase();
    if (userGender === "unknown" || userGender === "other") {
      push(checks, "gender", "unknown", "scheme restricts gender but user gender not established");
    } else if (gender.includes(userGender)) {
      push(checks, "gender", "match", `user gender ${userGender} allowed`);
    } else {
      push(checks, "gender", "no_match", `scheme limited to ${gender.join("/")} but user is ${userGender}`);
    }
  }

  // ── INCOME (hard) ─────────────────────────────────────────────
  const hasIncomeRule = rules.maxAnnualIncome != null || rules.minAnnualIncome != null;
  if (hasIncomeRule) {
    if (profile.income == null) {
      push(checks, "income", "unknown", "scheme has an income limit but user income is unknown");
    } else {
      if (rules.maxAnnualIncome != null && profile.income > rules.maxAnnualIncome)
        push(checks, "income", "no_match", `income ${profile.income} above ceiling ${rules.maxAnnualIncome}`);
      else if (rules.minAnnualIncome != null && profile.income < rules.minAnnualIncome)
        push(checks, "income", "no_match", `income ${profile.income} below floor ${rules.minAnnualIncome}`);
      else push(checks, "income", "match", "income within stated limits");
    }
  }

  // ── STATE (hard) ──────────────────────────────────────────────
  const states = Array.isArray(rules.state) ? rules.state.map(normState) : null;
  if (states && states.length && !states.some((s) => ALL_TOKENS.has(s))) {
    const userState = normState(profile.state);
    if (!userState || userState === "unknown") {
      push(checks, "state", "unknown", "scheme is state-specific but user state is unknown");
    } else if (states.includes(userState)) {
      push(checks, "state", "match", `user state ${userState} covered`);
    } else {
      push(checks, "state", "no_match", `scheme limited to ${states.join("/")} but user is in ${userState}`);
    }
  }

  // ── CASTE / CATEGORY (hard) ───────────────────────────────────
  const cats = Array.isArray(rules.casteCategory) ? rules.casteCategory.map(canonicalCategory) : null;
  if (cats && cats.length && !cats.some((c) => ALL_TOKENS.has(c))) {
    const userCats = profileCategories(profile);
    if (!userCats.size) {
      push(checks, "casteCategory", "unknown", "scheme reserves categories but user category is unknown");
    } else if (cats.includes("general") || cats.some((category) => userCats.has(category))) {
      push(checks, "casteCategory", "match", `user category ${[...userCats].join("/")} allowed`);
    } else {
      push(checks, "casteCategory", "no_match", `scheme limited to ${cats.join("/")} but user is ${[...userCats].join("/")}`);
    }
  }

  // ── SOFT / TARGETING criteria (mismatch => unknown, never no_match) ──
  const softArrayRule = (field, values, userValue) => {
    const arr = Array.isArray(values) ? values.map((v) => String(v).toLowerCase()) : null;
    if (!arr || !arr.length || arr.some((v) => ALL_TOKENS.has(v))) return;
    const uv = String(userValue || "").toLowerCase();
    if (!uv || uv === "unknown") {
      push(checks, field, "unknown", `scheme targets ${arr.join("/")} but user ${field} not established`);
    } else if (arr.some((v) => uv.includes(v) || v.includes(uv))) {
      push(checks, field, "match", `user ${field} ${uv} aligns`);
    } else {
      push(checks, field, "unknown", `user ${field} ${uv} not among targeted ${arr.join("/")} (not hard-excluding)`);
    }
  };

  softArrayRule("occupation", rules.occupation, profile.occupation);

  const educationTargets = classifyEducationTargets(rules.educationLevel);
  if (educationTargets.school || educationTargets.higher) {
    const result = verifyEducationStage(profile, educationTargets);
    if (result) push(checks, "educationLevel", result.result, result.reason);
  }

  const schoolTypes = Array.isArray(rules.schoolType) ? rules.schoolType.map(normalizeSchoolType) : [];
  if (schoolTypes.length) {
    const userSchoolType = normalizeSchoolType(profile.institutionType);
    if (!userSchoolType || userSchoolType === "unknown") {
      push(checks, "schoolType", "unknown", "scheme restricts school type but user school type is unknown");
    } else if (schoolTypes.includes(userSchoolType)) {
      push(checks, "schoolType", "match", `school type ${userSchoolType} is allowed`);
    } else {
      push(checks, "schoolType", "no_match", `scheme is limited to ${schoolTypes.join("/")} schools`);
    }
  }

  softArrayRule("maritalStatus", rules.maritalStatus, profile.occupation === "widow" ? "widowed" : "unknown");
  const residencyRules = Array.isArray(rules.residency) ? rules.residency : [];
  if (residencyRules.length) {
    for (const residency of residencyRules) checkNorthEasternRequirement(residency, profile, checks, true);
    if (!residencyRules.some((item) => /north[ -]?eastern|north east|n\.?e\.?/i.test(item))) {
      softArrayRule("residency", residencyRules, "unknown");
    }
  }

  // Residual non-machine-checkable criteria preserve uncertainty.
  if (unknownCriteria.length) {
    push(checks, "unknownCriteria", "unknown", `${unknownCriteria.length} unverified condition(s): ${unknownCriteria.slice(0, 3).join("; ")}`);
    verifySpecificCategoryText(unknownCriteria, profile, checks);
    unknownCriteria.forEach((criterion) => checkNorthEasternRequirement(criterion, profile, checks));
  }

  const hasNoMatch = checks.some((c) => c.result === "no_match");
  const hasUnknown = checks.some((c) => c.result === "unknown");
  const hasVerifiedCriterion = checks.some((c) => c.result === "match");
  // An extraction containing no machine-checkable restrictions does not prove
  // eligibility. Keep it unknown instead of promoting a vacuous pass to match.
  const status = hasNoMatch
    ? "no_match"
    : hasUnknown || !hasVerifiedCriterion
    ? "unknown"
    : "match";

  return { status, checks, unknownCriteria };
};

const schemeSearchText = (scheme) =>
  [scheme.name, scheme.description, scheme.benefits, scheme.eligibility, ...(scheme.tags || [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

/**
 * Single eligibility-verification entry point for the recommendation pipeline.
 *
 * Persisted Groq rules are checked field by field. Narrow fallbacks inspect
 * explicit title/tag restrictions when extraction omitted that same field;
 * one unrelated extracted rule must not suppress them.
 *
 * Unknown always dominates match: if any source leaves a stated criterion
 * unconfirmed, the result stays unknown rather than becoming eligible.
 */
export const verifySchemeEligibility = (scheme, profile, groqRules = null, rawMessage = "") => {
  const checks = [];
  const sources = [];
  let sawNoMatch = false;
  let sawUnknown = false;
  let sawMatch = false;
  let excludedFromRecommendations = false;

  const addResult = (source, result) => {
    if (!result?.checks?.length) return;
    sources.push(source);
    for (const check of result.checks) {
      checks.push({ ...check, source });
      if (check.result === "no_match") sawNoMatch = true;
      else if (check.result === "unknown") sawUnknown = true;
      else if (check.result === "match") sawMatch = true;
    }
  };

  const hasGroqRules = Boolean(groqRules && typeof groqRules === "object");
  if (hasGroqRules) {
    addResult("groq", verifyEligibility(groqRules, profile));
  }

  // A successful extraction may cover income but miss category/targeting.
  // Apply text fallbacks per field, so one extracted field never suppresses
  // unrelated explicit restrictions in the title or tags.
  const fullText = schemeSearchText(scheme);
  const titleAndTags = [scheme.name, ...(scheme.tags || [])]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  const conflicts = [
    ...(!groqRules?.gender?.length ? checkTextGenderHeuristics(fullText, profile.gender) : []),
    ...(!groqRules?.casteCategory?.length ? checkTextReservedCasteHeuristics(titleAndTags, profile.casteCategory || "unknown", profile.economicCategory || "unknown") : []),
  ];
  if (checkTextTargetGroupHeuristics(titleAndTags, rawMessage, profile).length) {
    // Missing target-group details reduce recommendation fit; they do not prove
    // the applicant is ineligible, so keep this separate from eligibility.
    excludedFromRecommendations = true;
  }
  // Explicitly targeted programmes (for example disability-only scholarships)
  // are poor recommendations when that beneficiary attribute is absent from
  // both the profile and request. Keep them out of the general results list.
  if (
    /\b(?:students?|persons?|people)\s+with\s+disabilit(?:y|ies)\b|\bspecially[- ]abled\b|\bdivyang\b/i.test(titleAndTags) &&
    !/\b(?:disabilit\w*|specially[- ]abled|divyang|pwd)\b/i.test(rawMessage) &&
    profile.primaryIntent !== "disability"
  ) excludedFromRecommendations = true;
  for (const reason of conflicts) {
    checks.push({ field: "textHeuristic", result: "no_match", reason, source: "heuristics" });
    sawNoMatch = true;
    if (!sources.includes("heuristics")) sources.push("heuristics");
  }

  // Some all-India catalog entries actually restrict applicants to a named
  // region. The catalogue's state field can still say All India, so inspect a
  // strong regional signal in the official title/tags as well.
  if (/\b(?:north[ -]?eastern|north east|n\.?e\.?r\.?|ishan uday)\b/i.test(titleAndTags)) {
    const state = normState(profile.state);
    if (state && state !== "unknown" && !NORTH_EASTERN_STATES.has(state)) {
      addResult("scheme_title", {
        status: "no_match",
        checks: [{ field: "state", result: "no_match", reason: "scheme title limits the target region to North-Eastern states" }],
      });
    }
  }

  // Recover a clear private-school exclusion when rule extraction missed it.
  // Only act on direct restriction language, not a passing mention of schools.
  if (!groqRules?.schoolType?.length && profile.institutionType === "private") {
    const requiresPublicSchool =
      /\bmust\s+(?:be\s+)?(?:studying|study|enrolled|admitted)\s+in\b[^.;]{0,180}\b(?:government|govt\.?|government[- ]aided|local[- ]body)\b[^.;]{0,180}\bschools?\b/i.test(fullText) ||
      /\b(?:private schools?\s+(?:are\s+)?not eligible|not eligible\s+for\s+private schools?|must not\s+(?:study|be studying|be enrolled)\s+in\b[^.;]{0,180}\bprivate schools?)\b/i.test(fullText);
    if (requiresPublicSchool) {
      addResult("scheme_text", {
        status: "no_match",
        checks: [{ field: "schoolType", result: "no_match", reason: "scheme requires an eligible public, aided, or local-body school; user attends a private school" }],
      });
    }
  }

  // Scheme.state is source/jurisdiction metadata, not an extracted eligibility
  // rule. Still use an explicit non-All-India state label to suppress obvious
  // out-of-state recommendations; leave it uncertain when the user's state is
  // not known, and defer to explicit eligibility text when available.
  const hasEligibilityStateRule = Array.isArray(groqRules?.state) && groqRules.state.length > 0;
  const sourceState = normState(scheme?.state);
  if (!hasEligibilityStateRule && sourceState && !ALL_TOKENS.has(sourceState)) {
    const userState = normState(profile.state);
    if (!userState || userState === "unknown") {
      addResult("scheme_metadata", {
        status: "unknown",
        checks: [{
          field: "schemeJurisdiction",
          result: "unknown",
          reason: `scheme is listed for ${scheme.state}; user state is unknown`,
        }],
      });
    } else if (sourceState !== userState) {
      addResult("scheme_metadata", {
        status: "no_match",
        checks: [{
          field: "schemeJurisdiction",
          result: "no_match",
          reason: `scheme is listed for ${scheme.state}; user is in ${profile.state}`,
        }],
      });
    }
  }

  // Eligibility extraction can legitimately return no machine-readable stage
  // for a scheme. Strong stage labels in its official title/tags are still
  // explicit source evidence, so use them as a conservative fallback.
  const ruleEducationTargets = classifyEducationTargets(groqRules?.educationLevel);
  const titleTargets = classifyEducationTargets([scheme.name, ...(scheme.tags || [])]);
  if (titleTargets.school || titleTargets.higher) {
    const result = verifyEducationStage(profile, titleTargets);
    if (result && (result.result === "no_match" || (!ruleEducationTargets.school && !ruleEducationTargets.higher))) {
      addResult("scheme_title", {
        status: result.result,
        checks: [{ field: "educationLevel", ...result }],
      });
    }
  }

  const status = sawNoMatch
    ? "no_match"
    : sawUnknown
    ? "unknown"
    : sawMatch
    ? "match"
    : "unknown";

  return { status, checks, sources, excludedFromRecommendations };
};
