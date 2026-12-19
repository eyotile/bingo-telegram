-- All money columns are BIGINT santim (1 birr = 100 santim).

CREATE TABLE users (
  id               BIGSERIAL PRIMARY KEY,
  telegram_id      BIGINT UNIQUE NOT NULL,
  first_name       TEXT NOT NULL DEFAULT '',
  last_name        TEXT NOT NULL DEFAULT '',
  username         TEXT,
  phone            TEXT,
  language         TEXT NOT NULL DEFAULT 'am',
  ref_code         TEXT UNIQUE NOT NULL,
  referred_by      BIGINT REFERENCES users(id),
  is_agent         BOOLEAN NOT NULL DEFAULT false,
  agent_rate_pct   NUMERIC(5,2) NOT NULL DEFAULT 0,
  main_cents       BIGINT NOT NULL DEFAULT 0 CHECK (main_cents >= 0),
  bonus_cents      BIGINT NOT NULL DEFAULT 0 CHECK (bonus_cents >= 0),
  banned           BOOLEAN NOT NULL DEFAULT false,
  voice            TEXT NOT NULL DEFAULT 'A',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX users_referred_by_idx ON users(referred_by);

-- Every balance change, append-only. balance_after makes audits easy.
CREATE TABLE ledger (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  wallet         TEXT NOT NULL CHECK (wallet IN ('main', 'bonus')),
  amount_cents   BIGINT NOT NULL,
  balance_after  BIGINT NOT NULL,
  kind           TEXT NOT NULL,
  ref_type       TEXT,
  ref_id         BIGINT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ledger_user_idx ON ledger(user_id, id DESC);
CREATE INDEX ledger_kind_idx ON ledger(kind, created_at);

CREATE TABLE rooms (
  id                  SERIAL PRIMARY KEY,
  name                TEXT NOT NULL,
  stake_cents         BIGINT NOT NULL CHECK (stake_cents > 0),
  mode                TEXT NOT NULL DEFAULT 'easy' CHECK (mode IN ('easy', 'strict')),
  patterns            JSONB NOT NULL DEFAULT '{"rows":true,"columns":true,"diagonals":true,"corners":false}',
  selection_seconds   INT NOT NULL DEFAULT 45,
  call_interval_ms    INT NOT NULL DEFAULT 4000,
  declaration_ms      INT NOT NULL DEFAULT 2500,
  break_seconds       INT NOT NULL DEFAULT 8,
  min_players         INT NOT NULL DEFAULT 2,
  max_cards_per_user  INT NOT NULL DEFAULT 4,
  auto_required_from  INT NOT NULL DEFAULT 3,
  commission          JSONB NOT NULL DEFAULT '{"mode":"manual","manualPercent":20}',
  enabled             BOOLEAN NOT NULL DEFAULT true,
  sort_order          INT NOT NULL DEFAULT 0
);

CREATE TABLE rounds (
  id               BIGSERIAL PRIMARY KEY,
  room_id          INT NOT NULL REFERENCES rooms(id),
  status           TEXT NOT NULL CHECK (status IN ('selecting', 'playing', 'finished', 'cancelled')),
  mode             TEXT NOT NULL,
  patterns         JSONB NOT NULL,
  stake_cents      BIGINT NOT NULL,
  seed_hash        TEXT NOT NULL,
  seed             TEXT,              -- revealed only when the round ends
  called           SMALLINT[] NOT NULL DEFAULT '{}',
  card_count       INT NOT NULL DEFAULT 0,
  player_count     INT NOT NULL DEFAULT 0,
  pot_cents        BIGINT NOT NULL DEFAULT 0,
  fee_percent      NUMERIC(5,2) NOT NULL DEFAULT 0,
  fee_cents        BIGINT NOT NULL DEFAULT 0,
  prize_cents      BIGINT NOT NULL DEFAULT 0,
  cancel_reason    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at       TIMESTAMPTZ,
  ended_at         TIMESTAMPTZ
);
CREATE INDEX rounds_room_idx ON rounds(room_id, id DESC);
CREATE INDEX rounds_ended_idx ON rounds(ended_at);

CREATE TABLE bets (
  id              BIGSERIAL PRIMARY KEY,
  round_id        BIGINT NOT NULL REFERENCES rounds(id),
  user_id         BIGINT NOT NULL REFERENCES users(id),
  card_id         INT NOT NULL,
  amount_cents    BIGINT NOT NULL,
  from_bonus_cents BIGINT NOT NULL DEFAULT 0,
  auto_claim      BOOLEAN NOT NULL DEFAULT true,
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active', 'won', 'lost', 'refunded', 'disqualified')),
  win_cents       BIGINT NOT NULL DEFAULT 0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- A cartela can be held by one active bet per round; refunded (deselected) bets free it again.
CREATE UNIQUE INDEX bets_round_card_live_idx ON bets(round_id, card_id) WHERE status <> 'refunded';
CREATE INDEX bets_user_idx ON bets(user_id, id DESC);
CREATE INDEX bets_round_idx ON bets(round_id);

-- SMS received by the house Telebirr phone, forwarded by an SMS-forwarder app.
CREATE TABLE incoming_sms (
  id                 BIGSERIAL PRIMARY KEY,
  sender             TEXT NOT NULL,
  body               TEXT NOT NULL,
  txn_id             TEXT UNIQUE,
  amount_cents       BIGINT,
  matched_deposit_id BIGINT,
  received_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE deposits (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  method         TEXT NOT NULL DEFAULT 'telebirr',
  claimed_cents  BIGINT NOT NULL,
  amount_cents   BIGINT,              -- credited amount (from the SMS or the admin)
  txn_id         TEXT UNIQUE,
  user_text      TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  source         TEXT,                -- 'sms' | 'admin'
  reviewed_by    TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at     TIMESTAMPTZ
);
CREATE INDEX deposits_status_idx ON deposits(status, id);
CREATE INDEX deposits_user_idx ON deposits(user_id, id DESC);

CREATE TABLE withdrawals (
  id             BIGSERIAL PRIMARY KEY,
  user_id        BIGINT NOT NULL REFERENCES users(id),
  amount_cents   BIGINT NOT NULL CHECK (amount_cents > 0),
  method         TEXT NOT NULL,
  account        TEXT NOT NULL,
  account_name   TEXT,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
  reviewed_by    TEXT,
  note           TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at     TIMESTAMPTZ
);
CREATE INDEX withdrawals_status_idx ON withdrawals(status, id);
CREATE INDEX withdrawals_user_idx ON withdrawals(user_id, id DESC);

CREATE TABLE settings (
  key    TEXT PRIMARY KEY,
  value  JSONB NOT NULL
);

-- Admin actions (approvals, balance adjustments, settings changes).
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  details     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO rooms (name, stake_cents, mode, patterns, sort_order) VALUES
  ('5 Birr',   500,   'easy',   '{"rows":true,"columns":true,"diagonals":true,"corners":true}', 1),
  ('10 Birr',  1000,  'easy',   '{"rows":true,"columns":true,"diagonals":true,"corners":true}', 2),
  ('20 Birr',  2000,  'strict', '{"rows":true,"columns":true,"diagonals":true,"corners":true}', 3),
  ('50 Birr',  5000,  'strict', '{"rows":true,"columns":true,"diagonals":true,"corners":true}', 4),
  ('100 Birr', 10000, 'strict', '{"rows":true,"columns":true,"diagonals":true,"corners":true}', 5);
