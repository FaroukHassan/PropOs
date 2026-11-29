-- Couples price for each room; usually AED 200 above the single price
ALTER TABLE "Space" ADD COLUMN "coupleRate" DOUBLE PRECISION;

-- Fill it for existing rooms that can take a couple (not bed spaces, not ladies-only or men-only flats)
UPDATE "Space" s SET "coupleRate" = s."monthlyRate" + 200
FROM "Unit" u
WHERE s."unitId" = u.id AND s."kind" <> 'BED' AND s."monthlyRate" > 0
  AND (u."occupancy" IS NULL OR u."occupancy" NOT IN ('LADIES', 'MEN'));
