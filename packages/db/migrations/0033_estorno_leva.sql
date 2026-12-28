ALTER TABLE "loot_splits" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "loot_splits" ADD COLUMN "reversed_by" uuid;--> statement-breakpoint
ALTER TABLE "loot_splits" ADD COLUMN "reversal_reason" text;--> statement-breakpoint
ALTER TABLE "loot_splits" ADD CONSTRAINT "loot_splits_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loot_splits" ADD CONSTRAINT "loot_splits_reversal_consistent" CHECK (("loot_splits"."reversed_at" is null and "loot_splits"."reversed_by" is null and "loot_splits"."reversal_reason" is null) or ("loot_splits"."status" = 'confirmed' and "loot_splits"."reversed_at" is not null and "loot_splits"."reversal_reason" is not null and length(btrim("loot_splits"."reversal_reason")) > 0));--> statement-breakpoint
-- Estorno da leva (TASK-098): o único UPDATE permitido num split confirmado é marcá-lo como estornado, uma
-- vez só, e só nas três colunas de estorno. Qualquer outra mudança continua recusada, como antes.
CREATE OR REPLACE FUNCTION "loot_splits_confirmed_immutable"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF TG_OP = 'UPDATE' AND OLD."reversed_at" IS NULL THEN
		IF NEW."reversed_at" IS NOT NULL
			AND to_jsonb(NEW) - ARRAY['reversed_at', 'reversed_by', 'reversal_reason'] = to_jsonb(OLD) - ARRAY['reversed_at', 'reversed_by', 'reversal_reason'] THEN
			RETURN NEW;
		END IF;
	END IF;
	RAISE EXCEPTION 'loot split confirmado e imutavel: % proibido, corrija por estorno no ledger', TG_OP USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
-- Preenche as levas já estornadas antes desta migration (TASK-098). A marca só vale quando TODOS os créditos
-- da leva (`split_payout` e `split_fee`, sem estornos) têm um estorno apontando para eles: estorno parcial
-- nunca existiu no código antigo, e o que o estorno do débito do saque pago no jogo grava não conta, porque
-- aponta para `withdrawal`, não para `loot_split`. Data, autor e motivo vêm do último estorno da leva.
-- Autor nulo é estorno de job, e o motivo sem texto recebe uma frase que diz de onde veio.
WITH credits AS (
  SELECT e.id, e.reference_id AS split_id
  FROM ledger_entries e
  WHERE e.reference_type = 'loot_split' AND e.kind <> 'reversal'
), fully_reversed AS (
  SELECT c.split_id
  FROM credits c
  GROUP BY c.split_id
  HAVING bool_and(EXISTS (SELECT 1 FROM ledger_entries r WHERE r.reversal_of = c.id))
), last_reversal AS (
  SELECT DISTINCT ON (c.split_id) c.split_id, r.created_by, r.memo, r.created_at
  FROM credits c
  JOIN ledger_entries r ON r.reversal_of = c.id
  ORDER BY c.split_id, r.created_at DESC, r.id DESC
)
UPDATE loot_splits s
SET reversed_at = lr.created_at,
    reversed_by = lr.created_by,
    reversal_reason = COALESCE(NULLIF(btrim(lr.memo), ''), 'Estorno anterior à TASK-098, sem motivo registrado')
FROM last_reversal lr
JOIN fully_reversed fr ON fr.split_id = lr.split_id
WHERE s.id::text = lr.split_id
  AND s.status = 'confirmed'
  AND s.reversed_at IS NULL;
