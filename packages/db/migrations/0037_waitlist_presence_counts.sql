ALTER TABLE "events" ADD COLUMN "waitlist_presence_counts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- ME9 (TASK-115): evento já finalizado antes desta versão mantém a regra antiga, em que quem ficou na
-- espera contava a presença medida. Sem isto, rascunho e recibo de Buffunfa já criados mudariam de valor.
UPDATE "events" SET "waitlist_presence_counts" = true WHERE "finished_at" IS NOT NULL;
