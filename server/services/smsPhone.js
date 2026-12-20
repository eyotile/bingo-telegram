'use strict';

const crypto = require('crypto');
const db = require('../db');
const { config } = require('../config');
const { toAdmins } = require('../notify');

// The forwarder app is set to check in every 5 minutes; after this long without one, the phone counts as silent.
const SILENT_AFTER_MS = 20 * 60 * 1000;

/**
 * The key in the heartbeat URL. It is derived from the SMS secret but is not the SMS secret: the app sends the
 * heartbeat without custom headers, so the key travels in the URL, where it may be logged. Someone who learns
 * it can only make the phone look alive; they cannot post SMS.
 */
function heartbeatKey() {
  if (!config.smsWebhookSecret) return '';
  return crypto.createHmac('sha256', config.smsWebhookSecret).update('sms-phone-heartbeat').digest('hex').slice(0, 32);
}

function heartbeatUrl() {
  const key = heartbeatKey();
  return key && config.publicUrl ? `${config.publicUrl}/api/sms/heartbeat?key=${key}` : null;
}

/** Records a check-in. If the phone had been reported silent, tells the admins it is back. */
async function recordHeartbeat() {
  const { rows: [row] } = await db.query(
    `WITH old AS (SELECT silent_alerted FROM sms_phone WHERE id = 1)
     INSERT INTO sms_phone (id, last_heartbeat_at, silent_alerted) VALUES (1, now(), false)
     ON CONFLICT (id) DO UPDATE SET last_heartbeat_at = now(), silent_alerted = false
     RETURNING (SELECT silent_alerted FROM old) AS was_silent`
  );
  if (row.was_silent) toAdmins('📱✅ The SMS phone is back online. Telebirr deposits are approved automatically again.');
}

/**
 * Tells the admins once when the phone stops checking in. The update is atomic, so with two server
 * instances (during a deploy) only one sends the alert.
 */
async function checkSilence() {
  const { rows } = await db.query(
    `UPDATE sms_phone SET silent_alerted = true
      WHERE id = 1 AND NOT silent_alerted AND last_heartbeat_at < now() - make_interval(secs => $1)
      RETURNING last_heartbeat_at`,
    [SILENT_AFTER_MS / 1000]
  );
  if (!rows.length) return false;
  const minutes = Math.round((Date.now() - rows[0].last_heartbeat_at.getTime()) / 60000);
  toAdmins(
    `📱⚠️ The SMS phone has not checked in for ${minutes} minutes.\n` +
      'Telebirr deposits now wait for approval by hand. Check the phone: power, internet, and that the forwarder app is running.'
  );
  return true;
}

/** For the dashboard: when the phone last checked in and when the last Telebirr SMS arrived. */
async function status() {
  const { rows: [r] } = await db.query(
    `SELECT (SELECT last_heartbeat_at FROM sms_phone WHERE id = 1) AS heartbeat,
            (SELECT MAX(received_at) FROM incoming_sms) AS sms`
  );
  return {
    lastHeartbeatAt: r.heartbeat ? r.heartbeat.getTime() : null,
    lastSmsAt: r.sms ? r.sms.getTime() : null,
    silentAfterMs: SILENT_AFTER_MS,
    now: Date.now()
  };
}

module.exports = { heartbeatKey, heartbeatUrl, recordHeartbeat, checkSilence, status, SILENT_AFTER_MS };
