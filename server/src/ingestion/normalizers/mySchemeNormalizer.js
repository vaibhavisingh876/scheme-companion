import crypto from "crypto";

const stateMap = {
  "andhra pradesh": "andhrapradesh",
  "arunachal pradesh": "arunachalpradesh",
  assam: "assam",
  bihar: "bihar",
  chhattisgarh: "chhattisgarh",
  goa: "goa",
  gujarat: "gujarat",
  haryana: "haryana",
  "himachal pradesh": "himachalpradesh",
  jharkhand: "jharkhand",
  karnataka: "karnataka",
  kerala: "kerala",
  "madhya pradesh": "madhyapradesh",
  maharashtra: "maharashtra",
  manipur: "manipur",
  meghalaya: "meghalaya",
  mizoram: "mizoram",
  nagaland: "nagaland",
  odisha: "odisha",
  orissa: "odisha",
  punjab: "punjab",
  rajasthan: "rajasthan",
  sikkim: "sikkim",
  "tamil nadu": "tamilnadu",
  telangana: "telangana",
  tripura: "tripura",
  "uttar pradesh": "uttarpradesh",
  uttarakhand: "uttarakhand",
  "west bengal": "westbengal",
  delhi: "delhi",
  "jammu and kashmir": "jammuandkashmir",
  ladakh: "ladakh",
  puducherry: "puducherry",
  chandigarh: "chandigarh",
  "dadra and nagar haveli and daman and diu":
    "dadranagarhavelianddamananddiu",
  "dadra & nagar haveli and daman & diu":
    "dadranagarhavelianddamananddiu",
  lakshadweep: "lakshadweep",
  "andaman and nicobar islands":
    "andamanandnicobarislands",
};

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

const extractRichText = (node) => {
  if (!node) return "";

  if (typeof node === "string") {
    return normalizeText(node);
  }

  if (Array.isArray(node)) {
    return node
      .map(extractRichText)
      .filter(Boolean)
      .join("\n");
  }

  if (typeof node === "object") {
    const parts = [];

    if (node.text) {
      parts.push(String(node.text));
    }

    if (node.children) {
      parts.push(extractRichText(node.children));
    }

    if (node.content) {
      parts.push(extractRichText(node.content));
    }

    if (node.value) {
      parts.push(String(node.value));
    }

    return normalizeText(
      parts.filter(Boolean).join("\n")
    );
  }

  return "";
};

const normalizeTags = (tags) => {
  if (!Array.isArray(tags)) return [];

  return tags
    .map(normalizeText)
    .filter(Boolean)
    .map((tag) => tag.toLowerCase());
};

const extractBenefitsText = (detail) => {
  const benefits =
    detail?.schemeContent?.benefits;

  if (!benefits) return "";

  if (typeof benefits === "string") {
    return normalizeText(benefits);
  }

  return extractRichText(benefits);
};

const extractDocumentsText = (detail) => {
  const content = detail?.schemeContent;

  if (!content) return "";

  if (content.documentsRequired_md) {
    return normalizeText(content.documentsRequired_md);
  }

  if (typeof content.documentsRequired === "string") {
    return normalizeText(content.documentsRequired);
  }

  if (content.documentsRequired) {
    return extractRichText(content.documentsRequired);
  }

  return "";
};

const extractEligibility = (detail) => {
  const eligibilityCriteria =
    detail?.eligibilityCriteria;

  let eligibilityText = "";

  if (
    eligibilityCriteria?.eligibilityDescription_md
  ) {
    eligibilityText = normalizeText(
      eligibilityCriteria.eligibilityDescription_md
    );
  } else if (
    eligibilityCriteria?.eligibilityDescription
  ) {
    eligibilityText = extractRichText(
      eligibilityCriteria.eligibilityDescription
    );
  } else if (eligibilityCriteria) {
    eligibilityText =
      extractRichText(eligibilityCriteria);
  }

  const exclusions =
    detail?.schemeContent?.exclusions;

  let exclusionText = "";

  if (typeof exclusions === "string") {
    exclusionText = normalizeText(exclusions);
  } else if (exclusions) {
    exclusionText =
      extractRichText(exclusions);
  }

  if (exclusionText) {
    return `${eligibilityText}\n\nExclusions: ${exclusionText}`;
  }

  return eligibilityText;
};

