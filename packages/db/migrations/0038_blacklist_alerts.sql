CREATE TABLE "blacklist_alerts" (
	"discord_id" text NOT NULL,
	"kind" text NOT NULL,
	"last_alert_at" timestamp with time zone NOT NULL,
	CONSTRAINT "blacklist_alerts_pkey" PRIMARY KEY("discord_id","kind"),
	CONSTRAINT "blacklist_alerts_kind_known" CHECK ("blacklist_alerts"."kind" in ('join', 'nick', 'signup'))
);
