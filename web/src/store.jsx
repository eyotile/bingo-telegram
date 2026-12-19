import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import { api, getToken } from './api';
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

  useEffect(() => {
    const s = io({ auth: { token: getToken() }, transports: ['websocket', 'polling'] });
    s.on('balance', setBalance);
    setSocket(s);
    return () => { s.off('balance', setBalance); s.disconnect(); };
  }, [setBalance]);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const value = useMemo(
    () => ({ me, config, t, socket, refreshMe, updateUser, setBalance, language }),
    [me, config, t, socket, refreshMe, updateUser, setBalance, language]
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Emits with an ack and resolves with the server's reply (never rejects). */
export function emitAck(socket, event, payload, timeoutMs = 8000) {
  return new Promise(resolve => {
    if (!socket) return resolve({ ok: false, error: 'Not connected.' });
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; resolve({ ok: false, error: 'Connection is slow. Please try again.' }); }
    }, timeoutMs);
    socket.emit(event, payload, reply => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(reply || { ok: false, error: 'No reply.' });
    });
  });
}
