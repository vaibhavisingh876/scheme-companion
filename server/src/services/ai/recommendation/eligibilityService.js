import prisma from "../../../config/prisma.js";
import { normalizeText } from "../../../utils/helpers.js";
import { sourceHashOf } from "./eligibilityHash.js";
import {
  requestEligibilityRules,
  isAbortError,
  isDailyLimitError,
  MODEL_VERSION,
} from "./eligibilityLLM.js";
import { HEURISTIC_MODEL_VERSION } from "./heuristicRules.js";

const HARD_CAP = 60; // shortlist is at most 50 (rerank stage)
const BATCH_SIZE = 5;
const MAX_BATCH_TEXT_CHARS = 12000;
const ROW_CHUNK = 500;
const MAX_ATTEMPTS = 2;
const RULE_SCHEMA_VERSION = "eligibility-rules-v2";

const envInt = (name, fallback) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
};

const DEFAULT_MIN_CALL_INTERVAL_MS = envInt("ELIGIBILITY_MIN_INTERVAL_MS", 20000);
// Keep synchronous extraction to one scheme so the profile-extraction call
// plus eligibility extraction stays below Groq's per-minute token budget.
// Remaining schemes are handled by the paced background queue.
const DEFAULT_ON_DEMAND_LIMIT = envInt("ELIGIBILITY_ON_DEMAND_BATCH", 1);
const DEFAULT_ON_DEMAND_TIMEOUT_MS = envInt("ELIGIBILITY_ON_DEMAND_TIMEOUT_MS", 8000);
const DEFAULT_ON_DEMAND_MIN_INTERVAL_MS = envInt("ELIGIBILITY_ON_DEMAND_MIN_INTERVAL_MS", 1000);
const DEFAULT_ON_DEMAND_ENABLED = process.env.ELIGIBILITY_ON_DEMAND !== "false";
const DEFAULT_RETRY_COOLDOWN_MS = envInt(
  "ELIGIBILITY_RETRY_COOLDOWN_MS",
  30 * 60 * 1000
);
// When Groq's daily token cap is reached, pause LLM extraction instead of
// marking rows failed. The cap recovers on its own, and the rows stay pending.
const DEFAULT_DAILY_LIMIT_PAUSE_MS = envInt(
  "ELIGIBILITY_DAILY_LIMIT_PAUSE_MS",
  15 * 60 * 1000
);
// Rules extracted by the same model before the schema version was appended
// (e.g. "groq:<model>" instead of "groq:<model>:eligibility-rules-v2") are
// still structurally compatible, so reuse them instead of paying for Groq again.
const REUSE_PREVIOUS_VERSION = process.env.ELIGIBILITY_REUSE_PREVIOUS_RULES !== "false";

const chunk = (items, size) => {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
};

