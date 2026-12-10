const cleanText = (value) => {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
};

/**
 * Builds the query text used for the user's semantic embedding.
 */
export const buildQueryText = (profile, rawMessage = "") => {
  const parts = [];
  const raw = String(rawMessage || "");

  const mentionsEducation =
    /\b(?:education|school|college|university|stud(?:y|ies)|tuition|fees?|graduation|graduate|degree|diploma|scholarship)\b/i.test(raw) ||
    (profile.educationLevel && profile.educationLevel !== "unknown");
  const isSchoolLevel =
    profile.educationLevel === "school" ||
    /\b(?:class\s*(?:[6-9]|1[0-2])|[6-9]th|1[0-2]th|10th|12th|matric|secondary|higher secondary)\b/i.test(raw);
  const isHigherEducation =
    profile.educationLevel === "higher_education" ||
    /\b(?:graduation|graduate|college|university|degree|bachelor|master|b\.?tech|m\.?tech|mba|ph\.?d|diploma)\b/i.test(raw);
  const asksAbroad =
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|study|education))\b/i.test(raw);
  const asksLoan =
    /\b(?:loan|credit|finance|udhaar)\b/i.test(raw) ||
    (Array.isArray(profile.supportTypes) && profile.supportTypes.includes("education_loan"));

  // 1. Translated scheme vocabulary is the primary retrieval anchor
  if (profile.searchQuery && profile.searchQuery.trim()) {
    parts.push(`scheme search query: ${profile.searchQuery.trim()}`);
  }

  // Overseas terms must be explicit; otherwise a generic education query is
  // dominated by domestic school scholarships.
  if (asksAbroad) {
    parts.push(
      "study abroad scholarship, overseas education financial assistance, foreign university scholarship, overseas education loan"
    );
  }

  // Match the search vocabulary to the beneficiary's actual study stage. A
  // request for graduation/college must not be pulled toward Class 11/12 aid.
  if (mentionsEducation) {
    if (isSchoolLevel) {
      parts.push(
        "school education financial assistance, Class 11 and 12 scholarship, tuition fee support, student aid"
      );
    }
    if (isHigherEducation) {
      parts.push(
        "higher education scholarship, college and university financial assistance, graduation scholarship, tuition fee support"
      );
    }
  }

  if (asksLoan && mentionsEducation) {
    parts.push(
      "education loan, student loan, education loan interest subsidy"
    );
  }
  if (/\b(?:ews|economically weaker section)\b/i.test(raw)) {
    parts.push("Economically Weaker Section EWS education support");
  }
  if (/\b(?:only|single)\s+girl\s+child\b/i.test(raw)) {
    parts.push("single girl child scholarship, only girl child education assistance");
  }

  // 2. Beneficiary primary intent and study stage
  if (
    profile.primaryIntent &&
    profile.primaryIntent !== "unknown"
  ) {
    parts.push(
      `intent: ${profile.primaryIntent.replace(/-/g, " ")}`
    );
  }

  if (
    profile.educationLevel &&
    profile.educationLevel !== "unknown"
  ) {
    const education =
      profile.educationLevel === "higher_education"
        ? "higher education"
        : "school level";

    parts.push(`education: ${education}`);
  }

  // 3. Raw user message context
  if (rawMessage && rawMessage.trim()) {
    parts.push(`original query: ${rawMessage.trim()}`);
  }

  return (
    cleanText(parts.join(" | ")) ||
    "government scheme citizen welfare"
  );
};

/**
 * Builds the text passed to PostgreSQL full-text search. The profile's official
 * vocabulary is combined with the raw message and stage-specific phrases so
 * keyword recall matches the intent used for the embedding.
 */
export const buildRetrievalKeywordText = (profile, rawMessage = "") => {
  const raw = String(rawMessage || "");
  const mentionsEducation =
    /\b(?:education|school|college|university|stud(?:y|ies)|tuition|fees?|graduation|graduate|degree|diploma|scholarship)\b/i.test(raw) ||
    (profile.educationLevel && profile.educationLevel !== "unknown");
  const isSchoolLevel =
    profile.educationLevel === "school" ||
    /\b(?:class\s*(?:[6-9]|1[0-2])|[6-9]th|1[0-2]th|10th|12th|matric|secondary|higher secondary)\b/i.test(raw);
  const isHigherEducation =
    profile.educationLevel === "higher_education" ||
    /\b(?:graduation|graduate|college|university|degree|bachelor|master|b\.?tech|m\.?tech|mba|ph\.?d|diploma)\b/i.test(raw);
  const asksAbroad =
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|study|education))\b/i.test(raw);
  const asksLoan =
    /\b(?:loan|credit|finance|udhaar)\b/i.test(raw) ||
    (Array.isArray(profile.supportTypes) && profile.supportTypes.includes("education_loan"));
  const educationSearchTerms = [];
  if (mentionsEducation) {
    if (isSchoolLevel) {
      educationSearchTerms.push(
        "school education financial assistance, Class 11 and 12 scholarship, tuition fee support, student aid"
      );
    }
    if (isHigherEducation) {
      educationSearchTerms.push(
        "higher education scholarship, college and university financial assistance, graduation scholarship, tuition fee support"
      );
    }
  }
  const abroadSearchTerms = asksAbroad
    ? "study abroad scholarship, overseas education financial assistance, foreign university scholarship, overseas education loan"
    : "";
  const loanSearchTerms = asksLoan && mentionsEducation
    ? "education loan, student loan, education loan interest subsidy"
    : "";
  const ewsSearchTerms = /\b(?:ews|economically weaker section)\b/i.test(raw)
    ? "Economically Weaker Section EWS education support"
    : "";
  const singleGirlChildTerms = /\b(?:only|single)\s+girl\s+child\b/i.test(raw)
    ? "single girl child scholarship, only girl child education assistance"
    : "";
  return [
    profile.searchQuery,
    raw,
    abroadSearchTerms,
    ...educationSearchTerms,
    loanSearchTerms,
    ewsSearchTerms,
    singleGirlChildTerms,
  ]
    .filter(Boolean)
    .join(", ");
};
