-- TASK-052.02 (PF4): quem é caller ou staff recebe, por pessoa, exatamente o conjunto que o papel já dava.
-- Os nomes são escritos aqui de propósito (não lidos do código): a migration tem que dar o mesmo resultado
-- para sempre, mesmo que o catálogo mude depois. Nada é apagado: as linhas de user_roles continuam como marca.
-- Quem tem os dois papéis recebe a união, uma linha por capacidade, com quem concedeu e quando a mais antiga.
INSERT INTO "user_capabilities" ("user_id", "capability", "granted_by", "granted_at")
SELECT DISTINCT ON (g."user_id", g."capability") g."user_id", g."capability", g."granted_by", g."granted_at"
FROM (
  SELECT ur."user_id", c."capability", ur."granted_by", ur."granted_at"
  FROM "user_roles" ur
  CROSS JOIN (VALUES ('events:run'), ('splits:paid-in-game')) AS c("capability")
  WHERE ur."role" = 'caller'
  UNION ALL
  SELECT ur."user_id", c."capability", ur."granted_by", ur."granted_at"
  FROM "user_roles" ur
  CROSS JOIN (VALUES
    ('events:manage'),
    ('templates:manage'),
    ('splits:manage'),
    ('splits:paid-in-game'),
    ('wallets:view'),
    ('withdrawals:approve'),
    ('withdrawals:reject'),
    ('withdrawals:pay'),
    ('withdrawals:open'),
    ('requests:review'),
    ('members:view'),
    ('members:edit'),
    ('bans:manage'),
    ('blacklist:manage'),
    ('shop:manage'),
    ('shop:fulfill'),
    ('referrals:view'),
    ('referrals:reverse')
  ) AS c("capability")
  WHERE ur."role" = 'staff'
) g
ORDER BY g."user_id", g."capability", g."granted_at"
ON CONFLICT ("user_id", "capability") DO NOTHING;
