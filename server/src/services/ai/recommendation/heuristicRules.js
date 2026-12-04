// Deterministic eligibility rules extracted during ingestion.
//
// Ported from the pre-LLM normalizer: explicit gender, caste, education,
// occupation, age, and income patterns run over the eligibility clauses only.
// Exclusion/relaxation/preference/definition clauses are filtered out first so
// "age relaxation for SC/ST" never becomes a caste restriction.
//
// These rules are a fallback tier. The sync writes them as a successful
// extraction, so request-time verification can filter immediately without
// spending Groq quota; the LLM warmer only fills schemes where no rule was
// found here.

import {
  eligibilityRulesSchema,
  normalizeRules,
} from "../../../validators/eligibilityRulesValidator.js";

export const HEURISTIC_MODEL_VERSION = "regex:eligibility-rules-v1";

const normalizeText = (value) => {
  if (!value) return "";

  return String(value)
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/&gt;/gi, ">")
    .replace(/&lt;/gi, "<")
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\*{1,3}/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
};

const hasAnyPattern = (text, patterns) => patterns.some((pattern) => pattern.test(text));

const parseCurrencyAmount = (value, unit = "") => {
  if (!value) return null;

  const cleaned = String(value)
    .replace(/,/g, "")
    .replace(/₹/g, "")
    .replace(/\brs\.?\b/gi, "")
    .trim();

  const number = parseFloat(cleaned);
  if (!Number.isFinite(number)) return null;

  const normalizedUnit = unit.toLowerCase();
  const amount =
    number *
    (normalizedUnit.includes("crore")
      ? 10000000
      : normalizedUnit.includes("lakh") || normalizedUnit.includes("lac")
      ? 100000
      : normalizedUnit.includes("thousand")
      ? 1000
      : 1);

  return Number.isSafeInteger(Math.round(amount)) && amount <= 2147483647
    ? Math.round(amount)
    : null;
};

// ── Clause splitting / classification ───────────────────────────────────

const splitEligibilityAndExclusions = (text) => {
  const normalized = normalizeText(text);
  const match = normalized.match(/\bExclusions?\s*:/i);

  if (!match) {
    return { positive: normalized, exclusions: "" };
  }

  return {
    positive: normalized.slice(0, match.index).trim(),
    exclusions: normalized.slice(match.index + match[0].length).trim(),
  };
};

const splitIntoClauses = (text) => {
  if (!text) return [];

  const prepared = normalizeText(text)
    .replace(/\b(Essential Qualifications?)\b/gi, "\n$1\n")
    .replace(/\b(Desirable Qualifications?)\b/gi, "\n$1\n")
    .replace(/\b(Preference\s*\/\s*Weightage)\b/gi, "\n$1\n")
    .replace(/\b(Exclusions?)\s*:/gi, "\n$1:\n")
    // "Rs. 2.5 lakh" must stay in one clause; otherwise the amount is orphaned
    // and income rules silently disappear.
    .replace(/\b(Rs|No|Dr|Smt|Shri|Sr|Jr)\./gi, "$1\u0000");

  return prepared
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((clause) =>
      clause
        .replace(/\u0000/g, ".")
        .replace(/^\s*[-*•]\s*/, "")
        .replace(/^\s*\d+[.)]\s*/, "")
        .trim()
    )
    .filter((clause) => clause.length >= 8);
};

const isRelaxationClause = (clause) => {
  const text = clause.toLowerCase();
  return (
    /\bage relaxation\b/.test(text) ||
    /\brelaxation of\b/.test(text) ||
    /\brelaxation\b.*\byears?\b/.test(text) ||
    /\brelaxed by\b/.test(text)
  );
};

const isMentorClause = (clause) => {
  const text = clause.toLowerCase();
  return (
    /\bmentor\b/.test(text) ||
    /\bguide\b/.test(text) ||
    /\bco-guide\b/.test(text) ||
    /\bco guide\b/.test(text)
  );
};

