import { Suspense, lazy, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ApiError, api, publicApi, setToken } from './api';
import { AppProvider, ToastProvider, useApp, useToast } from './store';
import { birr } from './format';
import { inTelegram, requestContact, tg } from './telegram';
import { errorText, translator } from './i18n';
import BottomNav from './components/BottomNav';
import Lobby from './pages/Lobby';
import Room from './pages/Room';
import Wallet from './pages/Wallet';
import History from './pages/History';
import Profile from './pages/Profile';
import Verify from './pages/Verify';
import Logo from './components/Logo';

// The owner dashboard is downloaded only when someone opens it, so players' phones load less.
const Admin = lazy(() => import('./admin/Admin'));

export default function App() {
  const location = useLocation();
  return (
    <ToastProvider>
      {location.pathname.startsWith('/admin')
        ? <Suspense fallback={<div className="splash" />}><Admin /></Suspense>
        : <PlayerGate />}
    </ToastProvider>
  );
}

function guessLanguage() {
  const code = (tg && tg.initDataUnsafe && tg.initDataUnsafe.user && tg.initDataUnsafe.user.language_code) || navigator.language || 'am';
  return code.startsWith('en') ? 'en' : code.startsWith('om') ? 'om' : 'am';
}

/** Signs the player in, then makes sure they have shared a phone number. */
function PlayerGate() {
  const [phase, setPhase] = useState('loading'); // loading | language | phone | ready | banned | outside | error
  const [me, setMe] = useState(null);
  const [config, setConfig] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [bonusJustPaid, setBonusJustPaid] = useState(0);
  const t = translator((me && me.user.language) || guessLanguage());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setPhase('loading');
        const cfg = await api.get('/api/config');
        if (cancelled) return;
        setConfig(cfg);
        if (cfg.brandName) document.title = cfg.brandName;
        const dev = new URLSearchParams(window.location.search).get('dev');
        if (inTelegram) {
          const { token } = await publicApi.post('/api/auth/telegram', { initData: tg.initData });
          setToken(token);
        } else if (dev) {
          const { token } = await publicApi.post('/api/auth/dev', {
            telegramId: Number(dev), firstName: `Player ${dev}`, phone: `09110000${dev}`.slice(0, 10)
          });
          setToken(token);
        } else if (!sessionStorage.getItem('bingo_token')) {
          setPhase('outside');
          return;
        }
        const data = await api.get('/api/me');
        if (cancelled) return;
        setMe(data);
        setPhase(!data.user.languageChosen ? 'language' : data.user.phone ? 'ready' : 'phone');
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'BANNED') setPhase('banned');
        else if (e instanceof ApiError && e.status === 401 && !inTelegram) { setToken(null); setPhase('outside'); }
        else { setError(errorText(t, e)); setPhase('error'); }
      }
    })();
    return () => { cancelled = true; };
  }, [attempt]);

  // Waiting for the phone number to arrive through the bot.
  useEffect(() => {
    if (phase !== 'phone') return undefined;
    const id = setInterval(async () => {
      try {
        const data = await api.get('/api/me');
        if (data.user.phone) {
          const bonus = (config && config.welcomeBonusCents) || 0;
          if (bonus > 0 && data.user.bonusCents >= bonus) setBonusJustPaid(bonus);
          setMe(data);
          setPhase('ready');
        }
      } catch { /* keep polling */ }
    }, 2000);
    return () => clearInterval(id);
  }, [phase, config]);

  const chooseLanguage = async language => {
    const { user } = await api.patch('/api/me', { language });
    setMe(current => ({ ...current, user }));
    setPhase(user.phone ? 'ready' : 'phone');
  };

  if (phase === 'ready') {
    return (
      <AppProvider initialMe={me} config={config}>
        <PlayerApp bonusJustPaid={bonusJustPaid} />
      </AppProvider>
    );
  }
  return (
    <div className="gate">
      <Logo size={92} />
      <h1 className="gate-title">{(config && config.brandName) || 'Home'}</h1>
      {phase === 'loading' && <><div className="spinner" /><p className="muted">{t('gate.connecting')}</p></>}
      {phase === 'outside' && <p className="muted">{t('gate.openFromTelegram')}</p>}
      {phase === 'banned' && <p className="error-text">{t('gate.banned')}</p>}
      {phase === 'error' && (
        <>
          <p className="error-text">{error || t('gate.error')}</p>
          <button className="btn btn-primary" onClick={() => setAttempt(a => a + 1)}>{t('common.retry')}</button>
        </>
      )}
      {phase === 'language' && <LanguagePick onPick={chooseLanguage} />}
      {phase === 'phone' && <PhoneRequest t={t} bonusCents={(config && config.welcomeBonusCents) || 0} />}
    </div>
  );
}

