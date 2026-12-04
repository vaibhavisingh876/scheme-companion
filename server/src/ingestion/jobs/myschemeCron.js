import cron from "node-cron";
import prisma from "../../config/prisma.js";
import { syncMyScheme } from "../sync/myschemeSync.js";
import { updateMissingEmbeddings } from "../../services/ai/embeddingService.js";
import { invalidateCandidateCache, warmCandidateCache } from "../../services/ai/recommendation/recommendationService.js";
import {
  getStoredEligibilityRules,
  extractAndStore,
} from "../../services/ai/recommendation/eligibilityService.js";
import { isDailyLimitError } from "../../services/ai/recommendation/eligibilityLLM.js";

let isSyncRunning = false;
let isEligibilityWarming = false;

const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000; // matches "0 */6 * * *"
const ELIGIBILITY_WARM_ENABLED = process.env.ELIGIBILITY_WARM_ENABLED !== "false";
const ELIGIBILITY_WARM_BATCH = (() => {
  const value = Number(process.env.ELIGIBILITY_WARM_BATCH);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 100;
})();
const ELIGIBILITY_WARM_CHUNK = 60; // getStoredEligibilityRules hard-caps at 60

/**
 * Bounded eligibility warm pass. Picks the least-recently-attempted active
 * schemes first, so every run advances to new rows without tracking a cursor.
 */
const runEligibilityWarm = async () => {
  if (!ELIGIBILITY_WARM_ENABLED) {
    console.log("🧠 Eligibility warm disabled (ELIGIBILITY_WARM_ENABLED=false)");
    return;
  }
  if (isEligibilityWarming) {
    console.warn("⚠️ Previous eligibility warm still running.");
    return;
  }

  isEligibilityWarming = true;
  const totals = { considered: 0, extracted: 0, failed: 0, llmCalls: 0, tokens: 0 };

  try {
    const rows = await prisma.scheme.findMany({
      where: { isActive: true },
      select: { id: true, eligibility: true },
      orderBy: [
        { eligibilityLastAttemptAt: { sort: "asc", nulls: "first" } },
        { id: "asc" },
      ],
      take: ELIGIBILITY_WARM_BATCH,
    });

    for (let i = 0; i < rows.length; i += ELIGIBILITY_WARM_CHUNK) {
      const group = rows.slice(i, i + ELIGIBILITY_WARM_CHUNK);
      const { missing } = await getStoredEligibilityRules(group);
      totals.considered += group.length;

      const batch = missing.filter((entry) => entry.text);
      if (!batch.length) continue;

      const { stats } = await extractAndStore(batch);
      totals.extracted += stats.extracted;
      totals.failed += stats.failed;
      totals.llmCalls += stats.llmCalls;
      totals.tokens += stats.tokens;
    }

    console.log(
      `🧠 Eligibility warm finished: considered=${totals.considered} extracted=${totals.extracted} failed=${totals.failed} llm=${totals.llmCalls} tokens=${totals.tokens}`
    );
  } catch (err) {
    if (isDailyLimitError(err)) {
      console.warn(
        `⚠️ Eligibility warm paused: Groq daily token limit reached (${totals.extracted} extracted this run).`
      );
    } else {
      console.error("❌ Eligibility warm error:", err.message);
    }
  } finally {
    isEligibilityWarming = false;
  }
};

const runScheduledSync = async () => {
  if (isSyncRunning) {
    console.warn("⚠️ Previous sync still running.");
    return;
  }

  try {
    isSyncRunning = true;

    console.log("⏰ Scheduled Sync Started");

    const result = await syncMyScheme();
    if (result?.success !== false) invalidateCandidateCache();

    console.log("🤖 Checking Missing Embeddings...");
    await updateMissingEmbeddings();
    invalidateCandidateCache();
    await warmCandidateCache();

    console.log("🧠 Warming eligibility rules...");
    await runEligibilityWarm();

    console.log("✅ Scheduled Sync Finished");
  } catch (err) {
    console.error("❌ Cron Error:", err);
  } finally {
    isSyncRunning = false;
  }
};

// Cron only fires inside a running server process at 00/06/12/18. If the
// process starts (or restarts) well after the last successful sync, run one
// immediately instead of waiting for the next 6-hour boundary.
const runSyncIfStale = async () => {
  try {
    const source = await prisma.schemeSource.findUnique({
      where: { id: "myscheme" },
      select: { lastSyncAt: true },
    });
    const lastSyncAt = source?.lastSyncAt ? new Date(source.lastSyncAt).getTime() : 0;
    if (Date.now() - lastSyncAt >= SYNC_INTERVAL_MS) {
      console.log("⏳ Last sync is stale; running one now...");
      await runScheduledSync();
    } else {
      const next = new Date(lastSyncAt + SYNC_INTERVAL_MS);
      console.log(`ℹ️ Sync up to date; next run by ${next.toISOString()}`);
    }
  } catch (error) {
    console.warn("⚠️ Startup sync check skipped:", error.message);
  }
};

export const startMySchemeCron = () => {
  console.log("⏰ [CRON] Initializing MyScheme Cron Scheduler...");

  cron.schedule("0 */6 * * *", runScheduledSync);
  console.log("✅ MyScheme Cron Started");

  void runSyncIfStale();
};
