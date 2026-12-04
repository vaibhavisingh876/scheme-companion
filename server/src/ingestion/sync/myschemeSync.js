import prisma from "../../config/prisma.js";
import { fetchAllMySchemes } from "../connectors/mySchemeBulkfetcher.js";
import { normalizeMyScheme } from "../normalizers/mySchemeNormalizer.js";
import { fetchSchemeDetail, fetchSchemeDocuments } from "../connectors/mySchemeDetailFetcher.js";
import {
  buildDescriptionEmbeddingText,
  buildEligibilityEmbeddingText,
} from "../../services/ai/embeddingService.js";
import { delay } from "../../utils/helpers.js";
import { eligibilitySourceChanged, sourceHashOf } from "../../services/ai/recommendation/eligibilityHash.js";
import {
  extractHeuristicRules,
  HEURISTIC_MODEL_VERSION,
} from "../../services/ai/recommendation/heuristicRules.js";

// schemeCategory entries arrive as { label, value } objects; the DB column is String.
const toLabel = (v) => (v && typeof v === "object" ? v.label || v.name || "" : v);

// Deterministic regex rules are written during ingestion so recommendations can
// filter without spending Groq quota. Returns null when nothing explicit was
// found, leaving the row pending for the LLM warmer.
const buildHeuristicEligibility = (eligibilityText) => {
  const rules = extractHeuristicRules(eligibilityText);
  if (!rules) return null;
  const extractedAt = new Date();
  return {
    eligibilityRules: rules,
    eligibilitySourceHash: sourceHashOf(eligibilityText),
    eligibilityStatus: "success",
    eligibilityModelVersion: HEURISTIC_MODEL_VERSION,
    eligibilityAttempts: 0,
    eligibilityLastError: null,
    eligibilityExtractedAt: extractedAt,
    eligibilityLastAttemptAt: extractedAt,
  };
};

const resetEligibilityFields = () => ({
  eligibilityRules: null,
  eligibilitySourceHash: null,
  eligibilityStatus: "pending",
  eligibilityModelVersion: null,
  eligibilityAttempts: 0,
  eligibilityLastError: null,
  eligibilityExtractedAt: null,
  eligibilityLastAttemptAt: null,
});

// Mirrors test.js: search fields are derived from the detail payload itself.
const buildSearchFields = (detail, slug) => ({
  schemeName: detail?.basicDetails?.schemeName || "",
  slug: detail?.slug || slug,
  briefDescription: detail?.basicDetails?.briefDescription || "",
  tags: detail?.tags || [],
  beneficiaryState: detail?.basicDetails?.state?.label ? [detail.basicDetails.state.label] : [],
  schemeCategory: detail?.basicDetails?.schemeCategory || [],
  nodalMinistryName: detail?.basicDetails?.nodalMinistryName || "",
  schemeFor: detail?.basicDetails?.schemeFor || "",
});

const connectWithRetry = async (retries = 5, delayMs = 2000) => {
  for (let i = 0; i < retries; i++) {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      console.log("✅ Database connected successfully.");
      return;
    } catch (err) {
      console.warn(`⚠️ DB connection attempt ${i+1}/${retries} failed: ${err.message}`);
      if (i < retries - 1) {
        const wait = delayMs * Math.pow(2, i);
        console.log(`⏳ Waiting ${wait}ms before retry...`);
        await delay(wait);
      } else {
        throw err;
      }
    }
  }
};

// Supabase's pooled connections can drop mid-sync (idle recycle / network).
// Sync writes are idempotent, so retrying a failed chunk with a fresh
// connection is safe and prevents the whole run from being marked failed.
const isTransientDbError = (error) =>
  /connection|timeout|ECONNRESET|closed|Can't reach|Server has closed|P1001|P2024|ETIMEDOUT/i.test(
    String(error?.message || error)
  );

