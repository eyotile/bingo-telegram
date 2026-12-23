export const tg = typeof window !== 'undefined' && window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

/** True when we're really inside Telegram (the SDK script also loads in normal browsers). */
export const inTelegram = Boolean(tg && tg.initData);

export function initTelegram() {
  if (!tg) return;
  try {
    tg.ready();
    tg.expand();
    if (tg.setHeaderColor) tg.setHeaderColor('#170405');
    if (tg.setBackgroundColor) tg.setBackgroundColor('#120304');
    if (tg.disableVerticalSwipes) tg.disableVerticalSwipes();
  } catch { /* older clients */ }
}

export function haptic(kind = 'light') {
  try {
    if (!tg || !tg.HapticFeedback) return;
    if (kind === 'success' || kind === 'error' || kind === 'warning') tg.HapticFeedback.notificationOccurred(kind);
    else tg.HapticFeedback.impactOccurred(kind);
  } catch { /* not supported */ }
}

export function openTelegramLink(url) {
  if (inTelegram && tg.openTelegramLink && url.startsWith('https://t.me/')) tg.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}

/** Opens a link: Telegram links inside Telegram, other https links in Telegram's in-app browser. */
export function openLink(url) {
  if (url.startsWith('https://t.me/')) return openTelegramLink(url);
  if (inTelegram && tg.openLink) tg.openLink(url);
  else window.open(url, '_blank', 'noopener');
}

export function requestContact() {
  return new Promise(resolve => {
    if (!tg || !tg.requestContact) return resolve(false);
    try { tg.requestContact(ok => resolve(Boolean(ok))); } catch { resolve(false); }
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
  }
}
