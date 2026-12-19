// Telegram's in-app browsers block audio until the user taps once. We unlock a single <audio>
// element on the first tap and reuse it for every call, which keeps working on iOS.

const SOUND_KEY = 'bingo_sound';
let player = null;
let effects = null;
let unlocked = false;

export const VOICES = ['A', 'AF', 'O', 'T', 'TG'];

export function soundEnabled() {
  return localStorage.getItem(SOUND_KEY) !== 'off';
}

export function setSoundEnabled(on) {
  localStorage.setItem(SOUND_KEY, on ? 'on' : 'off');
}

function ensure() {
  if (!player) {
    player = new Audio();
    player.preload = 'auto';
    effects = new Audio();
    effects.preload = 'auto';
  }
}

export function unlockAudio() {
  if (unlocked) return;
  ensure();
  unlocked = true;
  for (const el of [player, effects]) {
    el.src = '/audio/bip.mp3';
    el.volume = 0;
    el.play().then(() => { el.pause(); el.volume = 1; }).catch(() => { el.volume = 1; });
  }
}

export function numberUrl(voice, n) {
  const v = VOICES.includes(voice) ? voice : 'A';
  const prefix = v === 'O' && n >= 61 ? 'o' : v;
  return `/audio/${prefix}${n}.mp3`;
}

export function playNumber(voice, n) {
  if (!soundEnabled()) return;
  ensure();
  player.src = numberUrl(voice, n);
  player.volume = 1;
  player.play().catch(() => {});
}

export function playEffect(name) {
  if (!soundEnabled()) return;
  ensure();
  effects.src = `/audio/${name}.mp3`;
  effects.volume = 1;
  effects.play().catch(() => {});
}
