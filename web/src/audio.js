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

// Number calls go through Web Audio when the phone has it: a call decoded ahead of time starts the moment
// it is asked to, where an <audio> element needs a moment to set up each new file. <audio> stays the backup.
let ctx = null;
let voiceNode = null;
const decoded = new Map(); // url -> AudioBuffer, the last few only
const decoding = new Map(); // url -> Promise
const KEEP_DECODED = 6;

function audioContext() {
  if (ctx) return ctx;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try { ctx = new Ctx(); } catch { ctx = null; }
  return ctx;
}

export function unlockAudio() {
  if (unlocked) return;
  ensure();
  unlocked = true;
  // iPhones: play calls like media, not like ringer sounds the mute switch silences.
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
  const c = audioContext();
  if (c) {
    try {
      const silent = c.createBufferSource();
      silent.buffer = c.createBuffer(1, 1, 22050);
      silent.connect(c.destination);
      silent.start(0);
      if (c.state === 'suspended') c.resume().catch(() => {});
    } catch { /* falls back to <audio> */ }
  }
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

// Calls fetched in advance (url -> in-memory blob URL), so a call never waits for a download.
const ready = new Map();
const blobs = new Map(); // url -> Blob, for Web Audio
const loading = new Set();

/** Download the 75 number calls of one voice in the background (4 at a time). */
export function preloadVoice(voice) {
  if (!soundEnabled() || typeof fetch !== 'function') return;
  const queue = [];
  for (let n = 1; n <= 75; n++) {
    const url = numberUrl(voice, n);
    if (!ready.has(url) && !loading.has(url)) { loading.add(url); queue.push(url); }
  }
  const worker = async () => {
    while (queue.length) {
      const url = queue.shift();
      try {
        const res = await fetch(url);
        if (res.ok) {
          const blob = await res.blob();
          blobs.set(url, blob);
          ready.set(url, URL.createObjectURL(blob));
        }
      } catch { /* played from the network instead */ }
      loading.delete(url);
    }
  };
  for (let i = 0; i < 4; i++) worker();
}

/** Decodes a call ahead of time (while the number waits to be shown), so it can start instantly. */
export function prepareNumber(voice, n) {
  const c = ctx; // only once the player has tapped and sound is unlocked
  if (!c || !soundEnabled()) return;
  const url = numberUrl(voice, n);
  if (decoded.has(url) || decoding.has(url)) return;
  const job = (async () => {
    const blob = blobs.get(url) || await fetch(url).then(r => (r.ok ? r.blob() : null));
    if (!blob) return;
    const data = await blob.arrayBuffer();
    const buffer = await new Promise((resolve, reject) => c.decodeAudioData(data, resolve, reject));
    decoded.set(url, buffer);
    while (decoded.size > KEEP_DECODED) decoded.delete(decoded.keys().next().value);
  })().catch(() => {}).finally(() => decoding.delete(url));
  decoding.set(url, job);
}

export function playNumber(voice, n) {
  if (!soundEnabled()) return;
  ensure();
  const url = numberUrl(voice, n);
  const buffer = decoded.get(url);
  if (buffer && ctx && ctx.state === 'running') {
    try {
      if (voiceNode) voiceNode.stop();
      player.pause();
      voiceNode = ctx.createBufferSource();
      voiceNode.buffer = buffer;
      voiceNode.connect(ctx.destination);
      voiceNode.start(0);
      return;
    } catch { /* fall through to <audio> */ }
  }
  if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  if (voiceNode) { try { voiceNode.stop(); } catch { /* already ended */ } voiceNode = null; }
  player.src = ready.get(url) || url;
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
