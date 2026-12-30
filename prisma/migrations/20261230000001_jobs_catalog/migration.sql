ALTER TABLE "meured_jobs"."MeuredJobPost"
  ALTER COLUMN "createdByAuthUserId" DROP NOT NULL,
  ADD COLUMN "city" TEXT,
  ADD COLUMN "specialty" TEXT,
  ADD COLUMN "searchKey" TEXT,
  ADD COLUMN "organization" TEXT,
  ADD COLUMN "salary" TEXT,
  ADD COLUMN "sourceUrl" TEXT,
  ADD COLUMN "sourceFetchedAt" TIMESTAMP(3);

UPDATE "meured_jobs"."MeuredJobPost"
SET "searchKey" = translate(lower("title" || ' ' || "description"), 'áéíóúñü', 'aeiounu');
