// Retrieval quality benchmark for Scheme Companion.
//
// Scores four configurations on the same hand-labelled queries and the same
// live catalogue:
//   1. embeddings-only      dual-embedding cosine ranking
//   2. keyword-only         PostgreSQL weighted full-text ranking
//   3. hybrid-rrf           the two lists fused with Reciprocal Rank Fusion
//   4. hybrid+rerank        RRF top 50 reordered by the cross-encoder
//
// The benchmark stops at retrieval. Intent/eligibility filtering and Groq are
// deliberately excluded so the numbers isolate retrieval quality and the run
// needs no LLM calls. Query profiles are pinned in retrievalQueries.js, which
// mirrors what the profile extractor would produce (including searchQuery).
//
// Usage:
//   npm run eval:retrieval
//   node eval/retrievalEval.js --out eval/results/run.json --queries q01,q05
//   node eval/retrievalEval.js --allow-missing-labels --allow-unreranked

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(scriptDir, "../.env") });

const { default: prisma } = await import("../src/config/prisma.js");
const { getExtractor } = await import("../src/services/ai/embeddingModel.js");
const { buildQueryText, buildRetrievalKeywordText } = await import(
  "../src/services/ai/recommendation/searchTextBuilder.js"
);
const { keywordSearch } = await import("../src/services/ai/recommendation/keywordSearch.js");
const { reciprocalRankFusion } = await import("../src/services/ai/recommendation/rrf.js");
const { stateAllowed, vectorSearchRank } = await import(
  "../src/services/ai/recommendation/retrieval.js"
);
const { rerank, isRerankerActive } = await import(
  "../src/services/ai/recommendation/reranker.js"
);
const {
  VECTOR_TOP_K,
  KEYWORD_TOP_K,
  CANDIDATE_POOL,
  RERANK_INPUT,
} = await import("../src/services/ai/recommendation/hybridConfig.js");
const { RETRIEVAL_QUERIES } = await import("./retrievalQueries.js");
const { evaluateRanking, aggregateMetrics, formatPercent, formatScore } = await import(
  "./retrievalMetrics.js"
);

const { normalizeState } = await import("../src/utils/helpers.js");

const EMBEDDING_MODEL = "Xenova/all-MiniLM-L6-v2";
const RERANKER_MODEL = process.env.RERANKER_MODEL || "Xenova/ms-marco-MiniLM-L-6-v2";
const CANDIDATE_PAGE = 250;

