ALTER TABLE "withdrawals" ADD COLUMN "loot_split_id" uuid;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD COLUMN "loot_split_line_id" uuid;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD COLUMN "reversed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD COLUMN "reversed_by" uuid;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD COLUMN "reversal_reason" text;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_loot_split_id_loot_splits_id_fk" FOREIGN KEY ("loot_split_id") REFERENCES "public"."loot_splits"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_loot_split_line_id_loot_split_lines_id_fk" FOREIGN KEY ("loot_split_line_id") REFERENCES "public"."loot_split_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_reversed_by_users_id_fk" FOREIGN KEY ("reversed_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "withdrawals_loot_split_idx" ON "withdrawals" USING btree ("loot_split_id") WHERE "withdrawals"."loot_split_id" is not null;--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_split_line_needs_split" CHECK ("withdrawals"."loot_split_line_id" is null or "withdrawals"."loot_split_id" is not null);--> statement-breakpoint
ALTER TABLE "withdrawals" ADD CONSTRAINT "withdrawals_reversal_consistent" CHECK (("withdrawals"."reversed_at" is null and "withdrawals"."reversed_by" is null and "withdrawals"."reversal_reason" is null) or ("withdrawals"."status" = 'settled' and "withdrawals"."reversed_at" is not null and "withdrawals"."reversed_by" is not null and "withdrawals"."reversal_reason" is not null and length(btrim("withdrawals"."reversal_reason")) > 0));--> statement-breakpoint
-- Preenche os saques "pago no jogo" de levas confirmadas antes desta migration (TASK-097). A única
-- ligação que existia era a nota; o resto das condições (memo do débito, instante igual ao da
-- confirmação, sem abertura pela staff) impede que uma nota digitada à mão na fila entre aqui.
-- Taxa e sobra: é o saque de quem recebeu o `split_fee` da leva com o mesmo valor (um por leva); todo o
-- resto é de linha. Quando a parte do dono e a taxa têm o mesmo valor, qualquer um dos dois saques serve.
WITH legacy AS (
  SELECT w.id, w.user_id, w.amount, s.id AS split_id
  FROM withdrawals w
  JOIN ledger_entries debit ON debit.id = w.ledger_entry_id
    AND debit.kind = 'withdrawal'
    AND debit.memo = 'Sacado: pago no jogo na divisão do loot split'
  JOIN loot_splits s ON w.settlement_note = 'Pago no jogo na divisão do loot split ' || s.id::text
    AND s.confirmed_at = w.created_at
  WHERE w.status = 'settled' AND w.opened_by IS NULL AND w.loot_split_id IS NULL
), owner_cut AS (
  SELECT DISTINCT ON (l.split_id) l.id
  FROM legacy l
  JOIN ledger_entries fee ON fee.reference_type = 'loot_split' AND fee.reference_id = l.split_id::text
    AND fee.kind = 'split_fee' AND fee.user_id = l.user_id AND fee.amount = l.amount
  ORDER BY l.split_id, l.id
)
UPDATE withdrawals w
SET loot_split_id = l.split_id,
    loot_split_line_id = CASE WHEN w.id IN (SELECT id FROM owner_cut) THEN NULL ELSE (
      SELECT line.id FROM loot_split_lines line
      WHERE line.split_id = l.split_id AND line.user_id = l.user_id AND line.amount_silver = l.amount
      ORDER BY line.id LIMIT 1
    ) END
FROM legacy l
WHERE w.id = l.id;
