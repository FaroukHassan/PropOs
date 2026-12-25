-- Tenancy contracts uploaded as files, linked to the tenancy and the apartment
ALTER TYPE "DocumentKind" ADD VALUE 'TENANCY_CONTRACT' BEFORE 'EMIRATES_ID';
ALTER TABLE "TenantDocument" ADD COLUMN "leaseId" TEXT, ADD COLUMN "unitId" TEXT;
CREATE INDEX "TenantDocument_unitId_idx" ON "TenantDocument"("unitId");
ALTER TABLE "TenantDocument" ADD CONSTRAINT "TenantDocument_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "Lease"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "TenantDocument" ADD CONSTRAINT "TenantDocument_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "Unit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