const isNoteClause = (clause) => {
  const text = clause
    .toLowerCase()
    .trim()
    .replace(/^>+\s*/, "")
    .replace(/^\*{1,3}\s*/, "")
    .replace(/^\*{1,3}\s*:\s*/, ":")
    .trim();

  return (
    /^note\s*:/.test(text) ||
    /^note\b/.test(text) ||
    /\bfor information only\b/.test(text) ||
    /\bplease note\b/.test(text)
  );
};

const isOperationalClause = (clause) => {
  const text = clause.toLowerCase().trim();
  return (
    /\battendance\b/.test(text) ||
    /\bbiometric\b/.test(text) ||
    /\baebas\b/.test(text) ||
    /\bon the job training\b/.test(text) ||
    /\bojt\b/.test(text) ||
    /\btraining provider\b/.test(text) ||
    /\bfinal assessment\b/.test(text) ||
    /\bcompletion of ojt\b/.test(text) ||
    /\bspecial exemptions?\b/.test(text) ||
    /\bproject work\b/.test(text)
  );
};

const isContinuationClause = (clause) => {
  const text = clause.toLowerCase().trim();
  return /^(should|must|shall|may|can|and|or|also|such|whose|which|that|provided|provided that)\b/.test(
    text
  );
};

const isMentorContinuationClause = (clause) => {
  const text = clause.toLowerCase().trim();
  return (
    isContinuationClause(clause) ||
    /^degree\b/.test(text) ||
    /^in\s+(science|engineering|technology|medicine|arts|commerce)\b/.test(text)
  );
};

const hasExplicitApplicantSignal = (clause) => {
  const text = clause.toLowerCase();
  return (
    /\bapplicant\b/.test(text) ||
    /\bapplicants\b/.test(text) ||
    /\bcandidate\b/.test(text) ||
    /\bcandidates\b/.test(text) ||
    /\bstudent\b/.test(text) ||
    /\bstudents\b/.test(text) ||
    /\bfellow\b/.test(text) ||
    /\bfellows\b/.test(text) ||
    /\bbeneficiary\b/.test(text) ||
    /\bbeneficiaries\b/.test(text)
  );
};

const isGeneralInstitutionClause = (clause) => {
  const text = clause.toLowerCase();
  return (
    /\bhost institution\b/.test(text) ||
    /\binstitution should\b/.test(text) ||
    /\bresearch institution\b/.test(text)
  );
};

const isPreferenceClause = (clause) => {
  const text = clause.toLowerCase().trim();
  return (
    /^preference\s*\/\s*weightage\b/.test(text) ||
    /\bpreference will be given\b/.test(text) ||
    /\bpreference shall be given\b/.test(text) ||
    /\bpreference is given\b/.test(text) ||
    /\bpreference to\b/.test(text) ||
    /\bpriority will be given\b/.test(text) ||
    /\bpriority shall be given\b/.test(text) ||
    /\bpriority is given\b/.test(text) ||
    /\btie[-\s]?breaker\b/.test(text) ||
    /\bin case of a tie\b/.test(text) ||
    /\bin the event of a tie\b/.test(text) ||
    /\bwhere multiple applicants\b.*\bpreference\b/.test(text)
  );
};

const isDefinitionClause = (clause) => {
  const text = clause.toLowerCase().trim();
  return (
    /^the word .+ means\b/.test(text) ||
    /^the term .+ means\b/.test(text) ||
    /\bwill be considered part of the family\b/.test(text) ||
    /\bconsidered part of the family\b/.test(text)
  );
};

const getQualificationSection = (clause) => {
  const text = clause.toLowerCase().trim();
  if (/^essential qualifications?$/.test(text)) return "essential";
  if (/^desirable qualifications?$/.test(text)) return "desirable";
  return null;
};

const isPreferenceHeading = (clause) =>
  /^preference\s*\/\s*weightage\b/.test(clause.toLowerCase().trim());

const isAgeHeading = (clause) => /^age limit\b/i.test(clause.trim());