const withDbRetry = async (label, fn, retries = 3) => {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientDbError(error) || attempt === retries) throw error;
      console.warn(
        `⚠️ ${label} failed (attempt ${attempt}/${retries}): ${error.message}`
      );
      try {
        await prisma.$disconnect();
      } catch {
        /* ignore */
      }
      await connectWithRetry(3, 1000);
    }
  }
  throw lastError;
};

export const syncMyScheme = async () => {
  console.log("⏰ Sync Started...");
  const startedAt = new Date();
  let syncJob = null;

  try {
    await connectWithRetry();
  } catch (err) {
    console.error("❌ Failed to connect to database after multiple retries.", err.message);
    return { success: false, error: err.message };
  }

  try {
  syncJob = await prisma.syncJob.create({
    data: { source: "myscheme", status: "running", startedAt },
  });

  let searchHits = [];
  try {
    searchHits = await fetchAllMySchemes();
  } catch (e) {
    console.error("Fetch failed:", e.message);
    await prisma.syncJob.update({
      where: { id: syncJob.id },
      data: { status: "failed", finishedAt: new Date(), error: { message: e.message } },
    });
    await prisma.$disconnect();
    return { success: false, error: e.message };
  }

  if (searchHits.length < 1000) {
    console.error(`🚨 Low count: ${searchHits.length}`);
    await prisma.syncJob.update({
      where: { id: syncJob.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        recordsRead: searchHits.length,
        error: { message: `Safety check failed: only ${searchHits.length} source records fetched` },
      },
    });
    await prisma.$disconnect();
    return { success: false, error: "Source record count below safety threshold" };
  }

  const slugMap = new Map();
  for (const item of searchHits) {
    const slug = item?.slug;
    if (!slug || slugMap.has(slug)) continue;
    slugMap.set(slug, item);
  }

  const slugs = Array.from(slugMap.keys());
  console.log(`🔍 ${slugs.length} slugs to enrich`);
  if (slugs.length < 1000) {
    await prisma.syncJob.update({
      where: { id: syncJob.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        recordsRead: searchHits.length,
        error: { message: `Safety check failed: only ${slugs.length} unique scheme slugs fetched` },
      },
    });
    await prisma.$disconnect();
    return { success: false, error: "Unique source scheme count below safety threshold" };
  }

  // ✅ Fast – pehle wale jaisa concurrency
  const BATCH_SIZE = 8;
  const BATCH_DELAY = 2000;
  const enrichedSchemes = [];

  for (let i = 0; i < slugs.length; i += BATCH_SIZE) {
    const batch = slugs.slice(i, i + BATCH_SIZE);

    // ✅ Har batch ke liye progress log (taaki pata chale ruk kahan raha hai)
    console.log(`📦 Processing batch ${Math.floor(i/BATCH_SIZE)+1}/${Math.ceil(slugs.length/BATCH_SIZE)} (${i+1}-${Math.min(i+BATCH_SIZE, slugs.length)}/${slugs.length})`);

    const results = await Promise.allSettled(
      batch.map(async (slug) => {
        const detail = await fetchSchemeDetail(slug);
        if (!detail) return null;

        const documents = await fetchSchemeDocuments(slugMap.get(slug)?._id);
        if (documents?.length) {
          detail.schemeContent = {
            ...(detail.schemeContent || {}),
            documentsRequired: documents,
          };
        }

        return normalizeMyScheme(detail, buildSearchFields(detail, slug));
      })
    );

    results.forEach(r => {
      if (r.status === "fulfilled" && r.value) enrichedSchemes.push(r.value);
    });

    // ✅ DB ping – connection alive rakho
    if (i % 200 === 0 && i > 0) {
      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch (pingErr) {
        console.warn("⚠️ Ping failed, reconnecting...");
        await prisma.$disconnect();
        await connectWithRetry(3, 1000);
      }
    }

    if (i + BATCH_SIZE < slugs.length) await delay(BATCH_DELAY);
  }

  console.log(`📊 Enriched: ${enrichedSchemes.length}`);
  if (enrichedSchemes.length !== slugs.length) {
    const message = `Incomplete enrichment (${enrichedSchemes.length}/${slugs.length}); skipped database updates and deactivation`;
    await prisma.syncJob.update({
      where: { id: syncJob.id },
      data: {
        status: "failed",
        finishedAt: new Date(),
        recordsRead: searchHits.length,
        error: { message },
      },
    });
    await prisma.$disconnect();
    return { success: false, error: message };
  }

  const existingSchemes = await prisma.scheme.findMany({
    where: { sourceId: "myscheme" },
    select: {
      id: true,
      externalId: true,
      checksum: true,
      version: true,
      isActive: true,
      name: true,
      description: true,
      benefits: true,
      eligibility: true,
      category: true,
      ministry: true,
      tags: true,
      schemeFor: true,
      eligibilityRules: true,
      eligibilityStatus: true,
      eligibilityModelVersion: true,
    },
  });

  const existingMap = new Map(existingSchemes.map(s => [s.externalId, s]));

  const createBatch = [];
  const updateBatch = [];
  let invalidatedRules = 0;
  let heuristicRulesWritten = 0;
  const touchedIds = new Set();

  for (const scheme of enrichedSchemes) {
    const dbScheme = { ...scheme };
    dbScheme.category = toLabel(dbScheme.category);
    const existing = existingMap.get(dbScheme.externalId);
    if (!existing) {
      const heuristic = buildHeuristicEligibility(dbScheme.eligibility);
      if (heuristic) heuristicRulesWritten++;
      createBatch.push({
        ...dbScheme,
        ...(heuristic || {}),
        version: 1,
        lastSyncedAt: new Date(),
        isActive: true,
      });
    } else if (existing.checksum !== dbScheme.checksum || !existing.isActive) {
      const staleEmbeddings = {};
      if (buildDescriptionEmbeddingText(existing) !== buildDescriptionEmbeddingText(dbScheme)) {
        staleEmbeddings.descriptionEmbedding = [];
      }
      if (buildEligibilityEmbeddingText(existing) !== buildEligibilityEmbeddingText(dbScheme)) {
        staleEmbeddings.eligibilityEmbedding = [];
      }
      // Only an eligibility text change invalidates persisted rules. Groq rules
      // are reset for re-extraction; rows on the regex tier are simply recomputed
      // from the new text so filtering keeps working without waiting on Groq.
      let eligibilityUpdate = {};
      if (eligibilitySourceChanged(existing.eligibility, dbScheme.eligibility)) {
        const existingIsGroq =
          typeof existing.eligibilityModelVersion === "string" &&
          existing.eligibilityModelVersion.startsWith("groq:");
        if (existingIsGroq) {
          eligibilityUpdate = resetEligibilityFields();
          invalidatedRules++;
        } else {
          const heuristic = buildHeuristicEligibility(dbScheme.eligibility);
          if (heuristic) {
            eligibilityUpdate = heuristic;
            heuristicRulesWritten++;
          } else if (existing.eligibilityRules || existing.eligibilityStatus === "success") {
            eligibilityUpdate = resetEligibilityFields();
            invalidatedRules++;
          }
        }
      }
      updateBatch.push({
        id: existing.id,
        data: {
          ...dbScheme,
          ...staleEmbeddings,
          ...eligibilityUpdate,
          version: existing.version + 1,
          lastSyncedAt: new Date(),
          isActive: true,
        },
      });
      touchedIds.add(existing.id);
    }
  }

  // Backfill rows that never got rules (older ingests, failed Groq runs) using
  // the regex tier. Unchanged scheme rows are not otherwise updated, so this is
  // the only place they can pick up deterministic rules.
  for (const existing of existingSchemes) {
    if (touchedIds.has(existing.id)) continue;
    if (!slugMap.has(existing.externalId)) continue; // not present in this sync
    if (existing.eligibilityRules || existing.eligibilityStatus === "success") continue;
    const heuristic = buildHeuristicEligibility(existing.eligibility);
    if (!heuristic) continue;
    updateBatch.push({ id: existing.id, data: heuristic });
    heuristicRulesWritten++;
  }

  if (createBatch.length) {
    for (let i = 0; i < createBatch.length; i += 500) {
      await withDbRetry("createMany", () =>
        prisma.scheme.createMany({
          data: createBatch.slice(i, i + 500),
          skipDuplicates: true,
        })
      );
    }
  }

  if (updateBatch.length) {
    // Keep concurrent writes well below the Supabase session pool limit.
    const UPDATE_CONCURRENCY = 3;
    for (let i = 0; i < updateBatch.length; i += UPDATE_CONCURRENCY) {
      const chunk = updateBatch.slice(i, i + UPDATE_CONCURRENCY);
      await withDbRetry("updateChunk", () =>
        Promise.all(
          chunk.map((u) => prisma.scheme.update({ where: { id: u.id }, data: u.data }))
        )
      );
    }
  }

  // Invalidation happened inline above, only for schemes whose eligibility
  // text changed. Ingestion never calls Groq; the next recommendation
  // re-extracts and persists fresh rules. Unchanged schemes keep their rules.
  if (invalidatedRules) {
    console.log(`♻️ Invalidated ${invalidatedRules} Groq eligibility rule set(s): eligibility text changed`);
  }
  if (heuristicRulesWritten) {
    console.log(`🧩 Wrote ${heuristicRulesWritten} regex eligibility rule set(s) during sync`);
  }

  // Stamp every seen scheme, including unchanged records. This gives the
  // deactivation query a complete-sync marker without a huge NOT IN list.
  await withDbRetry("stampSeen", () =>
    prisma.scheme.updateMany({
      where: { sourceId: "myscheme", externalId: { in: slugs } },
      data: { lastSyncedAt: startedAt, isActive: true },
    })
  );
  const deactivated = await withDbRetry("deactivateMissing", () =>
    prisma.scheme.updateMany({
      where: {
        sourceId: "myscheme",
        OR: [{ lastSyncedAt: null }, { lastSyncedAt: { lt: startedAt } }],
      },
      data: { isActive: false },
    })
  );

  await withDbRetry("upsertSource", () =>
    prisma.schemeSource.upsert({
      where: { id: "myscheme" },
      update: { lastSyncAt: new Date() },
      create: { id: "myscheme", name: "MyScheme Portal", sourceUrl: "https://www.myscheme.gov.in", lastSyncAt: new Date() },
    })
  );

  await withDbRetry("finishSyncJob", () =>
    prisma.syncJob.update({
      where: { id: syncJob.id },
      data: {
        status: "success",
        finishedAt: new Date(),
        recordsRead: searchHits.length,
        recordsAdded: createBatch.length,
        recordsUpdated: updateBatch.length,
      },
    })
  );

  console.log(`🏁 Created: ${createBatch.length} | Updated: ${updateBatch.length} | Deactivated: ${deactivated.count} | Eligibility rules invalidated: ${invalidatedRules} | Regex rule sets: ${heuristicRulesWritten}`);
  await prisma.$disconnect();
  return {
    success: true,
    added: createBatch.length,
    updated: updateBatch.length,
    deactivated: deactivated.count,
    eligibilityRulesInvalidated: invalidatedRules,
    heuristicRulesWritten,
  };
  } catch (err) {
    console.error("❌ Sync failed:", err.message);
    if (syncJob) {
      await prisma.syncJob.update({
        where: { id: syncJob.id },
        data: { status: "failed", finishedAt: new Date(), error: { message: err.message } },
      }).catch((jobError) => console.error("Could not update SyncJob:", jobError.message));
    }
    await prisma.$disconnect();
    return { success: false, error: err.message };
  }
};
