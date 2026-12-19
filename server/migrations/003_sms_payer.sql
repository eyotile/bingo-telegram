-- Last digits of the payer's phone number as printed in the Telebirr SMS the house received.
-- Used to check that the player claiming a transaction ID is the one who paid.
ALTER TABLE incoming_sms ADD COLUMN IF NOT EXISTS payer_digits TEXT;
CREATE INDEX IF NOT EXISTS deposits_user_status_idx ON deposits(user_id, status);