const classifyClause = (
  clause,
  previousType = null,
  previousClause = "",
  qualificationContext = null
) => {
  const qualificationSection = getQualificationSection(clause);
  if (qualificationSection === "essential") return "essential-section";
  if (qualificationSection === "desirable") return "desirable-section";
  if (isPreferenceHeading(clause)) return "preference-section";
  if (isAgeHeading(clause)) return "age-section";
  if (isRelaxationClause(clause)) return "relaxation";
  if (isNoteClause(clause)) return "note";
  if (isPreferenceClause(clause)) return "preference";
  if (isDefinitionClause(clause)) return "definition";
  if (isOperationalClause(clause)) return "operational";
  if (isMentorClause(clause)) return "mentor";
  if (isGeneralInstitutionClause(clause)) return "institution";

  if (qualificationContext === "preference") return "preference";
  if (qualificationContext === "desirable") return "desirable";
  if (qualificationContext === "essential") return "eligibility";

  if (
    previousType === "mentor" &&
    isMentorContinuationClause(clause) &&
    !hasExplicitApplicantSignal(clause)
  ) {
    return "mentor";
  }

  if (
    previousType === "institution" &&
    isContinuationClause(clause) &&
    !hasExplicitApplicantSignal(clause)
  ) {
    return "institution";
  }

  return "eligibility";
};

const classifyClausesWithContext = (clauses) => {
  const classified = [];

  let previousType = null;
  let previousClause = "";
  let qualificationContext = null;

  for (const clause of clauses) {
    const trimmed = clause.trim();
    const section = getQualificationSection(clause);

    if (section === "essential") {
      qualificationContext = "essential";
      classified.push({ clause, type: "essential-section", qualificationContext });
      previousType = "essential-section";
      previousClause = clause;
      continue;
    }

    if (section === "desirable") {
      qualificationContext = "desirable";
      classified.push({ clause, type: "desirable-section", qualificationContext });
      previousType = "desirable-section";
      previousClause = clause;
      continue;
    }

    if (isPreferenceHeading(clause)) {
      qualificationContext = "preference";
      classified.push({ clause, type: "preference-section", qualificationContext });
      previousType = "preference-section";
      previousClause = clause;
      continue;
    }

    if (isAgeHeading(clause)) {
      qualificationContext = null;
      classified.push({ clause, type: "age-section", qualificationContext: null });
      previousType = "age-section";
      previousClause = clause;
      continue;
    }

    if (/^exclusions?\s*:/i.test(trimmed)) {
      qualificationContext = null;
      classified.push({ clause, type: "exclusion-section", qualificationContext: null });
      previousType = "exclusion-section";
      previousClause = clause;
      continue;
    }

    let finalType = classifyClause(clause, previousType, previousClause, qualificationContext);

    if (previousType === "age-section" && isNoteClause(clause)) finalType = "note";
    if (previousType === "age-section" && !isNoteClause(clause) && !isRelaxationClause(clause)) {
      finalType = "age-eligibility";
    }

    classified.push({ clause, type: finalType, qualificationContext });
    previousType = finalType;
    previousClause = clause;
  }

  return classified;
};

// ── Field extractors ────────────────────────────────────────────────────

const extractExplicitCategories = (text) => {
  const normalized = normalizeText(text).toLowerCase();
  const categories = new Set();

  const rules = [
    {
      key: "sc",
      patterns: [
        /\bscheduled caste\b/i,
        /\bscheduled castes\b/i,
        /\bsc\s+category\b/i,
        /\bsc\s*\/\s*st\b/i,
      ],
    },
    {
      key: "st",
      patterns: [
        /\bscheduled tribe\b/i,
        /\bscheduled tribes\b/i,
        /\bst\s+category\b/i,
        /\bsc\s*\/\s*st\b/i,
      ],
    },
    {
      key: "obc",
      patterns: [
        /\bother backward class\b/i,
        /\bother backward classes\b/i,
        /\bobc\s+category\b/i,
        /\bobc\b/i,
      ],
    },
    {
      key: "mbc",
      patterns: [/\bmost backward class\b/i, /\bmost backward classes\b/i, /\bmbc\b/i],
    },
    {
      key: "ews",
      patterns: [
        /\beconomically weaker section\b/i,
        /\beconomically weaker sections\b/i,
        /\bews\s+category\b/i,
        /\bews\b/i,
      ],
    },
    {
      key: "dnt",
      patterns: [
        /\bde[-\s]?notified\b/i,
        /\bdenotified\b/i,
        /\bnomadic\b/i,
        /\bsemi[-\s]?nomadic\b/i,
        /\bdnt\b/i,
      ],
    },
    {
      key: "minority",
      patterns: [
        /\bminority community\b/i,
        /\bminority communities\b/i,
        /\bminorities\b/i,
        /\breligious minority\b/i,
      ],
    },
  ];

  for (const rule of rules) {
    if (hasAnyPattern(normalized, rule.patterns)) categories.add(rule.key);
  }

  return [...categories];
};