const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const allowMissingLabels = args.includes("--allow-missing-labels");
const allowUnreranked = args.includes("--allow-unreranked");
const outPath = path.resolve(
  argValue("--out", path.join(scriptDir, "results", "retrieval-latest.json"))
);
const selectedIds = (argValue("--queries", "") || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const queryLimit = Number(argValue("--limit", "0")) || 0;

const EVAL_SELECT = {
  id: true,
  name: true,
  description: true,
  benefits: true,
  eligibility: true,
  category: true,
  state: true,
  tags: true,
  externalId: true,
  isScholarship: true,
  descriptionEmbedding: true,
  eligibilityEmbedding: true,
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const withTimeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
};

const loadCandidates = async () => {
  const rows = [];
  for (let skip = 0; ; skip += CANDIDATE_PAGE) {
    let page = null;
    let attempts = 0;
    while (attempts < 5) {
      try {
        attempts++;
        page = await withTimeout(
          prisma.scheme.findMany({
            where: { isActive: true },
            select: EVAL_SELECT,
            orderBy: { id: "asc" },
            skip,
            take: CANDIDATE_PAGE,
          }),
          60000,
          `catalogue page ${skip / CANDIDATE_PAGE + 1}`
        );
        break;
      } catch (err) {
        if (attempts >= 5) throw err;
        const delayMs = Math.min(1000 * 2 ** (attempts - 1), 10000);
        console.warn(
          `[eval] catalogue page ${skip / CANDIDATE_PAGE + 1} failed (${attempts}/5), retrying in ${delayMs}ms: ${err.message}`
        );
        await sleep(delayMs);
      }
    }
    rows.push(...page);
    console.log(`[eval] loaded ${rows.length} active schemes`);
    if (page.length < CANDIDATE_PAGE) break;
  }
  return rows;
};

const nowMs = () => Number(process.hrtime.bigint() / 1000000n);

const topResults = (ids, byId, count = 5) =>
  ids.slice(0, count).map((id) => ({ id, name: byId.get(id)?.name || null }));

const queries = RETRIEVAL_QUERIES.filter(
  (query) => !selectedIds.length || selectedIds.includes(query.id)
).slice(0, queryLimit || undefined);

if (!queries.length) {
  console.error("No queries selected.");
  process.exit(1);
}

const candidates = await loadCandidates();
const byId = new Map(candidates.map((row) => [row.id, row]));
const byExternalId = new Map(candidates.map((row) => [row.externalId, row]));

console.log(
  `Retrieval benchmark: ${queries.length} queries, ${candidates.length} active schemes, ${candidates.filter((row) => row.descriptionEmbedding?.length).length} with embeddings`
);
console.log(
  `Models: ${EMBEDDING_MODEL} + ${RERANKER_MODEL}${process.env.RERANKER_ENABLED === "false" ? " (reranker disabled by env)" : ""}`
);

// Resolve hand labels to catalogue rows. externalId is authoritative; a name
// mismatch usually means the catalogue title changed and is reported, not fatal.
const normalizeName = (value) =>
  String(value || "")
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

const labelProblems = [];
for (const query of queries) {
  query.goldIds = [];
  for (const label of query.relevant) {
    const row = byExternalId.get(label.externalId);
    if (!row) {
      labelProblems.push(`${query.id}: missing externalId "${label.externalId}" (${label.name})`);
      continue;
    }
    if (label.name && normalizeName(row.name) !== normalizeName(label.name)) {
      labelProblems.push(
        `${query.id}: name drift for "${label.externalId}" (label: ${label.name}; catalogue: ${row.name})`
      );
    }
    query.goldIds.push(row.id);
  }
}

if (labelProblems.length) {
  console.warn("\nLabel warnings:");
  for (const problem of labelProblems) console.warn(`  - ${problem}`);
  const missing = labelProblems.filter((problem) => problem.includes("missing externalId"));
  if (missing.length && !allowMissingLabels) {
    console.error(
      `\n${missing.length} label(s) could not be resolved. Fix retrievalQueries.js or pass --allow-missing-labels.`
    );
    await prisma.$disconnect();
    process.exit(1);
  }
}

const extractor = await getExtractor();
const perQuery = [];
const configs = ["vector", "keyword", "hybrid", "rerank"];

for (const query of queries) {
  const startedAt = nowMs();
  const profile = {
    searchQuery: "",
    primaryIntent: "unknown",
    educationLevel: "unknown",
    supportTypes: [],
    state: "unknown",
    ...query.profile,
  };
  const userState = normalizeState(profile.state);
  const queryText = buildQueryText(profile, query.query);
  const keywordText = buildRetrievalKeywordText(profile, query.query);

  const embedStarted = nowMs();
  const output = await extractor(queryText, { pooling: "mean", normalize: true });
  const queryEmbedding = Array.from(output.data);
  const embedMs = nowMs() - embedStarted;

  const scoped = candidates.filter((row) => stateAllowed(row.state, userState));

  const vectorStarted = nowMs();
  const vectorRanked = vectorSearchRank(scoped, queryEmbedding, VECTOR_TOP_K).map((row) => row.id);
  const vectorMs = nowMs() - vectorStarted;

  const keywordStarted = nowMs();
  const keywordRows = await keywordSearch(keywordText, KEYWORD_TOP_K, userState);
  const keywordRanked = keywordRows
    .filter((row) => {
      const scheme = byId.get(row.id);
      return !scheme || stateAllowed(scheme.state, userState);
    })
    .map((row) => row.id);
  const keywordMs = nowMs() - keywordStarted;

  const fused = reciprocalRankFusion([
    vectorRanked.map((id) => ({ id })),
    keywordRanked.map((id) => ({ id })),
  ]);
  const hybridRanked = fused
    .slice(0, CANDIDATE_POOL)
    .map((entry) => entry.id)
    .filter((id) => byId.has(id));

  const rerankStarted = nowMs();
  const rerankInput = hybridRanked.slice(0, RERANK_INPUT).map((id, index) => ({
    ...byId.get(id),
    _retrievalRank: index,
  }));
  const reranked = await rerank(queryText, rerankInput);
  const rerankRanked = reranked.map((row) => row.id);
  const rerankMs = nowMs() - rerankStarted;

  if (!isRerankerActive() && !allowUnreranked) {
    console.error(
      "\nThe cross-encoder is not active, so hybrid+rerank would equal hybrid. " +
        "Check the model path or pass --allow-unreranked to record that fallback."
    );
    await prisma.$disconnect();
    process.exit(1);
  }

  const rankedByConfig = {
    vector: vectorRanked,
    keyword: keywordRanked,
    hybrid: hybridRanked,
    rerank: rerankRanked,
  };
  const elapsedMs = {
    vector: embedMs + vectorMs,
    keyword: embedMs + keywordMs,
    hybrid: embedMs + vectorMs + keywordMs,
    rerank: embedMs + vectorMs + keywordMs + rerankMs,
  };
  const metrics = {};
  for (const config of configs) {
    metrics[config] = {
      at5: evaluateRanking(rankedByConfig[config], query.goldIds, { k: 5 }),
      at10: evaluateRanking(rankedByConfig[config], query.goldIds, { k: 10 }),
      ms: elapsedMs[config],
    };
  }

  perQuery.push({
    id: query.id,
    query: query.query,
    state: profile.state,
    goldCount: query.goldIds.length,
    goldIds: query.goldIds,
    goldNames: query.relevant.map((label) => label.name),
    metrics,
    top5: Object.fromEntries(
      configs.map((config) => [config, topResults(rankedByConfig[config], byId, 5)])
    ),
  });

  const line = configs
    .map((config) => `${config}=${formatScore(metrics[config].at5.recall)}`)
    .join(" ");
  console.log(
    `✓ ${query.id} (${query.goldIds.length} gold) ${line}  ${nowMs() - startedAt}ms`
  );
}

const summary = {};
for (const config of configs) {
  const rows = perQuery.map((row) => ({
    id: row.id,
    metrics: row.metrics[config].at5,
  }));
  const rows10 = perQuery.map((row) => ({
    id: row.id,
    metrics: row.metrics[config].at10,
  }));
  summary[config] = {
    at5: aggregateMetrics(rows, { k: 5 }),
    at10: aggregateMetrics(rows10, { k: 10 }),
    meanMs: perQuery.reduce((sum, row) => sum + row.metrics[config].ms, 0) / perQuery.length,
  };
}

const labels = {
  vector: "embeddings-only",
  keyword: "keyword-only",
  hybrid: "hybrid-rrf",
  rerank: "hybrid+rerank",
};

console.log("\nTop-5 quality (macro average over queries)\n");
console.log(
  `${"Configuration".padEnd(20)} ${"Hit@5".padStart(8)} ${"Recall@5".padStart(10)} ${"MRR@10".padStart(8)} ${"nDCG@5".padStart(8)} ${"Mean ms".padStart(9)}`
);
console.log("-".repeat(70));
for (const config of configs) {
  const at5 = summary[config].at5;
  console.log(
    `${labels[config].padEnd(20)} ${formatPercent(at5.hitRate).padStart(8)} ${formatPercent(at5.recall).padStart(10)} ${formatScore(at5.mrr).padStart(8)} ${formatScore(at5.ndcg).padStart(8)} ${summary[config].meanMs.toFixed(0).padStart(9)}`
  );
}

const baseline = summary.vector.at5;
const best = summary.rerank.at5;
const delta = (value, base) =>
  `${value >= base ? "+" : ""}${((value - base) * 100).toFixed(1)} pts`;

console.log("\nTop-10 quality\n");
for (const config of configs) {
  const at10 = summary[config].at10;
  console.log(
    `${labels[config].padEnd(20)} Recall@10 ${formatPercent(at10.recall).padStart(7)}  MRR@10 ${formatScore(at10.mrr)}  nDCG@10 ${formatScore(at10.ndcg)}`
  );
}

console.log(
  `\nhybrid+rerank vs embeddings-only: Recall@5 ${formatPercent(baseline.recall)} -> ${formatPercent(best.recall)} (${delta(best.recall, baseline.recall)}), Hit@5 ${formatPercent(baseline.hitRate)} -> ${formatPercent(best.hitRate)} (${delta(best.hitRate, baseline.hitRate)})`
);

const report = {
  label: "retrieval",
  generatedAt: new Date().toISOString(),
  catalogue: {
    activeSchemes: candidates.length,
    withEmbeddings: candidates.filter((row) => row.descriptionEmbedding?.length).length,
  },
  setup: {
    queries: queries.length,
    embeddingModel: EMBEDDING_MODEL,
    rerankerModel: RERANKER_MODEL,
    rerankerActive: isRerankerActive(),
    vectorTopK: VECTOR_TOP_K,
    keywordTopK: KEYWORD_TOP_K,
    candidatePool: CANDIDATE_POOL,
    rerankInput: RERANK_INPUT,
  },
  metrics: summary,
  perQuery,
};

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(`\nWrote ${outPath}`);

await prisma.$disconnect();
process.exit(0);
