import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, getToken, addClockSample, resetClockSamples } from './api';
import { translator } from './i18n';

const AppContext = createContext(null);
const ToastContext = createContext(() => {});

export function useApp() {
  return useContext(AppContext);
}

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }) {
  const [toast, setToast] = useState(null);
  const timer = useRef(null);
  const show = useCallback((message, type = 'info') => {
    if (!message) return;
    clearTimeout(timer.current);
    setToast({ message, type, key: Date.now() });
    timer.current = setTimeout(() => setToast(null), type === 'error' ? 4000 : 2600);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {toast && (
        <div key={toast.key} className={`toast toast-${toast.type}`} role="status" onClick={() => setToast(null)}>
          {toast.message}
        </div>
      )}
    </ToastContext.Provider>
  );
}

/** Holds the signed-in player, config, translator and the shared Socket.IO connection. */
export function AppProvider({ initialMe, config, children }) {
  const [me, setMe] = useState(initialMe);
  const [socket, setSocket] = useState(null);
  const language = (me && me.user.language) || 'am';
  const t = useMemo(() => translator(language), [language]);

  const refreshMe = useCallback(async () => {
    const data = await api.get('/api/me');
    setMe(data);
    return data;
  }, []);

  const setBalance = useCallback(({ mainCents, bonusCents }) => {
    setMe(prev => (prev ? { ...prev, user: { ...prev.user, mainCents, bonusCents } } : prev));
  }, []);

  const updateUser = useCallback(user => setMe(prev => (prev ? { ...prev, user } : prev)), []);

  // Shown as "Reconnecting…" when the live connection has been down for a moment.
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const s = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'] });
    let connectedBefore = false;
    let offlineTimer = null;
    s.on('balance', setBalance);
    // Measure the offset from the server clock over the live connection (a few pings, keep the fastest),
    // so every phone shows each called number at the same moment. Again on every reconnect and every 2 minutes.
    const measureClock = async () => {
      resetClockSamples();
      for (let i = 0; i < 5 && s.connected; i++) {
        const sentAt = Date.now();
        const reply = await new Promise(resolve => s.timeout(3000).emit('clock', {}, (err, data) => resolve(err ? null : data)));
        if (reply) addClockSample(reply.now, sentAt, Date.now());
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    };
    const clockTimer = setInterval(() => { if (s.connected) measureClock(); }, 120000);
    s.on('connect', () => {
      measureClock();
      clearTimeout(offlineTimer);
      setOffline(false);
      // Anything may have changed while we were away (a refund after a restart, an approved deposit).
      if (connectedBefore) refreshMe().catch(() => {});
      connectedBefore = true;
    });
    s.on('disconnect', () => {
      clearTimeout(offlineTimer);
      offlineTimer = setTimeout(() => setOffline(true), 2000);
    });
    setSocket(s);
    // Telegram keeps the mini app alive in the background: refresh when the player comes back to it.
    const onVisible = () => { if (document.visibilityState === 'visible') refreshMe().catch(() => {}); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(offlineTimer);
      clearInterval(clockTimer);
      document.removeEventListener('visibilitychange', onVisible);
      s.off('balance', setBalance);
      s.disconnect();
    };
  }, [setBalance, refreshMe]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const value = useMemo(
    () => ({ me, config, t, socket, refreshMe, updateUser, setBalance, language, offline }),
    [me, config, t, socket, refreshMe, updateUser, setBalance, language, offline]
  );
  return (
    <AppContext.Provider value={value}>
      {offline && <div className="offline-banner" role="status">{t('common.offline')}</div>}
      {children}
    </AppContext.Provider>
  );
}

/** Emits with an ack and resolves with the server's reply (never rejects). */
export function emitAck(socket, event, payload, timeoutMs = 8000) {
  return new Promise(resolve => {
    if (!socket || !socket.connected) return resolve({ ok: false, code: 'NOT_CONNECTED', error: 'Not connected.' });
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; resolve({ ok: false, code: 'SLOW', error: 'Connection is slow. Please try again.' }); }
    }, timeoutMs);
    socket.emit(event, payload, reply => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(reply || { ok: false, code: 'NO_REPLY', error: 'No reply.' });
    });
  });
}