const extractExplicitGender = (text) => {
  const normalized = normalizeText(text).toLowerCase();

  const femaleApplicant =
    /\b(?:female|women|woman|girl|girls)\s+(?:applicant|applicants|beneficiary|beneficiaries|candidate|candidates)\b/.test(
      normalized
    ) ||
    /\b(?:applicant|applicants|beneficiary|beneficiaries|candidate|candidates)\s+(?:must be|should be|shall be|is|are)\s+(?:a\s+)?(?:female|woman|girl)\b/.test(
      normalized
    ) ||
    /\b(?:only|exclusively|solely)\s+(?:for\s+)?(?:women|woman|girls?|females?)\b/.test(normalized) ||
    /\b(?:women|girls?)\s+only\b/.test(normalized);

  const maleApplicant =
    /\b(?:male|men|man|boy|boys)\s+(?:applicant|applicants|beneficiary|beneficiaries|candidate|candidates)\b/.test(
      normalized
    ) ||
    /\b(?:applicant|applicants|beneficiary|beneficiaries|candidate|candidates)\s+(?:must be|should be|shall be|is|are)\s+(?:a\s+)?(?:male|man|boy)\b/.test(
      normalized
    ) ||
    /\b(?:only|exclusively|solely)\s+(?:for\s+)?(?:men|man|boys?|males?)\b/.test(normalized) ||
    /\b(?:men|boys?)\s+only\b/.test(normalized);

  if (femaleApplicant && !maleApplicant) return ["female"];
  if (maleApplicant && !femaleApplicant) return ["male"];
  return [];
};

