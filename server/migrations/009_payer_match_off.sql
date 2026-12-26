-- The owner asked for deposits paid from another Telebirr number to be approved at once, like payments
-- from the player's own number. The admin alert still names the paying number; Settings can turn the check
-- back on.
UPDATE settings SET value = 'false'::jsonb WHERE key = 'smsRequirePayerMatch';
