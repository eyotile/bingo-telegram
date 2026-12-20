-- The phone that forwards Telebirr SMS checks in every few minutes ("heartbeat"), so the owner hears about it
-- when the phone goes silent (off, no internet, or Android stopped the forwarder app).
CREATE TABLE sms_phone (
  id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  last_heartbeat_at TIMESTAMPTZ,
  silent_alerted BOOLEAN NOT NULL DEFAULT false
);
