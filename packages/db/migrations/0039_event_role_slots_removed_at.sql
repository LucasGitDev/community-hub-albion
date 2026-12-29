DROP INDEX "event_role_slots_event_name_idx";--> statement-breakpoint
ALTER TABLE "event_role_slots" ADD COLUMN "removed_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "event_role_slots_event_name_idx" ON "event_role_slots" USING btree ("event_id","name") WHERE "event_role_slots"."removed_at" is null;