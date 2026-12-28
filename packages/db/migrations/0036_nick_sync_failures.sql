CREATE TYPE "public"."nick_sync_action" AS ENUM('nickname', 'member_role');--> statement-breakpoint
CREATE TYPE "public"."nick_sync_reason" AS ENUM('bot_permission', 'guild_owner', 'not_in_guild', 'timeout', 'other');--> statement-breakpoint
CREATE TABLE "nick_sync_failures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"action" "nick_sync_action" NOT NULL,
	"reason" "nick_sync_reason" NOT NULL,
	"attempts" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nick_sync_failures_attempts_positive" CHECK ("nick_sync_failures"."attempts" >= 1)
);
--> statement-breakpoint
ALTER TABLE "nick_sync_failures" ADD CONSTRAINT "nick_sync_failures_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nick_sync_failures" ADD CONSTRAINT "nick_sync_failures_request_id_nick_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."nick_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "nick_sync_failures_user_action_uniq" ON "nick_sync_failures" USING btree ("user_id","action");