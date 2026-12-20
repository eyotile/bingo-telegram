-- One-time: accounts made before the new onboarding went live (2026-12-20 07:11 UTC) that never played,
-- deposited or withdrew go through it again: choose a language, share the phone, get the welcome bonus.
-- On a fresh database there are no such accounts, so this does nothing.
UPDATE users u
   SET language_chosen = false, phone = NULL
 WHERE u.created_at < TIMESTAMPTZ '2026-12-20 07:11:00+00'
   AND NOT EXISTS (SELECT 1 FROM bets b WHERE b.user_id = u.id)
   AND NOT EXISTS (SELECT 1 FROM deposits d WHERE d.user_id = u.id)
   AND NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.user_id = u.id)
   AND NOT EXISTS (SELECT 1 FROM ledger l WHERE l.user_id = u.id AND l.kind = 'welcome_bonus');