const chunkEligibilityEntries = (items, maxItems, maxChars) => {
  const batches = [];
  let batch = [];
  let chars = 0;
  for (const item of items) {
    const itemChars = item.text.length;
    if (batch.length && (batch.length >= maxItems || chars + itemChars > maxChars)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(item);
    chars += itemChars;
  }
  if (batch.length) batches.push(batch);
  return batches;
};

const normalizeEntry = (scheme) => {
  const schemeId = scheme?.schemeId || scheme?.id;
  if (!schemeId) return null;
  const rawText = scheme?.eligibility ?? scheme?.text ?? "";
  const text = normalizeText(rawText);
  return {
    schemeId,
    text,
    hash: scheme?.hash || sourceHashOf(rawText),
  };
};

const prepareEntries = (schemes) => {
  const seen = new Set();
  const prepared = [];
  for (const scheme of schemes || []) {
    const entry = normalizeEntry(scheme);
    if (!entry || seen.has(entry.schemeId)) continue;
    seen.add(entry.schemeId);
    prepared.push(entry);
  }
  return prepared;
};

/**
 * Creates an eligibility service with injectable storage + LLM dependencies.
 *
 * Production uses the default instance below. Tests construct isolated
 * instances with an in-memory db and a fake LLM so every state transition
 * (first extraction, reuse, staleness, failure, concurrency) is deterministic.
 */
export const createEligibilityService = ({
  db = prisma,
  requestRules = requestEligibilityRules,
  modelVersion = `${MODEL_VERSION}:${RULE_SCHEMA_VERSION}`,
  heuristicModelVersion = HEURISTIC_MODEL_VERSION,
  maxAttempts = MAX_ATTEMPTS,
  minCallIntervalMs = DEFAULT_MIN_CALL_INTERVAL_MS,
  onDemandEnabled = DEFAULT_ON_DEMAND_ENABLED,
  onDemandLimit = DEFAULT_ON_DEMAND_LIMIT,
  onDemandTimeoutMs = DEFAULT_ON_DEMAND_TIMEOUT_MS,
  onDemandMinIntervalMs = DEFAULT_ON_DEMAND_MIN_INTERVAL_MS,
  retryCooldownMs = DEFAULT_RETRY_COOLDOWN_MS,
  now = () => new Date(),
  logger = console,
} = {}) => {
  const pending = new Map(); // schemeId -> prepared entry
  const running = new Set(); // schemeId currently in an extraction call
  let processing = false;
  // Timestamp (ms) until which LLM calls are skipped after a daily-cap hit.
  let pausedUntil = 0;
  const isPaused = () => now().getTime() < pausedUntil;
  const pauseForDailyLimit = () => {
    pausedUntil = now().getTime() + DEFAULT_DAILY_LIMIT_PAUSE_MS;
  };

  // A row is reusable when it was written by the current rules version, or by
  // the same model before the schema suffix existed.
  const sameRulesVersion = (version) =>
    version === modelVersion ||
    (REUSE_PREVIOUS_VERSION && version === MODEL_VERSION);

  // Sync-persisted regex rules are a valid reusable tier. They were derived
  // from the same text hash, so they remain valid until the text changes.
  const isReusableRulesVersion = (version) =>
    sameRulesVersion(version) || version === heuristicModelVersion;

  const readRows = async (schemeIds) => {
    const rows = [];
    for (const ids of chunk(schemeIds, ROW_CHUNK)) {
      const page = await db.scheme.findMany({
        where: { id: { in: ids } },
        select: {
          id: true,
          eligibilityRules: true,
          eligibilitySourceHash: true,
          eligibilityStatus: true,
          eligibilityAttempts: true,
          eligibilityModelVersion: true,
          eligibilityLastAttemptAt: true,
          updatedAt: true,
        },
      });
      rows.push(...page);
    }
    return new Map(
      rows.map((row) => [
        row.id,
        {
          schemeId: row.id,
          eligibilityRules: row.eligibilityRules,
          sourceHash: row.eligibilitySourceHash,
          status: row.eligibilityStatus,
          attempts: row.eligibilityAttempts,
          modelVersion: row.eligibilityModelVersion,
          lastAttemptAt: row.eligibilityLastAttemptAt,
          updatedAt: row.updatedAt,
        },
      ])
    );
  };

  const persistSuccess = async (entry, rules) => {
    const extractedAt = now();
    await db.scheme.update({
      where: { id: entry.schemeId },
      data: {
        eligibilityRules: rules,
        eligibilitySourceHash: entry.hash,
        eligibilityStatus: "success",
        eligibilityModelVersion: modelVersion,
        eligibilityAttempts: 0,
        eligibilityLastError: null,
        eligibilityExtractedAt: extractedAt,
        eligibilityLastAttemptAt: extractedAt,
      },
    });
  };

  const persistFailure = async (entry, message) => {
    const lastError = String(message || "unknown extraction failure").slice(0, 300);
    const failedAt = now();
    await db.scheme.update({
      where: { id: entry.schemeId },
      data: {
        eligibilityRules: null,
        eligibilitySourceHash: entry.hash,
        eligibilityStatus: "failed",
        eligibilityModelVersion: modelVersion,
        eligibilityAttempts: { increment: 1 },
        eligibilityLastError: lastError,
        eligibilityExtractedAt: null,
        eligibilityLastAttemptAt: failedAt,
      },
    });
  };

  /**
   * Reads persisted rules only. Never calls the LLM.
   * A row is reusable only when it succeeded for the exact current text hash.
   */
  const getStoredEligibilityRules = async (schemes) => {
    const list = prepareEntries(schemes).slice(0, HARD_CAP);
    const stats = {
      requested: list.length,
      reused: 0,
      reusedPreviousVersion: 0,
      reusedHeuristic: 0,
      missing: 0,
      noText: 0,
      exhausted: 0,
      readFailed: false,
    };
    const rules = new Map();
    if (!list.length) return { rules, missing: [], stats };

    let bySchemeId;
    try {
      bySchemeId = await readRows(list.map((entry) => entry.schemeId));
    } catch (error) {
      stats.readFailed = true;
      logger.warn("[eligibility] rules read failed:", error.message);
      bySchemeId = new Map();
    }

    const missing = [];
    for (const entry of list) {
      if (!entry.text) {
        rules.set(entry.schemeId, null);
        stats.noText++;
        continue;
      }

      const row = bySchemeId.get(entry.schemeId);
      if (
        row &&
        row.status === "success" &&
        isReusableRulesVersion(row.modelVersion) &&
        row.sourceHash === entry.hash &&
        row.eligibilityRules
      ) {
        rules.set(entry.schemeId, row.eligibilityRules);
        stats.reused++;
        if (row.modelVersion === heuristicModelVersion) stats.reusedHeuristic++;
        else if (row.modelVersion !== modelVersion) stats.reusedPreviousVersion++;
        continue;
      }

      if (
        row &&
        row.status === "failed" &&
        sameRulesVersion(row.modelVersion) &&
        row.sourceHash === entry.hash &&
        row.attempts >= maxAttempts
      ) {
        // Stop hammering the provider, but do not lock a scheme out forever:
        // after the cooldown it gets another attempt (e.g. after an outage).
        const lastAttemptValue = row.lastAttemptAt || row.updatedAt;
        const lastAttemptAt = lastAttemptValue ? new Date(lastAttemptValue).getTime() : 0;
        const cooledDown = now().getTime() - lastAttemptAt >= retryCooldownMs;
        if (!cooledDown || !Number.isFinite(lastAttemptAt) || lastAttemptAt === 0) {
          rules.set(entry.schemeId, null);
          stats.exhausted++;
          continue;
        }
      }

      rules.set(entry.schemeId, null);
      missing.push(entry);
      stats.missing++;
    }

    return { rules, missing, stats };
  };

  /**
   * Calls Groq for the supplied entries and persists validated rules.
   * Aborts are re-thrown without marking rows as failed, because an aborted
   * on-demand attempt is not evidence that extraction is impossible.
   */
  const extractAndStore = async (schemes, options = {}) => {
    const batchSize = Math.max(1, options.batchSize || BATCH_SIZE);
    const entries = prepareEntries(schemes);
    const list = entries
      .filter((entry) => entry.text && !running.has(entry.schemeId))
      .slice(0, HARD_CAP);

    const stats = {
      requested: list.length,
      extracted: 0,
      failed: 0,
      persistFailed: 0,
      llmCalls: 0,
      tokens: 0,
      skippedRunning: entries.length - list.length,
    };
    const extractedRules = new Map();

    for (const batch of chunkEligibilityEntries(list, batchSize, MAX_BATCH_TEXT_CHARS)) {
      if (options.signal?.aborted) {
        const abortError =
          options.signal.reason instanceof Error
            ? options.signal.reason
            : Object.assign(new Error("eligibility extraction aborted"), {
                name: "AbortError",
              });
        throw abortError;
      }

      batch.forEach((entry) => running.add(entry.schemeId));
      try {
        let result;
        try {
          result = await requestRules(
            batch.map((entry) => entry.text),
            {
              signal: options.signal,
              minIntervalMs:
                options.minIntervalMs === undefined
                  ? minCallIntervalMs
                  : options.minIntervalMs,
              max429Retries: options.max429Retries,
              recoverMissing: options.recoverMissing,
              timeoutMs: options.timeoutMs,
            }
          );
        } catch (error) {
          // Quota exhaustion is not evidence that the text is unextractable.
          // Propagate it so the caller pauses instead of marking rows failed.
          if (isAbortError(error, options.signal)) throw error;
          if (isDailyLimitError(error)) {
            pauseForDailyLimit();
            throw error;
          }
          const message = String(error?.message || error);
          logger.warn(`[eligibility] batch failed (${batch.length}):`, message);
          for (const entry of batch) {
            try {
              await persistFailure(entry, message);
            } catch (persistError) {
              stats.persistFailed++;
              logger.warn("[eligibility] failure-row persist error:", persistError.message);
            }
            stats.failed++;
          }
          continue;
        }

        stats.llmCalls += Number(result?.calls || 1);
        stats.tokens += Number(result?.usage || 0);

        for (let i = 0; i < batch.length; i++) {
          const entry = batch[i];
          const rules = result?.byIndex?.get(i);
          if (!rules) {
            try {
              await persistFailure(entry, "no valid rules in model output");
            } catch (error) {
              stats.persistFailed++;
              logger.warn("[eligibility] failure-row persist error:", error.message);
            }
            stats.failed++;
            continue;
          }

          try {
            await persistSuccess(entry, rules);
            extractedRules.set(entry.schemeId, rules);
            stats.extracted++;
          } catch (error) {
            stats.persistFailed++;
            stats.failed++;
            logger.warn(`[eligibility] could not persist rules for ${entry.schemeId}:`, error.message);
          }
        }
      } finally {
        batch.forEach((entry) => running.delete(entry.schemeId));
      }
    }

    return { rules: extractedRules, stats };
  };

  const processQueue = async () => {
    if (processing || isPaused()) return;
    processing = true;
    try {
      while (pending.size > 0) {
        if (isPaused()) break;
        const batch = [...pending.values()].slice(0, HARD_CAP);
        batch.forEach((entry) => pending.delete(entry.schemeId));
        let stats;
        try {
          ({ stats } = await extractAndStore(batch, {
            minIntervalMs: minCallIntervalMs,
            max429Retries: 3,
            recoverMissing: true,
          }));
        } catch (error) {
          if (isDailyLimitError(error)) {
            // Keep the batch queued; it will retry after the pause instead of
            // being lost or recorded as a failed extraction.
            batch.forEach((entry) => pending.set(entry.schemeId, entry));
            pauseForDailyLimit();
            logger.warn(
              `[eligibility:bg] Groq daily token limit reached; pausing ${Math.round(
                DEFAULT_DAILY_LIMIT_PAUSE_MS / 60000
              )} min (${pending.size} queued)`
            );
            return;
          }
          throw error;
        }
        logger.log(
          `[eligibility:bg] extracted=${stats.extracted} failed=${stats.failed} llm=${stats.llmCalls} tokens=${stats.tokens} remaining=${pending.size}`
        );
      }
    } catch (error) {
      logger.warn("[eligibility:bg] processor error:", error.message);
    } finally {
      processing = false;
    }
  };

  const enqueueEligibilityExtraction = (schemes) => {
    let added = 0;
    for (const entry of prepareEntries(schemes)) {
      if (!entry.text || pending.has(entry.schemeId) || running.has(entry.schemeId)) {
        continue;
      }
      pending.set(entry.schemeId, entry);
      added++;
    }
    if (added > 0) {
      // Fire-and-forget keeps the request path fast.
      processQueue().catch((error) =>
        logger.warn("[eligibility:bg] kick error:", error.message)
      );
    }
    return added;
  };

  /**
   * Request-path entry point.
   *
   * 1. Reuse persisted rules whose source hash still matches.
   * 2. For the highest-ranked missing schemes, make ONE bounded synchronous
   *    extraction attempt so fresh rules are usable in this response.
   * 3. Enqueue everything still missing for paced background extraction.
   */
  const ensureEligibilityRules = async (schemes, options = {}) => {
    const stored = await getStoredEligibilityRules(schemes);
    const stats = {
      ...stored.stats,
      onDemandRequested: 0,
      onDemandExtracted: 0,
      onDemandFailed: 0,
      enqueued: 0,
      llmCalls: 0,
      tokens: 0,
    };

    if (!stored.missing.length) {
      return { rules: stored.rules, stats };
    }

    const shouldExtract = (options.onDemand ?? onDemandEnabled) && !isPaused();
    let candidates = [];
    if (shouldExtract && onDemandLimit > 0) {
      candidates = stored.missing
        .filter((entry) => !running.has(entry.schemeId) && !pending.has(entry.schemeId))
        .slice(0, onDemandLimit);
    }

    let succeeded = new Set();
    if (candidates.length) {
      stats.onDemandRequested = candidates.length;
      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(new Error("eligibility extraction timed out")),
        onDemandTimeoutMs
      );
      timer.unref?.();

      try {
        const { rules, stats: extractionStats } = await extractAndStore(candidates, {
          signal: controller.signal,
          minIntervalMs: onDemandMinIntervalMs,
          max429Retries: 0,
          recoverMissing: false,
          batchSize: candidates.length,
        });
        for (const [schemeId, extracted] of rules) {
          stored.rules.set(schemeId, extracted);
        }
        succeeded = new Set(rules.keys());
        stats.onDemandExtracted = extractionStats.extracted;
        stats.onDemandFailed = extractionStats.failed;
        stats.llmCalls += extractionStats.llmCalls;
        stats.tokens += extractionStats.tokens;
      } catch (error) {
        stats.onDemandFailed += candidates.length;
        if (isDailyLimitError(error)) {
          pauseForDailyLimit();
          logger.warn(
            `[eligibility] Groq daily token limit reached; pausing LLM extraction for ${Math.round(
              DEFAULT_DAILY_LIMIT_PAUSE_MS / 60000
            )} min`
          );
        } else {
          logger.warn("[eligibility] on-demand extraction skipped:", error.message);
        }
      } finally {
        clearTimeout(timer);
      }
    }

    const remaining = stored.missing.filter((entry) => !succeeded.has(entry.schemeId));
    stats.enqueued = enqueueEligibilityExtraction(remaining);

    return { rules: stored.rules, stats };
  };

  return {
    getStoredEligibilityRules,
    extractAndStore,
    ensureEligibilityRules,
  };
};

const defaultService = createEligibilityService();

export const getStoredEligibilityRules = defaultService.getStoredEligibilityRules;
export const extractAndStore = defaultService.extractAndStore;
export const ensureEligibilityRules = defaultService.ensureEligibilityRules;