const extractExplicitEducation = (text) => {
  const normalized = normalizeText(text).toLowerCase();
  const education = new Set();

  const hasCombinedDoctoralForm =
    /\bph\s*\.?\s*d\s*\.?\s*\/\s*m\s*\.?\s*d\s*\.?\s*\/\s*m\s*\.?\s*s\s*\.?\b/.test(
      normalized
    );
  const hasPhd =
    /\bph\s*\.?\s*d\s*\.?\b/.test(normalized) ||
    /\bdoctoral degree\b/.test(normalized) ||
    /\bdoctoral\b/.test(normalized) ||
    /\bdoctorate\b/.test(normalized) ||
    /\bpost[-\s]?doctoral\b/.test(normalized);

  if (hasPhd || hasCombinedDoctoralForm) education.add("phd");

  if (/\bclass\s*9\b/.test(normalized) || /\b9th\s*(?:class|standard)?\b/.test(normalized)) {
    education.add("9th");
  }

  if (
    /\bclass\s*10\b/.test(normalized) ||
    /\b10th\s*(?:class|standard)?\b/.test(normalized) ||
    /\bmatriculation\b/.test(normalized) ||
    /\bsecondary school\b/.test(normalized)
  ) {
    education.add("10th");
  }

  if (/\bclass\s*11\b/.test(normalized) || /\b11th\s*(?:class|standard)?\b/.test(normalized)) {
    education.add("11th");
  }

  if (
    /\bclass\s*12\b/.test(normalized) ||
    /\b12th\s*(?:class|standard)?\b/.test(normalized) ||
    /\bsenior secondary\b/.test(normalized) ||
    /\bhigher secondary\b/.test(normalized) ||
    /\bintermediate\b/.test(normalized) ||
    /\bplus two\b/.test(normalized) ||
    /\bhsslc\b/.test(normalized) ||
    /\bhigher\s+secondary\s+(?:school\s+)?leaving\s+certificate\b/.test(normalized)
  ) {
    education.add("12th");
  }

  if (/\bdiploma\b/.test(normalized) || /\bpolytechnic\b/.test(normalized)) {
    education.add("diploma");
  }

  if (
    /\bundergraduate\b/.test(normalized) ||
    /\bbachelor(?:'s)? degree\b/.test(normalized) ||
    /\bgraduate degree\b/.test(normalized)
  ) {
    education.add("undergraduate");
  }

  const hasMastersDegree =
    /\bmaster(?:'s)? degree\b/.test(normalized) ||
    /\bmaster degree\b/.test(normalized) ||
    /\bpostgraduate\b/.test(normalized) ||
    /\bpost graduation\b/.test(normalized) ||
    /\bm\s*\.?\s*s\s*\.?\s*(?:degree|in)\b/.test(normalized);
  const hasMedicalDegree =
    /\bm\s*\.?\s*d\s*\.?\s*(?:degree|in)\b/.test(normalized) ||
    /\bmedical degree\b/.test(normalized);

  if ((hasMastersDegree || hasMedicalDegree) && !hasCombinedDoctoralForm) {
    education.add("postgraduate");
  }

  if (
    /\bprofessional course\b/.test(normalized) ||
    /\bprofessional degree\b/.test(normalized) ||
    /\bprofessional qualification\b/.test(normalized)
  ) {
    education.add("professional");
  }

  if (/\bbelow\s+(?:class\s*)?10\b/.test(normalized) || /\bbelow\s+10th\b/.test(normalized)) {
    education.add("below 10th");
  }

  return [...education];
};

const extractExplicitOccupations = (text) => {
  const normalized = normalizeText(text).toLowerCase();
  const occupations = new Set();

  const rules = [
    {
      key: "farmer",
      patterns: [
        /\bcultivator\b/i,
        /\bfarmers?\b/i,
        /\bagricultural worker\b/i,
        /\bperson engaged in farming\b/i,
      ],
    },
    {
      key: "fisherman",
      patterns: [
        /\bfisherman\b/i,
        /\bfishermen\b/i,
        /\bfisher\b/i,
        /\bperson engaged in fishing\b/i,
      ],
    },
    { key: "weaver", patterns: [/\bweaver\b/i, /\bhandloom weaver\b/i] },
    {
      key: "student",
      patterns: [
        /\bstudent\b/i,
        /\bschool student\b/i,
        /\bcollege student\b/i,
        /\bpupil\b/i,
      ],
    },
    {
      key: "artisan",
      patterns: [/\bartisan\b/i, /\bcraftsperson\b/i, /\bcraft worker\b/i],
    },
    {
      key: "entrepreneur",
      patterns: [/\bentrepreneur\b/i, /\bbusiness owner\b/i, /\bbusinessperson\b/i],
    },
    {
      key: "worker",
      patterns: [/\blabou?rer\b/i, /\bwage worker\b/i, /\bdaily wage worker\b/i],
    },
  ];

  for (const rule of rules) {
    if (hasAnyPattern(normalized, rule.patterns)) occupations.add(rule.key);
  }

  return [...occupations];
};

const extractIncomeLimits = (text) => {
  const normalized = normalizeText(text);
  let minIncome = null;
  let maxIncome = null;

  const maxPatterns = [
    /\b(?:annual|yearly|family)?\s*income\b.{0,80}?\b(?:not exceed|less than|below|upto|up to|maximum)\s*(?:₹|rs\.?)?\s*([\d,.]+)\s*(crore|crores|lakh|lakhs|lac|lacs|thousand)?/i,
    /\b(?:income|annual income|yearly income)\b.{0,60}?(?:₹|rs\.?)\s*([\d,.]+)\s*(crore|crores|lakh|lakhs|lac|lacs|thousand)?/i,
    /(?:₹|rs\.?)\s*([\d,.]+)\s*(crore|crores|lakh|lakhs|lac|lacs|thousand)?\s*(?:per year|annually|annual)/i,
  ];

  for (const pattern of maxPatterns) {
    const match = normalized.match(pattern);
    if (!match) continue;

    const amount = parseCurrencyAmount(match[1], match[2]);
    if (amount !== null) {
      maxIncome = amount;
      break;
    }
  }

  const minPatterns = [
    /\bincome\b.{0,60}?\b(?:minimum|at least|not less than)\s*(?:₹|rs\.?)?\s*([\d,.]+)\s*(crore|crores|lakh|lakhs|lac|lacs|thousand)?/i,
    /(?:₹|rs\.?)\s*([\d,.]+)\s*(crore|crores|lakh|lakhs|lac|lacs|thousand)?\s*(?:minimum|at least)/i,
  ];

  for (const pattern of minPatterns) {
    const match = normalized.match(pattern);
    if (!match) continue;

    const amount = parseCurrencyAmount(match[1], match[2]);
    if (amount !== null) {
      minIncome = amount;
      break;
    }
  }

  return { minIncome, maxIncome };
};

const validAge = (value) => Number.isInteger(value) && value >= 1 && value <= 120;

const extractAgeLimits = (text) => {
  const normalized = normalizeText(text).toLowerCase();

  // "45 years for graduates" is a qualification-dependent rule, not a general
  // age band for every applicant.
  const hasQualificationDependentAge =
    /\b(?:below|under|less than|upto|up to|not exceed)\s+\d{1,3}\s+years?\s+for\s+(?:graduates?|post\s*graduates?|postgraduates?|phd|doctorate|btech|mtech)\b/i.test(
      normalized
    ) ||
    /\b\d{1,3}\s+years?\s+(?:for\s+)?(?:graduates?|post\s*graduates?|postgraduates?|phd|doctorate|btech|mtech)\b/i.test(
      normalized
    ) ||
    /\b(?:graduates?|post\s*graduates?|postgraduates?|phd|doctorate|btech|mtech)\b.{0,100}?\b\d{1,3}\s+years?\b/i.test(
      normalized
    ) ||
    /\b(?:graduates?|post\s*graduates?|postgraduates?|phd|doctorate|btech|mtech)\b.{0,100}?\b(?:below|under|less than|upto|up to|not exceed)\s+\d{1,3}\b/i.test(
      normalized
    );

  let minAge = null;
  let maxAge = null;

  const rangeMatch =
    normalized.match(/\bbetween\s+(\d{1,3})\s+and\s+(\d{1,3})\s+years?\b/i) ||
    normalized.match(/\b(\d{1,3})\s*(?:years?\s*)?(?:to|-|–|—)\s*(\d{1,3})\s*years?\b/i);

  if (rangeMatch) {
    minAge = Number(rangeMatch[1]);
    maxAge = Number(rangeMatch[2]);
  }

  const agedBetweenMatch = normalized.match(
    /\baged\s+between\s+(\d{1,3})\s+and\s+(\d{1,3})\s+years?\b/
  );
  if (agedBetweenMatch) {
    minAge = Number(agedBetweenMatch[1]);
    maxAge = Number(agedBetweenMatch[2]);
  }

  const agedOrAboveMatch = normalized.match(/\baged\s+(\d{1,3})\s+years?\s+or\s+above\b/);
  if (agedOrAboveMatch) minAge = Number(agedOrAboveMatch[1]);

  const plusMatch = normalized.match(/\bage\s*(?:of\s*)?(\d{1,3})\s*\+/);
  if (plusMatch) minAge = Number(plusMatch[1]);

  const aboveMatch = normalized.match(/\b(?:age|aged)?\s*(?:above|over)\s+(\d{1,3})\s*years?\b/);
  if (aboveMatch) minAge = Number(aboveMatch[1]);

  const upperMatch = normalized.match(/\b(?:age|aged)?\s*(?:under|below|less than)\s+(\d{1,3})\s*years?\b/);
  if (upperMatch) maxAge = Number(upperMatch[1]);

  const exceedMatch = normalized.match(
    /\bage\b.{0,50}?\b(?:not exceed|should not exceed|maximum|max)\s*(\d{1,3})/i
  );
  if (exceedMatch) maxAge = Number(exceedMatch[1]);

  const upperLimitMatch = normalized.match(/\b(?:upper age limit|upper age)\b.{0,30}?\b(\d{1,3})\b/);
  if (upperLimitMatch) maxAge = Number(upperLimitMatch[1]);

  if (hasQualificationDependentAge) {
    minAge = null;
    maxAge = null;
  }

  // Reject implausible parses (e.g. a year range "2019-2020") and inverted bands.
  if (!validAge(minAge)) minAge = null;
  if (!validAge(maxAge)) maxAge = null;
  if (minAge !== null && maxAge !== null && minAge >= maxAge) {
    minAge = null;
    maxAge = null;
  }

  return { minAge, maxAge };
};

/**
 * Extracts deterministic eligibility rules from raw eligibility text.
 * Returns null when no explicit criterion is found, so the caller can leave
 * the scheme for LLM extraction instead of persisting an empty rule set.
 */
export const extractHeuristicRules = (eligibilityText) => {
  const text = normalizeText(eligibilityText);
  if (!text) return null;

  const { positive } = splitEligibilityAndExclusions(text);
  const classified = classifyClausesWithContext(splitIntoClauses(positive));
  const eligibilityTextOnly = classified
    .filter((item) => item.type === "eligibility")
    .map((item) => item.clause)
    .join(" ");

  if (!eligibilityTextOnly && classified.length === 0) return null;

  const categories = extractExplicitCategories(eligibilityTextOnly);
  const gender = extractExplicitGender(eligibilityTextOnly);
  const educationLevel = extractExplicitEducation(eligibilityTextOnly);
  const occupation = extractExplicitOccupations(eligibilityTextOnly);
  // Age is parsed per clause: joining clauses lets an unrelated "must be"
  // trigger the qualification-dependent guard, and tenure text ("3 to 5 years")
  // must not become an age band.
  let minAge = null;
  let maxAge = null;
  for (const item of classified) {
    if (
      item.type !== "eligibility" &&
      item.type !== "age-section" &&
      item.type !== "age-eligibility"
    ) {
      continue;
    }
    const hasAgeSignal =
      /\bage\b|\baged\b|upper age|age limit/i.test(item.clause) ||
      (/\byears?\b/i.test(item.clause) &&
        /\b(?:applicant|candidate|student|beneficiary|scholar|fellow|person|member)s?\b/i.test(
          item.clause
        ));
    if (!hasAgeSignal) continue;

    const parsed = extractAgeLimits(item.clause);
    if (parsed.minAge !== null) {
      minAge = minAge === null ? parsed.minAge : Math.max(minAge, parsed.minAge);
    }
    if (parsed.maxAge !== null) {
      maxAge = maxAge === null ? parsed.maxAge : Math.min(maxAge, parsed.maxAge);
    }
  }
  if (minAge !== null && maxAge !== null && minAge >= maxAge) {
    minAge = null;
    maxAge = null;
  }
  const income = extractIncomeLimits(eligibilityTextOnly);

  const hasAge = minAge !== null || maxAge !== null;
  const hasCriteria =
    hasAge ||
    gender.length > 0 ||
    categories.length > 0 ||
    educationLevel.length > 0 ||
    occupation.length > 0 ||
    income.minIncome !== null ||
    income.maxIncome !== null;

  if (!hasCriteria) return null;

  return eligibilityRulesSchema.parse(
    normalizeRules({
      age: hasAge ? { min: minAge, max: maxAge } : null,
      gender: gender.length ? gender : null,
      minAnnualIncome: income.minIncome,
      maxAnnualIncome: income.maxIncome,
      state: null,
      casteCategory: categories.length ? categories : null,
      occupation: occupation.length ? occupation : null,
      educationLevel: educationLevel.length ? educationLevel : null,
      schoolType: null,
      maritalStatus: null,
      residency: null,
      unknownCriteria: [],
      sourceEvidence: [],
    })
  );
};

