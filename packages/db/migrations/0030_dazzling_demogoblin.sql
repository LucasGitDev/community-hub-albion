-- TASK-061: código visual do evento. A coluna nasce nula, os eventos existentes recebem código e só
-- depois entram o `not null` e o unique.
ALTER TABLE "events" ADD COLUMN "code" text;--> statement-breakpoint
-- O índice n vira o código em base mista letra(20)-número(8)-letra(20)-número(8), como em
-- `eventCodeFromIndex`. k -> (k * 7919 + 4831) mod 25600 é uma bijeção (7919 é primo e não divide
-- 25600), então não há como colidir; os códigos proibidos saem da fila antes da numeração.
DO $$
BEGIN
  -- 25600 combinações menos os 9 códigos proibidos.
  IF (SELECT count(*) FROM "events") > 25600 - 9 THEN
    RAISE EXCEPTION 'TASK-061: há mais eventos do que códigos disponíveis';
  END IF;
END $$;--> statement-breakpoint
WITH "space" AS (
  SELECT "k", (("k" * 7919 + 4831) % 25600) AS "n" FROM generate_series(0, 25599) AS "k"
), "candidates" AS (
  SELECT "k",
    substr('ACDEFGHJKMNPQRTUVWXY', "n" / 1280 + 1, 1)
      || substr('23456789', ("n" / 160) % 8 + 1, 1)
      || substr('ACDEFGHJKMNPQRTUVWXY', ("n" / 8) % 20 + 1, 1)
      || substr('23456789', "n" % 8 + 1, 1) AS "code"
  FROM "space"
), "allowed" AS (
  SELECT "code", row_number() OVER (ORDER BY "k") AS "position" FROM "candidates"
  WHERE "code" NOT IN ('C4C4', 'C4G4', 'K4C4', 'K4G4', 'K4K4', 'P3N3', 'T3T4', 'X3C4', 'X4N4')
), "numbered" AS (
  SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS "position" FROM "events"
)
UPDATE "events" SET "code" = "allowed"."code"
FROM "numbered" JOIN "allowed" USING ("position")
WHERE "events"."id" = "numbered"."id";--> statement-breakpoint
ALTER TABLE "events" ALTER COLUMN "code" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_code_unique" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_code_format" CHECK ("events"."code" ~ '^[ACDEFGHJKMNPQRTUVWXY][23456789][ACDEFGHJKMNPQRTUVWXY][23456789]$');