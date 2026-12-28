CREATE TYPE "public"."ban_role_status" AS ENUM('removed', 'not_removed');--> statement-breakpoint
CREATE TABLE "ban_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"banned_at" timestamp with time zone NOT NULL,
	"role_id" text NOT NULL,
	"role_name" text NOT NULL,
	"status" "ban_role_status" DEFAULT 'not_removed' NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ban_roles_reason_matches_status" CHECK (("ban_roles"."status" = 'removed' and "ban_roles"."reason" is null) or ("ban_roles"."status" = 'not_removed' and "ban_roles"."reason" is not null and length(btrim("ban_roles"."reason")) > 0))
);
--> statement-breakpoint
ALTER TABLE "ban_roles" ADD CONSTRAINT "ban_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ban_roles_ban_role_uniq" ON "ban_roles" USING btree ("user_id","banned_at","role_id");