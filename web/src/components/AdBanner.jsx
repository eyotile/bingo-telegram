import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { openLink } from '../telegram';

/**
 * One ad as players see it: a slim bar of the same height on every phone, like a banner in a payment app.
 * A picture fills the bar (cropped to fit, never stretched); the title, if any, sits on it. Without a
 * picture the title and text fill the bar. Used by the player app and by the admin's preview.
 */
export function AdCard({ ad, label, openLabel, cycleKey, onOpen }) {
  const clickable = Boolean(ad.linkUrl && onOpen);
  const picture = Boolean(ad.imageUrl);
  const words = picture ? Boolean(ad.title) : Boolean(ad.title || ad.body);
  return (
    <div
      className={`ad-card ${picture ? 'has-picture' : 'text-only'} ${clickable ? 'clickable' : ''}`}
      role={clickable ? 'link' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onClick={clickable ? () => onOpen(ad) : undefined}
      onKeyDown={clickable ? e => { if (e.key === 'Enter') onOpen(ad); } : undefined}
    >
      {picture && <img className="ad-picture" src={ad.imageUrl} alt={ad.title || label} draggable="false" />}
      {(words || ad.linkUrl) && (
        <div className={`ad-over ${picture && words ? 'shade' : ''}`}>
          <div className="ad-words">
            {ad.title && <strong>{ad.title}</strong>}
            {!picture && ad.body && <span>{ad.body}</span>}
          </div>
          {ad.linkUrl && <span className="ad-open">{openLabel} ›</span>}
        </div>
      )}
      <span className="ad-tag">{label}</span>
      {cycleKey !== undefined && <div key={cycleKey} className="ad-progress" style={{ animationDuration: `${ad.seconds}s` }} />}
    </div>
  );
}

// The ad list for a room, kept for a minute so moving between screens doesn't ask again.
const cache = new Map();
function useAds(roomId) {
  const hit = cache.get(roomId);
  const [ads, setAds] = useState(hit ? hit.ads : []);
  useEffect(() => {
    const cached = cache.get(roomId);
    if (cached && Date.now() - cached.at < 60000) { setAds(cached.ads); return undefined; }
    let alive = true;
    api.get(`/api/ads?roomId=${roomId}`)
      .then(r => { cache.set(roomId, { at: Date.now(), ads: r.ads || [] }); if (alive) setAds(r.ads || []); })
      .catch(() => {});
    return () => { alive = false; };
  }, [roomId]);
  return ads;
}

/**
 * The ad space on the picking and waiting screens: the room's ads take turns, each for its own seconds.
 * It never covers the cartelas. Which ads were seen is reported once, when the screen closes.
 */
export default function AdSlot({ roomId, t }) {
  const ads = useAds(roomId);
  const [turn, setTurn] = useState(0);
  const seen = useRef(new Set());
  const ad = ads.length ? ads[turn % ads.length] : null;

  useEffect(() => {
    if (!ad) return undefined;
    seen.current.add(ad.id);
    // Load the next picture early, so the change is instant.
    const next = ads[(turn + 1) % ads.length];
    if (next && next.imageUrl) { const img = new Image(); img.src = next.imageUrl; }
    if (ads.length < 2) return undefined;
    const timer = setTimeout(() => setTurn(n => n + 1), ad.seconds * 1000);
    return () => clearTimeout(timer);
  }, [ad && ad.id, turn, ads.length]);

  useEffect(() => () => {
    const ids = [...seen.current];
    if (ids.length) api.post('/api/ads/views', { ids }).catch(() => {});
  }, []);

  if (!ad) return null;
  const open = a => {
    api.post(`/api/ads/${a.id}/click`).catch(() => {});
    openLink(a.linkUrl);
  };
  return (
    <AdCard ad={ad} label={t('ad.label')} openLabel={t('ad.open')} cycleKey={ads.length > 1 ? `${ad.id}:${turn}` : undefined} onOpen={open} />
  );
}
