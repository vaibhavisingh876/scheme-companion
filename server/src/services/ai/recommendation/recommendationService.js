import { getExtractor } from "../embeddingModel.js";
import { cosineSimilarity, normalizeState } from "../../../utils/helpers.js";
import prisma from "../../../config/prisma.js";
import { embeddingCache, candidateCache } from "../../../utils/cache.js";
import { buildQueryText } from "./searchTextBuilder.js";
import { extractUserProfile } from "../groqService.js";
import { keywordSearch } from "./keywordSearch.js";
import { reciprocalRankFusion } from "./rrf.js";
import { rerank, isRerankerActive } from "./reranker.js";
import { ensureEligibilityRules } from "./eligibilityService.js";
import { verifySchemeEligibility } from "./verification.js";
import { rankEligibilityResults, publicRelevanceScore } from "./ranking.js";
import { createMetrics, logMetrics } from "./metrics.js";

const MAX_RESULTS = 20;

// Hybrid retrieval configuration. Values are initial/experimental per the
// design doc; tune against the eval harness (server/eval).
const VECTOR_TOP_K = 100; // semantic candidates (recall-focused)
const KEYWORD_TOP_K = 100; // full-text candidates (recall-focused)
const CANDIDATE_POOL = 200; // max unique candidates after RRF fusion
const RERANK_INPUT = 50; // candidates passed to the reranker stage (and nothing after it)

// Only what scoring + hard filtering need. Embeddings dominate payload size, so
// text/display columns are fetched separately for the final top results.
const CANDIDATE_SELECT = {
  id: true,
  name: true,
  description: true,
  benefits: true,
  eligibility: true,
  category: true,
  ministry: true,
  state: true,
  tags: true,
  externalId: true,
  isScholarship: true,
  schemeFor: true,
  applicationLink: true,
  sourceUrl: true,
  descriptionEmbedding: true,
  eligibilityEmbedding: true,
  documentsRequired: true,
  createdAt: true,
};

const DISPLAY_SELECT = {
  id: true,
  name: true,
  description: true,
  benefits: true,
  eligibility: true,
  documentsRequired: true,
  category: true,
  ministry: true,
  state: true,
  isScholarship: true,
  schemeFor: true,
  applicationLink: true,
  sourceUrl: true,
  tags: true,
};

// Keep batches small enough for Supabase's session pooler to stream reliably.
const CANDIDATE_PAGE = 500;
let candidatesLoadPromise = null;
let candidateWarmRetryTimer = null;

