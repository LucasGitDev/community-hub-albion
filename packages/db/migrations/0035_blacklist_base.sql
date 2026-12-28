CREATE TYPE "public"."blacklist_identifier_kind" AS ENUM('game_nick', 'common_nick', 'discord_id', 'discord_handle', 'player_id');--> statement-breakpoint
CREATE TYPE "public"."blacklist_origin" AS ENUM('manual', 'ban');--> statement-breakpoint
CREATE TABLE "blacklist_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"public_text" text,
	"internal_note" text,
	"origin" "blacklist_origin" DEFAULT 'manual' NOT NULL,
	"linked_user_id" uuid,
	"ban_episode_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_user_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"removed_at" timestamp with time zone,
	"removed_by_user_id" uuid,
	CONSTRAINT "blacklist_entries_id_active_uq" UNIQUE("id","active"),
	CONSTRAINT "blacklist_entries_active_matches_removed" CHECK ("blacklist_entries"."active" = ("blacklist_entries"."removed_at" is null)),
	CONSTRAINT "blacklist_entries_display_name_not_blank" CHECK (length(btrim("blacklist_entries"."display_name")) > 0),
	CONSTRAINT "blacklist_entries_public_text_not_blank" CHECK ("blacklist_entries"."public_text" is null or length(btrim("blacklist_entries"."public_text")) > 0),
	CONSTRAINT "blacklist_entries_internal_note_not_blank" CHECK ("blacklist_entries"."internal_note" is null or length(btrim("blacklist_entries"."internal_note")) > 0),
	CONSTRAINT "blacklist_entries_ban_origin_consistent" CHECK (("blacklist_entries"."origin" = 'ban' and "blacklist_entries"."ban_episode_at" is not null) or ("blacklist_entries"."origin" = 'manual' and "blacklist_entries"."ban_episode_at" is null))
);
--> statement-breakpoint
CREATE TABLE "blacklist_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"active" boolean NOT NULL,
	"kind" "blacklist_identifier_kind" NOT NULL,
	"value" text NOT NULL,
	"normalized_value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blacklist_identifiers_value_not_blank" CHECK (length(btrim("blacklist_identifiers"."value")) > 0 and length("blacklist_identifiers"."normalized_value") > 0)
);
--> statement-breakpoint
ALTER TABLE "blacklist_entries" ADD CONSTRAINT "blacklist_entries_linked_user_id_users_id_fk" FOREIGN KEY ("linked_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blacklist_entries" ADD CONSTRAINT "blacklist_entries_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blacklist_entries" ADD CONSTRAINT "blacklist_entries_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blacklist_entries" ADD CONSTRAINT "blacklist_entries_removed_by_user_id_users_id_fk" FOREIGN KEY ("removed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blacklist_identifiers" ADD CONSTRAINT "blacklist_identifiers_entry_fk" FOREIGN KEY ("entry_id","active") REFERENCES "public"."blacklist_entries"("id","active") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "blacklist_entries_active_idx" ON "blacklist_entries" USING btree ("active");--> statement-breakpoint
CREATE INDEX "blacklist_entries_linked_user_idx" ON "blacklist_entries" USING btree ("linked_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "blacklist_identifiers_active_kind_normalized_uq" ON "blacklist_identifiers" USING btree ("kind","normalized_value") WHERE "blacklist_identifiers"."active";--> statement-breakpoint
CREATE UNIQUE INDEX "blacklist_identifiers_entry_kind_normalized_uq" ON "blacklist_identifiers" USING btree ("entry_id","kind","normalized_value");--> statement-breakpoint
CREATE INDEX "blacklist_identifiers_normalized_idx" ON "blacklist_identifiers" USING btree ("normalized_value");--> statement-breakpoint
-- Normalização de identificador em SQL (TASK-114.01, BL4). Dá o mesmo resultado que `normalizeBlacklistIdentifier`
-- do shared: nomes = NFD sem marcas combinantes (U+0300..U+036F), minúsculo, sem espaço das pontas;
-- discord_handle = sem espaço, sem @ inicial, minúsculo; ids = só sem espaço das pontas. O espaço das pontas
-- usa a mesma lista de caracteres do `String.prototype.trim` do JavaScript. Os testes de paridade a chamam direto.
CREATE OR REPLACE FUNCTION "blacklist_normalize_identifier"(kind text, value text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
SELECT CASE
  WHEN $1 IN ('game_nick', 'common_nick') THEN
    lower(regexp_replace(regexp_replace(normalize($2, NFD), '[\u0300-\u036f]', '', 'g'),
      '^[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'))
  WHEN $1 = 'discord_handle' THEN
    lower(regexp_replace(regexp_replace($2, '^[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g'),
      '^@+', '', 'g'))
  WHEN $1 IN ('discord_id', 'player_id') THEN
    regexp_replace($2, '^[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+|[\t\n\r\f\x0b \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+$', '', 'g')
  ELSE NULL
END
$$;--> statement-breakpoint
-- Quem já está banido entra na blacklist (BL2). Uma entrada por banido, origem `ban`, motivo como nota interna,
-- texto do mural nulo. Identificador que já pertence a outra entrada ativa fica de fora (NOTICE), sem derrubar a
-- migration. Banido sem nenhum identificador livre não ganha entrada (NOTICE). A ordem é por banimento, então o
-- resultado é o mesmo em todo banco.
DO $blacklist_backfill$
DECLARE
  u record;
  c record;
  new_entry uuid;
  inserted integer;
BEGIN
  FOR u IN
    SELECT id, discord_id, discord_username, game_nick, albion_player_id, ban_reason, banned_at, banned_by
    FROM users
    WHERE banned_at IS NOT NULL
    ORDER BY banned_at, id
  LOOP
    INSERT INTO blacklist_entries (display_name, public_text, internal_note, origin, linked_user_id, ban_episode_at, created_by_user_id, created_at, updated_at)
    VALUES (
      coalesce(nullif(btrim(u.game_nick), ''), nullif(btrim(u.discord_username), ''), u.discord_id),
      NULL,
      coalesce(nullif(btrim(u.ban_reason), ''), 'Banido antes da blacklist, sem motivo registrado.'),
      'ban',
      u.id,
      u.banned_at,
      u.banned_by,
      u.banned_at,
      u.banned_at
    )
    RETURNING id INTO new_entry;

    inserted := 0;
    FOR c IN
      SELECT k.kind, k.value, blacklist_normalize_identifier(k.kind, k.value) AS normalized
      FROM (VALUES ('game_nick', u.game_nick), ('discord_id', u.discord_id), ('discord_handle', u.discord_username), ('player_id', u.albion_player_id)) AS k(kind, value)
      WHERE k.value IS NOT NULL
    LOOP
      CONTINUE WHEN c.normalized = '';
      INSERT INTO blacklist_identifiers (entry_id, active, kind, value, normalized_value)
      VALUES (new_entry, true, c.kind::blacklist_identifier_kind, c.value, c.normalized)
      ON CONFLICT (kind, normalized_value) WHERE active DO NOTHING;
      IF FOUND THEN
        inserted := inserted + 1;
      ELSE
        RAISE NOTICE 'blacklist: identificador % de um banido (usuário %) já está em outra entrada; ficou de fora', c.kind, u.id;
      END IF;
    END LOOP;

    IF inserted = 0 THEN
      DELETE FROM blacklist_entries WHERE id = new_entry;
      RAISE NOTICE 'blacklist: banido (usuário %) sem identificador livre; sem entrada', u.id;
    END IF;
  END LOOP;
END
$blacklist_backfill$;