const LANGUAGES = [
  { code: 'am', label: 'አማርኛ' },
  { code: 'en', label: 'English' },
  { code: 'om', label: 'Afaan Oromoo' }
];

/** First screen for a new player: the question is in all three languages, since we don't know theirs yet. */
function LanguagePick({ onPick }) {
  const [busy, setBusy] = useState(null);
  const [failed, setFailed] = useState(false);
  const pick = async code => {
    setBusy(code);
    setFailed(false);
    try { await onPick(code); } catch { setFailed(true); setBusy(null); }
  };
  return (
    <div className="card phone-card language-card">
      <h2>🌐 ቋንቋ ይምረጡ</h2>
      <p className="muted">Choose your language · Afaan filadhaa</p>
      {LANGUAGES.map(l => (
        <button key={l.code} className="btn btn-primary btn-block" disabled={Boolean(busy)} onClick={() => pick(l.code)}>
          {busy === l.code ? '…' : l.label}
        </button>
      ))}
      {failed && <p className="error-text small">{translator('am')('gate.error')} · {translator('en')('gate.error')}</p>}
    </div>
  );
}

function PhoneRequest({ t, bonusCents }) {
  const [asked, setAsked] = useState(false);
  return (
    <div className="card phone-card">
      <h2>{t('gate.phoneTitle')}</h2>
      {bonusCents > 0 && <p className="welcome-bonus">{t('gate.phoneBonus', { amount: birr(bonusCents) })}</p>}
      <p className="muted">{t('gate.phoneBody')}</p>
      <button className="btn btn-primary btn-block" onClick={async () => { setAsked(true); await requestContact(); }}>
        {t('gate.phoneButton')}
      </button>
      {asked && <p className="muted small">{t('gate.phoneWaiting')}</p>}
    </div>
  );
}

function useTelegramBackButton() {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (!tg || !tg.BackButton) return undefined;
    const root = ['/', '/history', '/wallet', '/profile'].includes(location.pathname);
    const back = () => navigate(-1);
    if (root) tg.BackButton.hide();
    else { tg.BackButton.show(); tg.BackButton.onClick(back); }
    return () => { try { tg.BackButton.offClick(back); } catch { /* old client */ } };
  }, [location.pathname, navigate]);
}

function PlayerApp({ bonusJustPaid = 0 }) {
  useTelegramBackButton();
  const { me, t } = useApp();
  const toast = useToast();
  useEffect(() => {
    if (bonusJustPaid > 0) toast(t('gate.bonusAdded', { amount: birr(bonusJustPaid) }), 'success');
  }, [bonusJustPaid]);
  const location = useLocation();
  const inRoom = location.pathname.startsWith('/room/');
  if (me.user.banned) return <div className="gate"><p className="error-text">{translator(me.user.language)('gate.banned')}</p></div>;
  return (
    <div className={`app ${inRoom ? 'app-room' : ''}`}>
      <main className="page">
        <Routes>
          <Route path="/" element={<Lobby />} />
          <Route path="/room/:roomId" element={<Room />} />
          <Route path="/wallet" element={<Wallet />} />
          <Route path="/wallet/:tab" element={<Wallet />} />
          <Route path="/history" element={<History />} />
          <Route path="/profile" element={<Profile />} />
          <Route path="/invite" element={<Navigate to="/profile" replace />} />
          <Route path="/verify/:roundId" element={<Verify />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <BottomNav />
    </div>
  );
}
