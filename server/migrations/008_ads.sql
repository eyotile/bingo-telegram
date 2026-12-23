-- Ads the owner shows to players while they pick cartelas and wait for a round to start.
CREATE TABLE ads (
  id          SERIAL PRIMARY KEY,
  title       TEXT NOT NULL DEFAULT '',
  body        TEXT NOT NULL DEFAULT '',
  link_url    TEXT,
  image       BYTEA,                -- kept in the database: the free server's disk is wiped on restart
  image_type  TEXT,
  seconds     SMALLINT NOT NULL DEFAULT 6 CHECK (seconds BETWEEN 3 AND 30),
  room_ids    INT[],                -- NULL = every room
  active      BOOLEAN NOT NULL DEFAULT true,
  starts_at   TIMESTAMPTZ,
  ends_at     TIMESTAMPTZ,
  sort_order  INT NOT NULL DEFAULT 0,
  views       BIGINT NOT NULL DEFAULT 0,
  clicks      BIGINT NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
