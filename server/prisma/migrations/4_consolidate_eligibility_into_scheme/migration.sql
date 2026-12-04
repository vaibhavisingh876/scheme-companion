-- Consolidate Groq eligibility rules into the Scheme row.
--
-- This migration is intentionally data-preserving:
--   1. Adds the eligibility columns to "Scheme".
--   2. Copies every existing "GroqEligibilityRules" row into its scheme.
--   3. Removes the obsolete normalized filter columns/indexes from "Scheme".
--   4. Drops the now-redundant "GroqEligibilityRules" table.
--
-- It never deletes scheme records. If the legacy table is absent (fresh
-- database), the copy step is skipped and the drop is a no-op.

ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityRules" JSONB;
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilitySourceHash" TEXT;
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityStatus" TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityModelVersion" TEXT;
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityAttempts" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityLastError" TEXT;
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityExtractedAt" TIMESTAMP(3);
ALTER TABLE "Scheme" ADD COLUMN IF NOT EXISTS "eligibilityLastAttemptAt" TIMESTAMP(3);

-- Copy persisted Groq rules before the legacy table is dropped. The table may
-- not exist on databases created after this consolidation.
DO $$
BEGIN
  IF to_regclass('"GroqEligibilityRules"') IS NOT NULL THEN
    UPDATE "Scheme" AS s
    SET
      "eligibilityRules" = g."eligibilityRules",
      "eligibilitySourceHash" = g."sourceHash",
      "eligibilityStatus" = COALESCE(g."status", 'pending'),
      "eligibilityModelVersion" = g."modelVersion",
      "eligibilityAttempts" = COALESCE(g."attempts", 0),
      "eligibilityLastError" = g."lastError",
      "eligibilityExtractedAt" = g."extractedAt",
      "eligibilityLastAttemptAt" = g."updatedAt"
    FROM "GroqEligibilityRules" AS g
    WHERE g."schemeId" = s."id";
  END IF;
END $$;

-- Obsolete normalized eligibility/filter columns. Dropping a column also drops
-- indexes that depend on it; the explicit DROP INDEX statements keep the
-- migration readable and idempotent on partially-migrated databases.
DROP INDEX IF EXISTS "Scheme_occupation_idx";
DROP INDEX IF EXISTS "Scheme_educationLevel_idx";
DROP INDEX IF EXISTS "Scheme_minIncome_idx";
DROP INDEX IF EXISTS "Scheme_maxIncome_idx";
DROP INDEX IF EXISTS "Scheme_minAge_idx";
DROP INDEX IF EXISTS "Scheme_maxAge_idx";
DROP INDEX IF EXISTS "Scheme_allowedCategories_idx";
DROP INDEX IF EXISTS "Scheme_allowedStates_idx";
DROP INDEX IF EXISTS "Scheme_allowedGenders_idx";
DROP INDEX IF EXISTS "Scheme_allowedOccupations_idx";
DROP INDEX IF EXISTS "Scheme_allowedEducationLevels_idx";

ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "gender";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "occupation";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "educationLevel";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "allowedCategories";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "allowedStates";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "allowedGenders";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "allowedOccupations";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "allowedEducationLevels";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "minIncome";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "maxIncome";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "minAge";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "maxAge";
ALTER TABLE "Scheme" DROP COLUMN IF EXISTS "isFemaleOnly";

DROP INDEX IF EXISTS "GroqEligibilityRules_status_idx";
DROP INDEX IF EXISTS "GroqEligibilityRules_sourceHash_idx";
DROP TABLE IF EXISTS "GroqEligibilityRules";

CREATE INDEX IF NOT EXISTS "Scheme_eligibilityStatus_idx" ON "Scheme"("eligibilityStatus");