const normalizeState = (
  state
) => {
  if (!state) return "all";

  const normalized =
    normalizeText(state)
      .toLowerCase();

  return (
    stateMap[
      normalized
    ] ||
    normalized.replace(
      /[^a-z0-9]/g,
      ""
    )
  );
};

const extractStateList = (
  detail,
  fallback = {}
) => {
  const states = new Set();

  const basicState =
    detail?.basicDetails?.state
      ?.label ||
    detail?.basicDetails?.state
      ?.name;

  if (basicState) {
    states.add(
      normalizeState(
        basicState
      )
    );
  }

  const beneficiaryState =
    fallback?.beneficiaryState;

  if (
    Array.isArray(
      beneficiaryState
    )
  ) {
    for (
      const state of beneficiaryState
    ) {
      if (
        state &&
        normalizeText(
          state
        ).toLowerCase() !==
          "all"
      ) {
        states.add(
          normalizeState(
            state
          )
        );
      }
    }
  }

  if (states.size === 0) {
    return ["all"];
  }

  return [
    ...states,
  ];
};

const extractApplicationLink = (
  detail
) => {
  const applicationProcess =
    detail?.schemeContent
      ?.applicationProcess;

  if (
    Array.isArray(
      applicationProcess
    )
  ) {
    for (
      const item of applicationProcess
    ) {
      if (item?.url) {
        return item.url;
      }

      if (item?.link) {
        return item.link;
      }
    }
  }

  if (
    detail?.applicationLink
  ) {
    return detail.applicationLink;
  }

  return null;
};

const detectScholarship = (
  name,
  tags,
  eligibility
) => {
  const text =
    normalizeText(
      `${name || ""} ${tags.join(
        " "
      )} ${eligibility || ""}`
    ).toLowerCase();

  return (
    /\bscholarship\b/.test(
      text
    ) ||
    /\bscholarships\b/.test(
      text
    )
  );
};

export const normalizeMyScheme =
  async (
    detail,
    searchFields = {}
  ) => {
    if (!detail) {
      return null;
    }

    const basicDetails =
      detail.basicDetails ||
      {};

    const name =
      basicDetails.schemeName ||
      searchFields.schemeName ||
      "";

    const description =
      normalizeText(
        basicDetails.briefDescription ||
          detail?.schemeContent?.briefDescription ||
          detail?.schemeContent?.detailedDescription ||
          basicDetails.description ||
          searchFields.briefDescription ||
          ""
      );

    const eligibility =
      extractEligibility(
        detail
      );

    const tags =
      normalizeTags(
        detail.tags ||
          basicDetails.tags ||
          searchFields.tags ||
          []
      );

    const benefits =
      extractBenefitsText(
        detail
      );

    const allowedStates =
      extractStateList(
        detail,
        searchFields
      );

    const category =
      searchFields
        .schemeCategory?.[0] ||
      basicDetails
        .schemeCategory?.[0] ||
      "all";

    const ministryValue =
      basicDetails
        .nodalMinistryName ||
      searchFields
        .nodalMinistryName ||
      null;
    // The portal sometimes returns a ministry as a { label, value } object.
    // Keep the normalized record and its checksum aligned with the String DB column.
    const ministry =
      ministryValue && typeof ministryValue === "object"
        ? ministryValue.label || ministryValue.name || ministryValue.value || null
        : ministryValue;

    const schemeFor =
      basicDetails.schemeFor ||
      searchFields.schemeFor ||
      "Individual";

    const applicationLink =
      extractApplicationLink(
        detail
      );

    const externalId =
      detail.slug ||
      basicDetails.slug ||
      searchFields.slug ||
      "";

    const sourceUrl = externalId
      ? `https://www.myscheme.gov.in/schemes/${externalId}`
      : null;

    const isScholarship =
      detectScholarship(
        name,
        tags,
        eligibility
      );

    const normalizedForChecksum =
      {
        name,
        description,
        benefits,
        eligibility,
        category,
        ministry,
        allowedStates,
        isScholarship,
        tags,
        schemeFor,
      };

    const checksum =
      crypto
        .createHash("sha256")
        .update(
          JSON.stringify(
            normalizedForChecksum
          )
        )
        .digest("hex");

    return {
      externalId,
      name,
      description,
      benefits,
      eligibility,
      category,
      ministry,

      state:
        allowedStates[0] ||
        "all",

      isScholarship,

      schemeFor,
      applicationLink,
      sourceUrl,

      documentsRequired:
        extractDocumentsText(detail),

      tags,

      sourceId: "myscheme",

      checksum,
    };
  };
