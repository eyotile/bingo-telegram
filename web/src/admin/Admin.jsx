import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { adminApi, getAdminToken, publicApi, setAdminToken } from '../api';
import { inTelegram, tg } from '../telegram';
import Dashboard from './Dashboard';
import { DepositsPanel, WithdrawalsPanel } from './Payments';
import UsersPanel from './Users';
import RoomsPanel from './Rooms';
import RoundsPanel from './Rounds';
import { BroadcastPanel, SettingsPanel } from './Settings';

const TABS = [
  ['dashboard', 'Dashboard', Dashboard],
  ['deposits', 'Deposits', DepositsPanel],
  ['withdrawals', 'Withdrawals', WithdrawalsPanel],
  ['users', 'Users', UsersPanel],
  ['rooms', 'Rooms', RoomsPanel],
  ['rounds', 'Rounds', RoundsPanel],
  ['settings', 'Settings', SettingsPanel],
  ['broadcast', 'Broadcast', BroadcastPanel]
];

export default function Admin() {
  const [token, setToken] = useState(getAdminToken());
  const [checking, setChecking] = useState(Boolean(!token && inTelegram));

  // Inside Telegram, admins listed in ADMIN_TELEGRAM_IDS are signed in from their initData.
  useEffect(() => {
    if (token || !inTelegram) return;
    publicApi.post('/api/admin/login', { initData: tg.initData })
      .then(({ token: t }) => { setAdminToken(t); setToken(t); })
      .catch(() => {})
      .finally(() => setChecking(false));
  }, [token]);

  useEffect(() => { document.title = 'Admin'; }, []);

  if (checking) return <div className="admin center-msg"><div className="spinner" /></div>;
  if (!token) return <Login onToken={t => { setAdminToken(t); setToken(t); }} />;
  return <AdminShell onLogout={() => { setAdminToken(null); setToken(null); }} />;
}

function Login({ onToken }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { token } = await publicApi.post('/api/admin/login', { password });
      onToken(token);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="admin admin-login">
      <form className="card form" onSubmit={submit}>
        <h2>Admin sign-in</h2>
        <label>
          <span>Password</span>
          <input type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} autoFocus />
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy || !password}>{busy ? '…' : 'Sign in'}</button>
      </form>
    </div>
  );
}

function AdminShell({ onLogout }) {
  const location = useLocation();
  const navigate = useNavigate();
  const current = location.pathname.split('/')[2] || 'dashboard';
  const tab = TABS.find(([key]) => key === current) || TABS[0];
  const Panel = tab[2];
  const [badges, setBadges] = useState({});

  // Keep the pending counts on the tabs fresh; also notices an expired session.
  useEffect(() => {
    let stop = false;
    const load = () => adminApi.get('/stats')
      .then(({ stats }) => { if (!stop) setBadges({ deposits: stats.deposits_pending, withdrawals: stats.withdrawals_pending }); })
      .catch(err => { if (err.status === 401) onLogout(); });
    load();
    const timer = setInterval(load, 10000);
    return () => { stop = true; clearInterval(timer); };
  }, [onLogout]);

  return (
    <div className="admin">
      <header className="admin-header">
        <strong>Admin</strong>
        <button className="btn btn-small" onClick={onLogout}>Sign out</button>
      </header>
      <nav className="admin-tabs">
        {TABS.map(([key, label]) => (
          <button key={key} className={key === tab[0] ? 'active' : ''} onClick={() => navigate(`/admin/${key}`)}>
            {label}
            {badges[key] > 0 && <span className="count">{badges[key]}</span>}
          </button>
        ))}
      </nav>
      <main className="admin-main">
        <Panel />
      </main>
    </div>
  );
}
