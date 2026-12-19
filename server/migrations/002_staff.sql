-- Staff accounts. Owners are ADMIN_TELEGRAM_IDS (and the ADMIN_PASSWORD login); staff get limited roles.
CREATE TABLE staff (
  telegram_id  BIGINT PRIMARY KEY,
  name         TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('manager', 'cashier')),
  active       BOOLEAN NOT NULL DEFAULT true,
  added_by     TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_log_actor_idx ON audit_log(actor, id DESC);
CREATE INDEX IF NOT EXISTS audit_log_action_idx ON audit_log(action, id DESC);
CREATE INDEX IF NOT EXISTS deposits_decided_idx ON deposits(status, decided_at);
CREATE INDEX IF NOT EXISTS withdrawals_decided_idx ON withdrawals(status, decided_at);
