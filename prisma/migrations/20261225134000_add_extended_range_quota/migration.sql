-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountsSummaryExtendedQuota" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "usedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountsSummaryExtendedQuota_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountsSummaryExtendedLoad" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "range" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AccountsSummaryExtendedLoad_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountsSummaryExtendedQuota_businessDate_idx" ON "AccountsSummaryExtendedQuota"("businessDate");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AccountsSummaryExtendedQuota_userId_businessDate_key" ON "AccountsSummaryExtendedQuota"("userId", "businessDate");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AccountsSummaryExtendedLoad_requestId_key" ON "AccountsSummaryExtendedLoad"("requestId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountsSummaryExtendedLoad_userId_businessDate_idx" ON "AccountsSummaryExtendedLoad"("userId", "businessDate");

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'AccountsSummaryExtendedQuota_userId_fkey'
    ) THEN
        ALTER TABLE "AccountsSummaryExtendedQuota"
        ADD CONSTRAINT "AccountsSummaryExtendedQuota_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

-- AddForeignKey
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'AccountsSummaryExtendedLoad_userId_fkey'
    ) THEN
        ALTER TABLE "AccountsSummaryExtendedLoad"
        ADD CONSTRAINT "AccountsSummaryExtendedLoad_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;