const loadCandidates = async () => {
  // Read the current catalogue from PostgreSQL. A persistent JSON snapshot can
  // silently hide schemes added or changed by the six-hour sync.
  const rows = [];
  let skip = 0;

  for (;;) {
    let page = null;
    let attempts = 0;
    while (attempts < 5) {
      try {
        attempts++;
        page = await prisma.scheme.findMany({
          where: { isActive: true },
          select: CANDIDATE_SELECT,
          orderBy: { id: "asc" },
          skip,
          take: CANDIDATE_PAGE,
        });
        break;
      } catch (err) {
        if (attempts >= 5) throw err;
        const delayMs = Math.min(1000 * 2 ** (attempts - 1), 10000);
        console.warn(
          `[candidateCache] database connection dropped while loading page ${skip / CANDIDATE_PAGE + 1}; retrying in ${delayMs}ms (${attempts}/5): ${err.message}`
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    rows.push(...page);
    if (page.length < CANDIDATE_PAGE) break;
    skip += CANDIDATE_PAGE;
  }

  return rows;
};

const getCandidates = async () => {
  const cached = candidateCache.get("active");
  if (cached) return cached;

  if (!candidatesLoadPromise) {
    candidatesLoadPromise = loadCandidates()
      .then((rows) => {
        candidateCache.set("active", rows);
        return rows;
      })
      .finally(() => {
        candidatesLoadPromise = null;
      });
  }

  return candidatesLoadPromise;
};

export const warmCandidateCache = async () => {
  try {
    const rows = await getCandidates();
    console.log(` Candidate cache warmed (${rows.length} schemes).`);
  } catch (err) {
    console.error("❌ Candidate cache warm failed:", err.message);
    if (!candidateWarmRetryTimer) {
      candidateWarmRetryTimer = setTimeout(() => {
        candidateWarmRetryTimer = null;
        void warmCandidateCache();
      }, 30000);
      candidateWarmRetryTimer.unref?.();
    }
  }
  // Warm the Prisma connection + full-text path.
  try {
    await keywordSearch("pension", 1);
  } catch (err) {
    console.warn("⚠️ FTS warm skipped:", err.message);
  }
};

export const invalidateCandidateCache = () => {
  candidateCache.del("active");
};



const getQueryEmbedding = async (queryText) => {
  const cached = embeddingCache.get(queryText);
  if (cached) return cached;

  const extractor = await getExtractor();
  const output = await extractor(queryText, {
    pooling: "mean",
    normalize: true,
  });

  const embedding = Array.from(output.data);
  embeddingCache.set(queryText, embedding);
  return embedding;
};

const deduplicateSchemes = (schemes) => {
  const seen = new Set();
  return schemes.filter((s) => {
    const key =
      s.externalId?.trim() ||
      s.name?.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const ALL_STATE_TOKENS = new Set(["all", "allindia", "any"]);

// A scheme is usable when it is all-India or listed for the user's state.
// Filtering must happen BEFORE retrieval so out-of-state schemes do not
// consume the fixed-size candidate pool.
const stateAllowed = (schemeState, userState) => {
  if (!userState || userState === "unknown") return true;
  const state = normalizeState(schemeState) || "all";
  return ALL_STATE_TOKENS.has(state) || state === userState;
};

const INTENT_EVIDENCE = {
  "startup-funding": /\b(?:start[\s-]?ups?|incubat(?:or|ion)|seed fund(?:ing)?|venture capital|accelerator|angel investor|dpiit recognition|founders?)\b/i,
};

const getSchemeSearchText = (scheme) =>
  [scheme.name, scheme.description, scheme.benefits, scheme.eligibility, scheme.category, ...(scheme.tags || [])]
    .filter(Boolean)
    .join(" ");

const detectMedicalTreatmentRequest = (rawMessage) =>
  /\b(?:cancer|tumou?rs?|chemotherap\w*|radiotherap\w*|dialysis|organ transplant|critical illness|serious illness|incurable disease|treatment|medical care)\b/i.test(rawMessage);

const hasMedicalTreatmentEvidence = (scheme) => {
  if (scheme.category === "Education & Learning" || scheme.isScholarship) {
    return false;
  }

  const text = [scheme.name, scheme.description, scheme.benefits, scheme.eligibility, ...(scheme.tags || [])]
    .filter(Boolean)
    .join(" ");

  if (
    /\b(?:studying medical|medical (?:college|education|courses?|students?))\b/i.test(text) &&
    !/\b(?:cancer|chemotherap\w*|radiotherap\w*|dialysis|organ transplant|incurable disease|patient|treatment)\b/i.test(text)
  ) {
    return false;
  }

  const diseaseEvidence =
    /\b(?:cancer|tumou?rs?|chemotherap\w*|radiotherap\w*|dialysis|organ transplant|critical illness|serious illness|incurable diseases?|medical treatment|treatment of (?:a )?diseases?)\b/i.test(text);
  const medicalAidEvidence =
    /\b(?:medical|health(?:care)?|hospital)\s+(?:assistance|support|aid|treatment|care|expenses?|costs?|loan|insurance|fund)\b|\b(?:financial assistance|reimbursement|health insurance)\b.{0,80}\b(?:medical|health|hospital|treatment|disease|illness|cancer)\b/i.test(text);
  return diseaseEvidence || medicalAidEvidence;
};

const isCancerTreatmentRequest = (rawMessage) =>
  /\b(?:cancer|tumou?rs?|oncolog\w*|chemotherap\w*|radiotherap\w*)\b/i.test(rawMessage);

const filterForCancerTreatment = (schemes) => {
  const directTreatment =
    /\b(?:cancer|tumou?rs?|oncolog\w*|chemotherap\w*|radiotherap\w*)\b/i;
  const financialAid =
    /\b(?:financial assistance|medical assistance|treatment assistance|patient fund|treatment cost|medical expenses?|grant|relief fund|cashless treatment|health cover|health insurance)\b/i;
  const researchOrRecognition =
    /\b(?:research|fellowship|training|award|best state|population decline|entrepreneurship)\b/i;

  return schemes.filter((scheme) => {
    const fullText = getSchemeSearchText(scheme);
    const namedText = [scheme.name, ...(scheme.tags || [])].filter(Boolean).join(" ");
    const explicitCancerScheme = directTreatment.test(namedText) && financialAid.test(fullText);
    const generalMedicalGrant =
      /\bhealth minister(?:'s)? discretionary grant\b/i.test(scheme.name || "") &&
      /\b(?:medical|treatment|hospital|illness)\b/i.test(fullText) &&
      financialAid.test(fullText);

    // A disease mention in a research, award, or population programme is not
    // evidence that the scheme pays for a patient's treatment.
    if (!explicitCancerScheme && !generalMedicalGrant) return false;
    if (researchOrRecognition.test(namedText) && !financialAid.test(namedText)) return false;
    return true;
  });
};

const filterForStudyAbroad = (schemes, profile, rawMessage) => {
  const asksForStudyAbroad =
    profile.primaryIntent === "scholarship" &&
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|study|education))\b/i.test(rawMessage);

  if (!asksForStudyAbroad) return schemes;

  const overseasEvidence =
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|institution|study|education))\b/i;
  const undergraduateOnly =
    /\b(?:undergraduate|under\s*graduate|ug\s+students?)\b.{0,50}\b(?:only|scholarship|students?)\b|\b(?:only|exclusively)\s+(?:for\s+)?(?:undergraduate|under\s*graduate|ug)\b/i;
  const doctoralOnly =
    /\b(?:doctoral|doctorate|ph\.?d\.?|doctoral\s+fellowship)\b/i;
  const disabilityTarget =
    /\b(?:students?|persons?|people)\s+with\s+disabilit(?:y|ies)\b|\bspecially[- ]abled\b|\bdivyang\b/i;

  // Only drop a stage-specific programme when the request is clearly for a
  // different stage. A "graduation" request must keep undergraduate schemes.
  const asksPostgraduate =
    /\b(?:post\s*graduate|postgraduate|post graduation|master'?s?|m\.?tech|mba|m\.?sc|m\.?a\.?|m\.?com|ph\.?d|doctoral|doctorate)\b/i.test(rawMessage);
  const asksDoctoral =
    /\b(?:ph\.?d|doctoral|doctorate)\b/i.test(rawMessage);

  // An explicit overseas-study request should never be padded with domestic
  // schemes. Stage mismatches are removed only when the user named that stage.
  return schemes.filter((scheme) => {
    // Judge overseas relevance from the scheme's own name/tags/eligibility.
    // Benefits/description often mention foreign seminars or delegates and
    // create false positives.
    const searchable = `${scheme.name || ""} ${(scheme.tags || []).join(" ")} ${scheme.eligibility || ""}`;
    if (!overseasEvidence.test(searchable)) return false;
    if (/\b(?:seminars?|symposi\w*|conferences?|workshops?)\b/i.test(scheme.name || "")) return false;
    if (asksPostgraduate && undergraduateOnly.test(`${scheme.name || ""} ${(scheme.tags || []).join(" ")} ${scheme.eligibility || ""}`)) return false;
    if (!asksDoctoral && doctoralOnly.test(`${scheme.name || ""} ${(scheme.tags || []).join(" ")}`)) return false;
    if (disabilityTarget.test(`${scheme.name || ""} ${(scheme.tags || []).join(" ")}`) && !/\bdisabilit|specially[- ]abled|divyang\b/i.test(rawMessage)) return false;
    return true;
  });
};

const filterForWidowSupport = (schemes, profile, rawMessage) => {
  if (profile.primaryIntent !== "widow-support") return schemes;

  const askedAboutMarriage = /\b(?:marriage|remarri(?:age|ed)|shaadi|vivah)\b/i.test(rawMessage);
  const askedAboutPregnancy = /\b(?:pregnan\w*|maternity|expecting|garbhwati)\b/i.test(rawMessage);
  const mentionedChildren = /\b(?:child(?:ren)?|kids?|daughter|son|girl child|bachch\w*|bcho|bache)\b/i.test(rawMessage);
  const mentionedWorkerStatus = /\b(?:construction worker|labou?rer|mazdoor|shramik|safai karamchari|sanitation worker)\b/i.test(rawMessage);
  const age = Number(profile.age);

  const widowEvidence =
    /\b(?:widow|widows|destitute women|women in distress|single women|widow pension)\b/i;
  const familyDeathEvidence =
    /\b(?:national family benefit|death of (?:the )?(?:primary )?breadwinner|death of (?:the )?head of (?:the )?family)\b/i;

  return schemes.filter((scheme) => {
    const namedText = [scheme.name, ...(scheme.tags || [])].filter(Boolean).join(" ");
    const fullText = getSchemeSearchText(scheme);
    if (!widowEvidence.test(namedText) && !familyDeathEvidence.test(fullText)) return false;

    if (!askedAboutMarriage && /\b(?:marriage|remarriage|girl marriage|kanyadan)\b/i.test(namedText)) return false;
    if (!askedAboutPregnancy && /\b(?:maternity|pregnan\w*|matritva)\b/i.test(namedText)) return false;
    if (!mentionedChildren && /\b(?:child|children|daughter|girl child|bal seva|kanya sumangala)\b/i.test(namedText)) return false;
    if (!mentionedWorkerStatus && /\b(?:shramik|construction worker|labou?rer|safai karamchari|sanitation worker)\b/i.test(namedText)) return false;
    if (age < 60 && /\b(?:old age|senior citizens?|vayoshreshtha)\b/i.test(namedText)) return false;
    if (/\b(?:award|puraskar|prize|best institution|best district)\b/i.test(namedText)) return false;

    return true;
  });
};

const detectLoanPurposes = (rawMessage, profile = {}) => {
  const text = rawMessage.toLowerCase();
  const asksForLoan =
    /\b(?:loan|credit|udhaar)\b/.test(text) ||
    (Array.isArray(profile.supportTypes) && profile.supportTypes.includes("education_loan"));
  if (!asksForLoan) return [];

  const mentionsEducation = /\b(?:education|school|college|stud(?:y|ies)|padhai|tuition|fees?)\b/.test(text);
  const mentionsHome = /\b(?:ghar|house|home|makaan|housing)\b/.test(text);
  const mentionsConstruction = /\b(?:construction|build|building|ban(?:a|an|wa)|repair)\w*\b/.test(text);

  const purposes = [];
  if (mentionsEducation) purposes.push("education");
  if (mentionsHome && mentionsConstruction) purposes.push("housing");
  return purposes;
};

const matchesLoanPurpose = (scheme, purpose) => {
  const text = getSchemeSearchText(scheme);
  const loanEvidence = /\b(?:loan|credit|finance|financing|interest subsidy)\b/i.test(text);

  if (purpose === "education") {
    return loanEvidence && /\b(?:education|educational|student|study|tuition|school|college)\b/i.test(text);
  }

  if (purpose === "housing") {
    const homeEvidence = /\b(?:home|house|housing|dwelling|residential|ghar|makaan)\b/i.test(text);
    const sanitationOnly = /\b(?:toilet|community toilet|sanitation|shauchalaya)\b/i.test(`${scheme.name || ""} ${(scheme.tags || []).join(" ")}`);
    return loanEvidence && homeEvidence && !sanitationOnly;
  }

  return true;
};

const hasIntentEvidence = (scheme, intent) => {
  const pattern = INTENT_EVIDENCE[intent];
  if (!pattern) return true;

  const namedFields = [scheme.name, ...(scheme.tags || [])]
    .filter(Boolean)
    .join(" ");
  if (pattern.test(namedFields)) return true;

  // Keep named entrepreneur-support funding schemes while excluding generic
  // self-employment and artisan programmes that only mention entrepreneurship
  // somewhere in their long description.
  const supportText = [scheme.description, scheme.benefits]
    .filter(Boolean)
    .join(" ");
  return (
    /\bentrepreneur(?:ship)?\b/i.test(scheme.name || "") &&
    /\b(?:financial assistance|financial support|subsidy|grant|soft loan|capital investment|funding|loan)\b/i.test(supportText)
  );
};

/**
 * Ranks all in-memory candidates by the SAME dual cosine similarity the scorer
 * uses (0.5*description + 0.5*eligibility), returning the top-K as a ranked
 * list for RRF fusion. Pure/in-memory — no I/O.
 */
const vectorSearchRank = (candidates, queryEmbedding, topK) => {
  const scored = [];
  for (const s of candidates) {
    const hasDesc = Array.isArray(s.descriptionEmbedding) && s.descriptionEmbedding.length > 0;
    const hasElig = Array.isArray(s.eligibilityEmbedding) && s.eligibilityEmbedding.length > 0;
    if (!hasDesc && !hasElig) continue;

    const descSim = hasDesc ? cosineSimilarity(queryEmbedding, s.descriptionEmbedding) : 0;
    const eligSim = hasElig ? cosineSimilarity(queryEmbedding, s.eligibilityEmbedding) : 0;

    let sim;
    if (hasDesc && hasElig) sim = 0.5 * descSim + 0.5 * eligSim;
    else if (hasDesc) sim = descSim;
    else sim = eligSim;

    scored.push({ id: s.id, score: sim });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
};

/**
 * Hybrid retrieval: parallel vector + keyword search fused with RRF, then
 * deduplicated into a candidate pool of full scheme objects.
 * Degrades gracefully — if keyword search fails it returns [], and fusion
 * becomes vector-only, so retrieval never hard-fails the request.
 */
const hybridRetrieve = async (allCandidates, queryEmbedding, keywordText, userState) => {
  const inScope = (scheme) => stateAllowed(scheme?.state, userState);
  const scopedCandidates = allCandidates.filter(inScope);
  const byId = new Map(allCandidates.map((s) => [s.id, s]));

  const keywordPromise = keywordSearch(keywordText, KEYWORD_TOP_K, userState);
  const vectorRanked = vectorSearchRank(scopedCandidates, queryEmbedding, VECTOR_TOP_K);
  const keywordRanked = (await keywordPromise).filter((row) => {
    const scheme = byId.get(row.id);
    return !scheme || inScope(scheme);
  });

  const fused = reciprocalRankFusion([vectorRanked, keywordRanked]);
  const poolIds = fused.slice(0, CANDIDATE_POOL).map((f) => f.id);

  // Keyword search hits the live DB, so it can surface schemes added since
  // this process loaded its in-memory candidate catalogue. Backfill those ids.
  const missingIds = poolIds.filter((id) => !byId.has(id));
  if (missingIds.length) {
    try {
      const rows = await prisma.scheme.findMany({
        where: { id: { in: missingIds } },
        select: CANDIDATE_SELECT,
      });
      rows.forEach((r) => {
        if (inScope(r)) byId.set(r.id, r);
      });
    } catch (err) {
      console.warn("[hybrid] backfill of keyword-only candidates failed:", err.message);
    }
  }

  const schemes = [];
  const rrfById = new Map();
  for (const f of fused) {
    if (schemes.length >= CANDIDATE_POOL) break;
    const scheme = byId.get(f.id);
    if (!scheme || !inScope(scheme)) continue;
    schemes.push(scheme);
    rrfById.set(f.id, f.rrfScore);
  }

  return {
    schemes,
    rrfById,
    counts: {
      vector: vectorRanked.length,
      keyword: keywordRanked.length,
      fused: fused.length,
      pool: schemes.length,
    },
  };
};

/**
 * Main recommendation pipeline:
 * Profile extraction -> hybrid retrieval (vector + FTS fused with RRF)
 * -> cross-encoder rerank of the top 50 -> intent filters -> Groq eligibility
 * rules (reused from PostgreSQL when available) -> per-user verification
 * -> eligibility-first ranking.
 */
export const recommendSchemes = async (message) => {
  const trimmed = (message || "").trim();
  if (!trimmed) return { error: "message is required" };

  const metrics = createMetrics();

  // 1. Extract structured profile from user conversation
  const profile = await metrics.time("profileExtraction", () => extractUserProfile(trimmed, {
    onLLMCall: () => metrics.addLlm(1),
    onUsage: (usage) => metrics.addTokens(usage.total_tokens || 0),
  }));

  // 2. Build semantic query text and generate query embedding
  const queryText = buildQueryText(profile, trimmed);
  const queryEmbedding = await metrics.time("queryEmbedding", () => getQueryEmbedding(queryText));

  // 3. Load all active schemes (cached), then narrow to a hybrid candidate pool
  //    (vector + keyword search fused via RRF).
  const allCandidates = await metrics.time("loadCandidates", () => getCandidates());

  if (!allCandidates.length) {
    return {
      profile: { ...profile },
      schemes: [],
      meta: { total: 0, candidatesEvaluated: 0, engine: "hybrid" },
    };
  }

  // Keyword search targets the official-vocabulary paraphrase plus the raw
  // message; comma-separated phrases become OR clauses for recall.
  const mentionsEducation =
    /\b(?:education|school|college|university|stud(?:y|ies)|tuition|fees?|graduation|graduate|degree|diploma|scholarship)\b/i.test(trimmed) ||
    (profile.educationLevel && profile.educationLevel !== "unknown");
  const isSchoolLevel =
    profile.educationLevel === "school" ||
    /\b(?:class\s*(?:[6-9]|1[0-2])|[6-9]th|1[0-2]th|10th|12th|matric|secondary|higher secondary)\b/i.test(trimmed);
  const isHigherEducation =
    profile.educationLevel === "higher_education" ||
    /\b(?:graduation|graduate|college|university|degree|bachelor|master|b\.?tech|m\.?tech|mba|ph\.?d|diploma)\b/i.test(trimmed);
  const asksAbroad =
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|study|education))\b/i.test(trimmed);
  const asksLoan =
    /\b(?:loan|credit|finance|udhaar)\b/i.test(trimmed) ||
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
  const ewsSearchTerms = /\b(?:ews|economically weaker section)\b/i.test(trimmed)
    ? "Economically Weaker Section EWS education support"
    : "";
  const singleGirlChildTerms = /\b(?:only|single)\s+girl\s+child\b/i.test(trimmed)
    ? "single girl child scholarship, only girl child education assistance"
    : "";
  const keywordText = [
    profile.searchQuery,
    trimmed,
    abroadSearchTerms,
    ...educationSearchTerms,
    loanSearchTerms,
    ewsSearchTerms,
    singleGirlChildTerms,
  ]
    .filter(Boolean)
    .join(", ");
  const userState = normalizeState(profile.state);
  const retrieval = await metrics.time("hybridRetrieval", () =>
    hybridRetrieve(allCandidates, queryEmbedding, keywordText, userState)
  );
  metrics.count("vectorCandidates", retrieval.counts.vector);
  metrics.count("keywordCandidates", retrieval.counts.keyword);
  metrics.count("fusedCandidates", retrieval.counts.fused);
  metrics.count("candidatePool", retrieval.counts.pool);

  // 4. Rerank only the top RERANK_INPUT (50) fused candidates. The RRF tail is
  //    intentionally dropped: it did not survive reranking, and appending it
  //    would reintroduce weakly-relevant schemes.
  // Remove high-confidence mismatches from the full fused pool before the
  // fixed-size reranker window. Otherwise irrelevant candidates occupy those
  // 50 slots and valid scholarships never reach reranking.
  // Target-group mismatches only reduce fit, so they stay in the pool and are
  // demoted during final ranking instead of consuming nothing at all.
  const rerankInput = retrieval.schemes
    .filter((scheme) => {
      const preliminary = verifySchemeEligibility(scheme, profile, null, trimmed);
      return preliminary.status !== "no_match";
    })
    .slice(0, RERANK_INPUT)
    .map((scheme, index) => ({
    ...scheme,
    _rrfScore: retrieval.rrfById.get(scheme.id) || 0,
    _retrievalRank: index,
    }));
  const candidateSchemes = (
    await metrics.time("rerank", () => rerank(queryText, rerankInput))
  ).map(({ reranked: _rerankedFlag, _rerankIndex, ...scheme }) => scheme);
  metrics.count("rerankCandidates", rerankInput.length);

  if (!candidateSchemes.length) {
    const summary = metrics.summary();
    logMetrics("empty-pool", summary);
    return {
      profile: { ...profile },
      schemes: [],
      meta: {
        total: 0,
        candidatesEvaluated: allCandidates.length,
        engine: "hybrid",
        monitoring: summary,
      },
    };
  }

  // Keep explicit startup-funding requests focused on schemes whose source data
  // actually mentions startup finance, incubation, or entrepreneurship. If the
  // catalogue has no such evidence, retain semantic fallback instead of returning
  // an empty list.
  const abroadMatches = filterForStudyAbroad(candidateSchemes, profile, trimmed);
  const widowMatches = filterForWidowSupport(candidateSchemes, profile, trimmed);
  const asksForMedicalTreatment = detectMedicalTreatmentRequest(trimmed);
  const cancerSpecificRequest = isCancerTreatmentRequest(trimmed);
  const medicallyRelevantMatches = asksForMedicalTreatment
    ? candidateSchemes.filter(hasMedicalTreatmentEvidence)
    : candidateSchemes;
  const cancerMatches = cancerSpecificRequest
    ? filterForCancerTreatment(medicallyRelevantMatches)
    : medicallyRelevantMatches;
  // A cancer request should still surface closely related medical-aid schemes
  // when the catalogue names the disease in only one or two entries.
  const medicalMatches =
    cancerSpecificRequest && cancerMatches.length < 3
      ? deduplicateSchemes([...cancerMatches, ...medicallyRelevantMatches])
      : cancerMatches;
  const asksForStudyAbroad =
    profile.primaryIntent === "scholarship" &&
    /\b(?:abroad|overseas|outside\s+india|foreign\s+(?:university|study|education))\b/i.test(trimmed);
  const asksForWidowSupport = profile.primaryIntent === "widow-support";
  const loanPurposes = detectLoanPurposes(trimmed, profile);
  const asksForScholarship = profile.primaryIntent === "scholarship" || /\bscholarships?\b/i.test(trimmed);
  const loanMatches = loanPurposes.length
    ? candidateSchemes.filter((scheme) => loanPurposes.some((purpose) => matchesLoanPurpose(scheme, purpose)))
    : [];

  // A study-abroad request should not be padded with domestic schemes, but an
  // overseas education loan is still a valid answer when no overseas
  // scholarship survived retrieval.
  if (
    (asksForStudyAbroad && abroadMatches.length === 0 && loanMatches.length === 0) ||
    (asksForWidowSupport && widowMatches.length === 0) ||
    (asksForMedicalTreatment && medicalMatches.length === 0)
  ) {
    return {
      profile: { ...profile },
      schemes: [],
      meta: { total: 0, candidatesEvaluated: candidateSchemes.length },
    };
  }

  const intentCandidates = asksForWidowSupport
    ? widowMatches
    : asksForStudyAbroad
    ? abroadMatches
    : medicalMatches;
  const purposeCandidates = loanPurposes.includes("education") && asksForScholarship
    ? [...intentCandidates, ...loanMatches]
    : loanPurposes.length
    ? loanMatches
    : intentCandidates;

  if (loanPurposes.length && purposeCandidates.length === 0) {
    return {
      profile: { ...profile },
      schemes: [],
      meta: { total: 0, candidatesEvaluated: candidateSchemes.length },
    };
  }

  const intentMatches = purposeCandidates.filter((scheme) =>
    hasIntentEvidence(scheme, profile.primaryIntent)
  );
  const schemesForRanking = intentMatches.length ? intentMatches : purposeCandidates;

  // 5. Deduplicate before eligibility verification so Groq is never asked to
  //    extract the same source text twice within one request.
  const shortlist = deduplicateSchemes(schemesForRanking);

  // 6. Load or extract per-scheme eligibility rules. Stored rules are reused;
  //    a bounded synchronous extraction warms the newest shortlist entries;
  //    everything else joins the paced background queue.
  let eligibility = { rules: new Map(), stats: {} };
  try {
    eligibility = await metrics.time("eligibility", () =>
      ensureEligibilityRules(
        shortlist.map((scheme) => ({ id: scheme.id, eligibility: scheme.eligibility }))
      )
    );
    metrics.addEligibilityStats(eligibility.stats || {});
  } catch (err) {
    console.warn("[eligibility] rule lookup failed; continuing as unknown:", err.message);
  }

  // 7. Per-user verification: confirmed mismatch is excluded, confirmed match
  //    is prioritised, and unknown is kept last but never treated as eligible.
  const verified = shortlist.map((scheme) => {
    const result = verifySchemeEligibility(
      scheme,
      profile,
      eligibility.rules?.get(scheme.id) || null,
      trimmed
    );
    return {
      ...scheme,
      _eligibilityStatus: result.status,
      _eligibilityChecks: result.checks,
      _recommendationExcluded: result.excludedFromRecommendations,
    };
  });
  metrics.count("verifiedCandidates", verified.length);

  // 8. Final order: eligibility status first, cross-encoder score second.
  //    No composite score and no semantic re-scoring pass.
  const maxRrf = candidateSchemes.reduce(
    (max, scheme) => Math.max(max, scheme._rrfScore || 0),
    0
  );
  const topResults = rankEligibilityResults(verified, { limit: MAX_RESULTS });

  // 9. Attach full display fields for the top results only, then format.
  let displayRows;
  try {
    displayRows = await prisma.scheme.findMany({
      where: { id: { in: topResults.map((s) => s.id) } },
      select: DISPLAY_SELECT,
    });
  } catch (err) {
    // Candidate rows already contain enough fields to return useful results.
    // Keep recommendations available if Supabase drops after the cache warmed.
    console.warn("[recommendations] display lookup failed; using cached candidate data:", err.message);
    displayRows = [];
  }
  const displayById = new Map(displayRows.map((row) => [row.id, row]));

  const results = topResults.map((scheme) => {
    const relevanceScore = publicRelevanceScore(scheme, maxRrf);
    const {
      descriptionEmbedding,
      eligibilityEmbedding,
      crossEncoderScore,
      _rrfScore,
      _retrievalRank,
      _eligibilityStatus,
      _eligibilityChecks,
      ...rest
    } = scheme;

    return {
      ...rest,
      ...displayById.get(rest.id),
      relevanceScore,
      eligibilityStatus: _eligibilityStatus,
      eligibilityChecks: _eligibilityChecks,
    };
  });

  const summary = metrics.summary();
  logMetrics(profile.primaryIntent || "query", summary);

  return {
    profile: { ...profile },
    schemes: results,
    meta: {
      total: results.length,
      candidatesEvaluated: candidateSchemes.length,
      engine: "hybrid",
      rerankerActive: isRerankerActive(),
      eligibility: eligibility.stats || {},
      monitoring: summary,
    },
  };
};
