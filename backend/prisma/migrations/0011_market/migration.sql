-- Dubai market data for Sukna: DLD price stats and listings sourced beyond Sakanly's own rooms
CREATE TYPE "MarketKind" AS ENUM ('RENT', 'SALE_READY', 'SALE_OFFPLAN');
CREATE TYPE "MarketPurpose" AS ENUM ('RENT', 'SALE');

CREATE TABLE "MarketStat" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "kind" "MarketKind" NOT NULL,
    "area" TEXT NOT NULL,
    "areaLabel" TEXT NOT NULL,
    "propertyType" TEXT NOT NULL,
    "rooms" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "median" DOUBLE PRECISION NOT NULL,
    "p25" DOUBLE PRECISION NOT NULL,
    "p75" DOUBLE PRECISION NOT NULL,
    "medianSqm" DOUBLE PRECISION,
    "fromDate" TIMESTAMP(3) NOT NULL,
    "toDate" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MarketStat_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MarketStat_orgId_kind_area_propertyType_rooms_key" ON "MarketStat"("orgId", "kind", "area", "propertyType", "rooms");
CREATE INDEX "MarketStat_orgId_kind_area_idx" ON "MarketStat"("orgId", "kind", "area");
ALTER TABLE "MarketStat" ADD CONSTRAINT "MarketStat_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "MarketListing" (
    "id" TEXT NOT NULL,
    "orgId" TEXT NOT NULL,
    "purpose" "MarketPurpose" NOT NULL DEFAULT 'RENT',
    "offPlan" BOOLEAN NOT NULL DEFAULT false,
    "type" TEXT NOT NULL,
    "bedrooms" INTEGER,
    "bathrooms" INTEGER,
    "area" TEXT NOT NULL,
    "building" TEXT,
    "developer" TEXT,
    "price" DOUBLE PRECISION NOT NULL,
    "pricePeriod" TEXT NOT NULL DEFAULT 'YEAR',
    "cheques" INTEGER,
    "sizeSqft" DOUBLE PRECISION,
    "furnished" BOOLEAN,
    "handover" TEXT,
    "paymentPlan" TEXT,
    "title" TEXT,
    "description" TEXT,
    "photoUrls" JSONB,
    "availableFrom" TIMESTAMP(3),
    "source" TEXT,
    "contactName" TEXT,
    "contactPhone" TEXT,
    "onWebsite" BOOLEAN NOT NULL DEFAULT true,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MarketListing_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MarketListing_orgId_active_purpose_idx" ON "MarketListing"("orgId", "active", "purpose");
ALTER TABLE "MarketListing" ADD CONSTRAINT "MarketListing_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Org"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
