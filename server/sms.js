'use strict';

/**
 * Reads amount and transaction ID out of a Telebirr "money received" SMS.
 * The patterns live in settings so an admin can adjust them if Telebirr changes its wording.
 */
function parseTelebirrSms(text, settings) {
  const body = String(text || '');
  const amountMatch = body.match(new RegExp(settings.smsAmountPattern, 'i'));
  const txnMatch = body.match(new RegExp(settings.smsTxnPattern, 'i'));
  const received = new RegExp(settings.smsReceivedPattern, 'i').test(body);
  const amountCents = amountMatch ? toCents(amountMatch[1]) : null;
  const payerMatch = settings.smsPayerPattern ? body.match(new RegExp(settings.smsPayerPattern, 'i')) : null;
  return {
    received,
    amountCents,
    txnId: txnMatch ? txnMatch[1].toUpperCase() : null,
    payerDigits: payerMatch ? payerMatch[1] : null
  };
}

/** Pulls a transaction ID out of whatever the player pasted: a bare ID or a whole SMS. */
function extractTxnId(text, settings) {
  const value = String(text || '').trim();
  // Telebirr transaction IDs mix letters and digits (e.g. DLL4ULZXI2); all digits is a phone number.
  if (/^(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{8,14}$/.test(value)) return value.toUpperCase();
  const match = value.match(new RegExp(settings.smsTxnPattern, 'i'));
  if (match) return match[1].toUpperCase();
  // Fall back to the first token that looks like a Telebirr reference (letters and digits mixed).
  const token = value.toUpperCase().match(/\b(?=[A-Z0-9]*[A-Z])(?=[A-Z0-9]*[0-9])[A-Z0-9]{8,14}\b/);
  return token ? token[0] : null;
}

function toCents(value) {
  const number = Number(String(value).replace(/,/g, ''));
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.round(number * 100);
}

module.exports = { parseTelebirrSms, extractTxnId, toCents };
