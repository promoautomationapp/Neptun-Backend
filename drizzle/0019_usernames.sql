ALTER TABLE users ADD COLUMN username text;
ALTER TABLE users ADD CONSTRAINT users_username_unique UNIQUE (username);
ALTER TABLE users ADD CONSTRAINT users_username_format_check
  CHECK (username COLLATE "C" ~ '^[a-z0-9][a-z0-9._-]{2,31}$');

-- Give each distinct email-derived name its unsuffixed form before assigning
-- suffixed names to conflicts. The index also guards against truncated collisions.
DO $$
DECLARE
  account record;
  candidate text;
  suffix text;
  ordinal bigint;
BEGIN
  FOR account IN
    WITH cleaned AS (
      SELECT id, email, regexp_replace(
        regexp_replace(lower(split_part(email, '@', 1) COLLATE "C"), '[^a-z0-9._-]+', '-', 'g'),
        '^[._-]+', ''
      ) AS local_name
      FROM users
    ), candidates AS (
      SELECT id, email, CASE
        WHEN local_name = '' THEN 'user'
        WHEN length(local_name) < 3 THEN local_name || '-user'
        ELSE left(local_name, 32)
      END AS base
      FROM cleaned
    ), ranked AS (
      SELECT id, base, row_number() OVER (
        PARTITION BY base ORDER BY email COLLATE "C", id
      ) AS position
      FROM candidates
    )
    SELECT id, base, position FROM ranked ORDER BY position, base COLLATE "C", id
  LOOP
    candidate := account.base;
    ordinal := account.position;
    WHILE EXISTS (SELECT FROM users WHERE username = candidate) LOOP
      suffix := '-' || ordinal;
      candidate := left(account.base, 32 - length(suffix)) || suffix;
      ordinal := ordinal + 1;
    END LOOP;
    UPDATE users SET username = candidate WHERE id = account.id;
  END LOOP;
END $$;
