-- New players pick their language before anything else. Players who joined earlier keep theirs.
ALTER TABLE users ADD COLUMN IF NOT EXISTS language_chosen BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE users ALTER COLUMN language_chosen SET DEFAULT false;
-- The welcome bonus is paid once per phone number.
CREATE INDEX IF NOT EXISTS users_phone_idx ON users(phone);
