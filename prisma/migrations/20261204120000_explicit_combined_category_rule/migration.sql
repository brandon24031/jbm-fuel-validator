-- v2: no silent default fuel category.
-- The old "default category" (COMBINED) is replaced by an explicit rule for the
-- Combined fleet group, placed after every existing rule so it only catches the
-- leftovers it caught before. Anything no rule matches is now UNCATEGORISED and
-- blocks approval.
-- On a fresh database the categories do not exist yet; the seed creates the rule.
INSERT INTO "CategoryRule" ("id", "sortOrder", "field", "operator", "value", "categoryId")
SELECT 'CAT_COMBINED', COALESCE((SELECT MAX("sortOrder") FROM "CategoryRule"), -1) + 1, 'fleetGroup', 'equals', 'COMBINED', 'COMBINED'
WHERE EXISTS (SELECT 1 FROM "FuelCategory" WHERE "id" = 'COMBINED')
  AND NOT EXISTS (SELECT 1 FROM "CategoryRule" WHERE "id" = 'CAT_COMBINED');

DELETE FROM "Setting" WHERE "key" = 'fuelSplit';
