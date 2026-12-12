-- Monthly leasing targets per agent, shown on the dashboard
CREATE TABLE "Target" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "agent" TEXT NOT NULL,
    "line" TEXT,
    "amount" DOUBLE PRECISION NOT NULL,
    "deals" INTEGER,
    "notes" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Target_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Target_orgId_month_agent_key" ON "Target"("orgId", "month", "agent");
CREATE INDEX "Target_orgId_month_idx" ON "Target"("orgId", "month");
ALTER TABLE "Target" ADD CONSTRAINT "Target_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
