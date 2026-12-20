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
import ReportsPanel from './Reports';
import LivePanel from './Live';
import AgentsPanel from './Agents';
import StaffPanel from './Staff';
import AuditPanel from './Audit';
import Logo from '../components/Logo';
import { AdminContext, Loading } from './common';

// [route, label, panel, permission needed]
const TABS = [
  ['dashboard', 'Dashboard', Dashboard, 'dashboard'],
  ['reports', 'Reports', ReportsPanel, 'reports'],
  ['live', 'Live games', LivePanel, 'live'],
  ['deposits', 'Deposits', DepositsPanel, 'payments'],
  ['withdrawals', 'Withdrawals', WithdrawalsPanel, 'payments'],
  ['users', 'Players', UsersPanel, 'users.view'],
  ['agents', 'Agents', AgentsPanel, 'agents'],
  ['rooms', 'Rooms', RoomsPanel, 'rooms'],
  ['rounds', 'Rounds', RoundsPanel, 'rounds'],
  ['staff', 'Staff', StaffPanel, 'staff'],
  ['log', 'Action log', AuditPanel, 'audit'],
  ['settings', 'Settings', SettingsPanel, 'settings'],
  ['broadcast', 'Broadcast', BroadcastPanel, 'broadcast']
];

export default function Admin() {
  const [token, setToken] = useState(getAdminToken());
  const [checking, setChecking] = useState(Boolean(!token && inTelegram));
  const [tgError, setTgError] = useState('');

  // Inside Telegram, owners (ADMIN_TELEGRAM_IDS) and active staff are signed in from their initData.
  useEffect(() => {
    if (token || !inTelegram) return;
    publicApi.post('/api/admin/login', { initData: tg.initData })
      .then(({ token: t }) => { setAdminToken(t); setToken(t); })
      .catch(err => setTgError(err.message))
      .finally(() => setChecking(false));
  }, [token]);

  useEffect(() => { document.title = 'Admin'; }, []);

  if (checking) return <div className="admin center-msg"><div className="spinner" /></div>;
  if (!token) return <Login notice={tgError} onToken={t => { setAdminToken(t); setToken(t); }} />;
  return <AdminShell onLogout={() => { setAdminToken(null); setToken(null); }} />;
}

function Login({ onToken, notice }) {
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
        {notice && <p className="error-text">{notice}</p>}
        {inTelegram && <a className="btn btn-small" href="#/">🎮 Back to the game</a>}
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
  const [me, setMe] = useState(null);
  const [meError, setMeError] = useState('');
  const [badges, setBadges] = useState({});

  useEffect(() => {
    adminApi.get('/me').then(setMe).catch(err => { if (err.status === 401) onLogout(); else setMeError(err.message); });
  }, [onLogout]);

  // Keep the pending counts on the tabs fresh; also notices an expired session or removed access.
  useEffect(() => {
    let stop = false;
    const load = () => adminApi.get('/stats')
      .then(({ stats }) => { if (!stop) setBadges({ deposits: stats.deposits_pending, withdrawals: stats.withdrawals_pending }); })
      .catch(err => { if (err.status === 401) onLogout(); });
    load();
    const timer = setInterval(load, 10000);
    return () => { stop = true; clearInterval(timer); };
  }, [onLogout]);

  if (!me) return <div className="admin"><Loading error={meError} /></div>;
  const can = permission => me.permissions.includes(permission);
  const tabs = TABS.filter(t => can(t[3]));
  const current = location.pathname.split('/')[2] || 'dashboard';
  const tab = tabs.find(([key]) => key === current) || tabs[0];
  const Panel = tab[2];

  return (
    <AdminContext.Provider value={{ me, can }}>
      <div className="admin">
        <header className="admin-header">
          <div className="admin-brand">
            <Logo size={34} />
            <strong>{me.role === 'owner' ? 'Owner dashboard' : 'Staff panel'}</strong>
          </div>
          <div className="admin-who">
            <span className="small">{me.name}</span>
            <span className={`chip role-${me.role}`}>{me.role}</span>
            <button className="btn btn-small" onClick={() => navigate('/')}>🎮 Game</button>
            <button className="btn btn-small" onClick={onLogout}>Sign out</button>
          </div>
        </header>
        <nav className="admin-tabs">
          {tabs.map(([key, label]) => (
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
    </AdminContext.Provider>
  );
}
