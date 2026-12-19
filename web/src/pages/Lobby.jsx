import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, serverNow, syncClock } from '../api';
import { useApp } from '../store';
import { errorText } from '../i18n';
import { birr, clock } from '../format';
import { useNow } from '../hooks';
import Modal from '../components/Modal';
import WalletPill from '../components/WalletPill';
import Logo from '../components/Logo';
import { Ball } from '../components/CallWheel';
import { IconArrow, IconHelp, IconTrophy, IconUsers } from '../components/Icons';

const RULES_KEY = 'bingo_rules_seen_v1';
const WELCOME_KEY = 'bingo_welcome_seen_v1';

export default function Lobby() {
  const { t, me, config } = useApp();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState(null);
  const [error, setError] = useState('');
  const [welcome, setWelcome] = useState(() => !localStorage.getItem(WELCOME_KEY));
  const [showRules, setShowRules] = useState(() => !localStorage.getItem(RULES_KEY));
  const now = useNow(500);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const data = await api.get('/api/rooms');
        if (!alive) return;
        syncClock(data.now);
        setRooms(data.rooms);
        setError('');
      } catch (e) {
        if (alive) setError(errorText(t, e));
      }
    };
    load();
    const id = setInterval(load, 3000);
    return () => { alive = false; clearInterval(id); };
  }, []);

  const total = me.user.mainCents + me.user.bonusCents;
  const visible = (rooms || []).filter(r => r.enabled);

  if (welcome) {
    return <Welcome t={t} brand={config.brandName} onPlay={() => { localStorage.setItem(WELCOME_KEY, '1'); setWelcome(false); }} />;
  }

  return (
    <div className="lobby">
      <header className="top-bar">
        <Brand name={config.brandName} />
        <WalletPill />
      </header>

      <div className="lobby-head">
        <div>
          <h1>{t('lobby.title')}</h1>
          <p className="muted small">{t('lobby.subtitle')}</p>
        </div>
        <button className="icon-btn" onClick={() => setShowRules(true)} aria-label={t('lobby.rulesTitle')}><IconHelp /></button>
      </div>

      {error && <p className="error-text">{error}</p>}
      {!rooms && !error && <div className="spinner" />}
      {rooms && !visible.length && <p className="empty">{t('lobby.noRooms')}</p>}

      <div className="room-list">
        {visible.map((room, index) => {
          const remaining = room.selectingEndsAt ? room.selectingEndsAt - serverNow() : 0;
          let status;
          if (room.status === 'selecting' && remaining > 0) status = { cls: 'open', text: t('lobby.selecting', { time: clock(remaining) }) };
          else if (room.status === 'playing') status = { cls: 'live', text: t('lobby.playing', { n: room.calledCount }) };
          else status = { cls: 'wait', text: t('lobby.waiting') };
          return (
            <button key={room.roomId} className={`room-card status-${status.cls}`} onClick={() => navigate(`/room/${room.roomId}`)} data-now={now}>
              <div className={`room-stake tile-${index % 5}`}>
                <span className="stake-value">{birr(room.stakeCents)}</span>
                <span className="stake-unit">{t('common.etb', { amount: '' }).trim()}</span>
              </div>
              <div className="room-info">
                <div className="room-name-row">
                  <span className="room-name">{room.name}</span>
                  <span className={`badge mode-${room.mode}`}>{t(room.mode === 'strict' ? 'lobby.strict' : 'lobby.easy')}</span>
                </div>
                <div className={`room-status ${status.cls}`}>
                  {status.cls === 'live' && <span className="live-dot" />}
                  {status.text}
                </div>
                <div className="room-meta">
                  <span><IconUsers /> {room.playerCount}</span>
                  <span><IconTrophy /> {t('lobby.prize')}: <strong>{birr(room.prizeCents)}</strong></span>
                </div>
              </div>
              <span className="room-enter" aria-label={t('lobby.enter')}><IconArrow /></span>
            </button>
          );
        })}
      </div>

      {total === 0 && (
        <Link to="/wallet/deposit" className="btn btn-primary btn-block deposit-cta">{t('lobby.deposit')}</Link>
      )}

      {showRules && (
        <Modal title={t('lobby.rulesTitle')} onClose={() => { localStorage.setItem(RULES_KEY, '1'); setShowRules(false); }}>
          <ul className="rules">
            {['lobby.rule1', 'lobby.rule2', 'lobby.rule3', 'lobby.rule4', 'lobby.rule5', 'lobby.rule6'].map(k => <li key={k}>{t(k)}</li>)}
          </ul>
          <button className="btn btn-primary btn-block" onClick={() => { localStorage.setItem(RULES_KEY, '1'); setShowRules(false); }}>
            {t('lobby.gotIt')}
          </button>
        </Modal>
      )}
    </div>
  );
}

/** First-open screen: brand, a cluster of bingo balls and one "Play now" button. */
function Welcome({ t, brand, onPlay }) {
  return (
    <div className="welcome">
      <div className="welcome-brand"><Brand name={brand} size={46} /></div>
      <div className="welcome-art" aria-hidden="true">
        <span className="glow" />
        <div className="float f1"><Ball number={7} size="xl" /></div>
        <div className="float f2"><Ball number={52} size="lg" /></div>
        <div className="float f3"><Ball number={34} size="md" /></div>
        <div className="float f4 blur"><Ball number={71} size="lg" /></div>
        <div className="float f5 blur"><Ball number={23} size="md" /></div>
      </div>
      <div className="welcome-copy">
        <h1>{t('welcome.title')}</h1>
        <p>{t('welcome.body')}</p>
      </div>
      <button className="btn btn-primary btn-block welcome-play" onClick={onPlay}>{t('welcome.play')}</button>
    </div>
  );
}

/** Logo plus the brand name, with a small "BINGO" tag when the name doesn't already say it. */
export function Brand({ name, size = 40 }) {
  const showTag = !/bingo/i.test(name || '');
  return (
    <div className="brand">
      <Logo size={size} />
      <span className="brand-text">
        <span className="brand-name">{name}</span>
        {showTag && <small>Bingo</small>}
      </span>
    </div>
  );
}
