-- Cash the owner enters so the forecast can project the balance month by month
ALTER TABLE "Org" ADD COLUMN "cashOnHand" DOUBLE PRECISION;
ALTER TABLE "Org" ADD COLUMN "cashOnHandAt" TIMESTAMP(3);
