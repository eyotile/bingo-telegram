/** Santim → "1,250" or "12.50". */
export function birr(cents) {
  const value = (Number(cents) || 0) / 100;
  const whole = Number.isInteger(value);
  return value.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

export function seconds(ms) {
  return Math.max(0, Math.ceil(ms / 1000));
}

export function clock(ms) {
  const s = seconds(ms);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function dateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function date(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
