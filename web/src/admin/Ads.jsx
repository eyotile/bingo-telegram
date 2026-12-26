import { useEffect, useMemo, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { dateTime } from '../format';
import Modal from '../components/Modal';
import { AdCard } from '../components/AdBanner';
import { Loading, useAdminData } from './common';
import Icon from './icons';
import { useAsk } from './ask';

const NEW_AD = { title: '', body: '', linkUrl: '', seconds: 6, roomIds: null, active: true, startsAt: null, endsAt: null, sortOrder: 0 };
const MAX_BYTES = 800 * 1024;

/** Where an ad stands right now. */
function status(ad, now = Date.now()) {
  if (!ad.active) return ['off', 'Off'];
  if (!ad.imageUrl && !ad.title && !ad.body) return ['off', 'Empty'];
  if (ad.endsAt && new Date(ad.endsAt).getTime() <= now) return ['off', 'Ended'];
  if (ad.startsAt && new Date(ad.startsAt).getTime() > now) return ['wait', 'Scheduled'];
  return ['done', 'Live'];
}

// <input type="datetime-local"> works in the phone's own time; the server keeps exact moments.
const toLocalInput = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const fromLocalInput = value => (value ? new Date(value).toISOString() : null);

const BANNER_W = 1200;
const BANNER_H = 300; // the banner bar is 4:1

/**
 * Turns any picture into the banner shape (4:1, at most 1200 × 300), cutting the edges that don't fit,
 * exactly as players will see it, and makes it light for their phones. GIFs are sent as they are, so they
 * keep moving (the bar crops them the same way when shown).
 */
async function preparePicture(file) {
  if (file.type === 'image/gif') {
    if (file.size > MAX_BYTES) throw new Error('This GIF is too big (max 800 KB). Make it shorter or smaller.');
    return file;
  }
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Use a PNG, JPG, GIF or WebP picture.');
  const bitmap = await createImageBitmap(file);
  // Largest 4:1 window in the middle of the picture.
  let sw = bitmap.width, sh = Math.round(bitmap.width / 4);
  if (sh > bitmap.height) { sh = bitmap.height; sw = Math.round(bitmap.height * 4); }
  const sx = Math.round((bitmap.width - sw) / 2), sy = Math.round((bitmap.height - sh) / 2);
  const scale = Math.min(1, BANNER_W / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const g = canvas.getContext('2d');
  g.fillStyle = '#0b0b0d';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  const encode = type => new Promise(resolve => canvas.toBlob(resolve, type, 0.85));
  let blob = await encode('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/jpeg');
  if (!blob || blob.size > MAX_BYTES) throw new Error('This picture is too big even after shrinking (max 800 KB).');
  return blob;
}

export default function AdsPanel() {
  const { data, error, reload } = useAdminData('/ads');
  const rooms = useAdminData('/rooms');
  const [editing, setEditing] = useState(null);
  const roomName = useMemo(() => new Map((rooms.data?.rooms || []).map(r => [r.id, r.name])), [rooms.data]);
  if (!data) return <Loading error={error} />;
  return (
    <div className="stack">
      <button className="btn btn-primary btn-block" onClick={() => setEditing({ ...NEW_AD })}>+ New ad</button>
      <p className="muted small">
        Ads show at the top of the screen while players pick cartelas and while they wait for the next round.
        They take turns, each for its own seconds, and never cover the cartelas. Ads are a slim bar like a banner in Telebirr. Best picture: 1200 × 300 (4:1); other shapes are cut to fit (see the preview).
      </p>
      {!data.ads.length && <div className="card muted center">No ads yet.</div>}
      <div className="card rows">
        {data.ads.map(ad => {
          const [tone, label] = status(ad);
          return (
            <button key={ad.id} className="room-line ad-line" onClick={() => setEditing(ad)}>
              <span className="ad-thumb">{ad.imageUrl ? <img src={ad.imageUrl} alt="" /> : <span>Text</span>}</span>
              <span className="ad-line-main">
                <span className="room-line-name">{ad.title || `Ad #${ad.id}`}</span>
                <span className="room-line-meta">
                  {ad.seconds}s · {ad.roomIds ? ad.roomIds.map(id => roomName.get(id) || `#${id}`).join(', ') : 'All rooms'}<br />
                  {ad.views.toLocaleString()} views · {ad.clicks.toLocaleString()} clicks
                  {ad.endsAt ? ` · until ${dateTime(ad.endsAt)}` : ''}
                </span>
              </span>
              <span className={`pill pill-${tone}`}>{label}</span>
              <Icon name="chevron" size={18} />
            </button>
          );
        })}
      </div>
      {editing && (
        <AdEditor ad={editing} rooms={rooms.data?.rooms || []} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />
      )}
    </div>
  );
}

function AdEditor({ ad, rooms, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState({ ...ad, startsAt: toLocalInput(ad.startsAt), endsAt: toLocalInput(ad.endsAt), linkUrl: ad.linkUrl || '' });
  const [picture, setPicture] = useState(null); // { blob, url } waiting to be uploaded
  const [busy, setBusy] = useState(false);
  const [ask, dialog] = useAsk();
  const set = (key, value) => setForm(f => ({ ...f, [key]: value }));
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture.url); }, [picture]);

  const pick = async e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const blob = await preparePicture(file);
      setPicture({ blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const toggleRoom = (id, on) => {
    const current = form.roomIds || [];
    const next = on ? [...current, id] : current.filter(x => x !== id);
    set('roomIds', next.length ? next : null);
  };

  const save = async e => {
    e.preventDefault();
    if (!picture && !ad.imageUrl && !form.title.trim() && !form.body.trim()) return toast('Add a picture or some text.', 'error');
    setBusy(true);
    const body = {
      title: form.title, body: form.body, linkUrl: form.linkUrl, seconds: Number(form.seconds), roomIds: form.roomIds,
      active: form.active, startsAt: fromLocalInput(form.startsAt), endsAt: fromLocalInput(form.endsAt), sortOrder: Number(form.sortOrder) || 0
    };
    try {
      const { ad: saved } = ad.id ? await adminApi.patch(`/ads/${ad.id}`, body) : await adminApi.post('/ads', body);
      if (picture) await adminApi.upload(`/ads/${saved.id}/image`, picture.blob);
      toast(ad.id ? 'Ad saved' : 'Ad created', 'success');
      onSaved();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!await ask({ title: `Delete ad #${ad.id}?`, message: 'Its view and click counts are deleted too.', okLabel: 'Delete', danger: true })) return;
    setBusy(true);
    try {
      await adminApi.delete(`/ads/${ad.id}`);
      toast('Ad deleted', 'success');
      onSaved();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(false);
    }
  };

  const preview = { ...form, imageUrl: picture ? picture.url : ad.imageUrl, linkUrl: form.linkUrl.trim() || null, seconds: Number(form.seconds) || 6 };
  return (
    <Modal title={ad.id ? `Edit ad #${ad.id}` : 'New ad'} onClose={onClose} wide>
      {dialog}
      <form className="form" onSubmit={save}>
        <div className="ad-preview">
          <span className="muted tiny">How players see it</span>
          {preview.imageUrl || preview.title || preview.body
            ? <AdCard ad={preview} label="Ad" openLabel="Open" cycleKey={`${preview.seconds}`} />
            : <div className="ad-card ad-empty muted small">Add a picture or text to see the ad here.</div>}
        </div>

        <label className="file-pick">
          <span>Picture (PNG, JPG, GIF or WebP · best 1200 × 300, a wide banner)</span>
          <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={pick} />
        </label>
        <label><span>Title (optional)</span><input value={form.title} onChange={e => set('title', e.target.value)} maxLength={60} /></label>
        <label>
          <span>Text (optional)</span>
          <textarea rows={2} value={form.body} onChange={e => set('body', e.target.value)} maxLength={200} />
          <span className="muted tiny">{form.body.length}/200</span>
        </label>
        <label>
          <span>Link (optional)</span>
          <input value={form.linkUrl} onChange={e => set('linkUrl', e.target.value)} placeholder="https://… or @telegram_channel" inputMode="url" />
          <span className="muted tiny">Players tap the ad to open it. Telegram channels and bots open inside Telegram.</span>
        </label>
        <div className="grid-2">
          <label>
            <span>Show for (seconds)</span>
            <input type="number" min={3} max={30} value={form.seconds} onChange={e => set('seconds', e.target.value)} required />
            <span className="muted tiny">3–30 · then the next ad</span>
          </label>
          <label>
            <span>Order</span>
            <input type="number" value={form.sortOrder} onChange={e => set('sortOrder', e.target.value)} />
            <span className="muted tiny">Lower shows first</span>
          </label>
          <label><span>Start (optional)</span><input type="datetime-local" value={form.startsAt} onChange={e => set('startsAt', e.target.value)} /></label>
          <label><span>End (optional)</span><input type="datetime-local" value={form.endsAt} onChange={e => set('endsAt', e.target.value)} /></label>
        </div>
        <fieldset>
          <legend>Rooms</legend>
          <div className="checks-row">
            <label className="inline"><input type="checkbox" checked={!form.roomIds} onChange={e => set('roomIds', e.target.checked ? null : [])} /> All rooms</label>
            {form.roomIds && rooms.map(r => (
              <label key={r.id} className="inline">
                <input type="checkbox" checked={form.roomIds.includes(r.id)} onChange={e => toggleRoom(r.id, e.target.checked)} /> {r.name}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="inline"><input type="checkbox" checked={form.active} onChange={e => set('active', e.target.checked)} /> Ad is on</label>

        <div className="btn-row">
          {ad.id && <button type="button" className="btn btn-danger" onClick={remove} disabled={busy}>Delete</button>}
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? '…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
