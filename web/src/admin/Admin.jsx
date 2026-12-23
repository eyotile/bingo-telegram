import { useEffect, useRef, useState } from 'react';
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
import AdsPanel from './Ads';
import Logo from '../components/Logo';
import { AdminContext, Loading, useCardTables } from './common';
import Icon from './icons';

// Every page of the admin app: [route, menu label, page title, icon, permission needed, panel].
export const SECTIONS = [
  ['dashboard', 'Home', 'Overview', 'home', 'dashboard', Dashboard],
  ['deposits', 'Deposits', 'Deposits', 'deposits', 'payments', DepositsPanel],
  ['withdrawals', 'Withdrawals', 'Withdrawals', 'withdrawals', 'payments', WithdrawalsPanel],
  ['users', 'Players', 'Players', 'users', 'users.view', UsersPanel],
  ['live', 'Live', 'Live games', 'live', 'live', LivePanel],
  ['reports', 'Reports', 'Reports', 'reports', 'reports', ReportsPanel],
  ['agents', 'Agents', 'Agents', 'agents', 'agents', AgentsPanel],
  ['rooms', 'Rooms', 'Rooms', 'rooms', 'rooms', RoomsPanel],
  ['rounds', 'Rounds', 'Rounds', 'rounds', 'rounds', RoundsPanel],
  ['staff', 'Staff', 'Staff', 'staff', 'staff', StaffPanel],
  ['log', 'Action log', 'Action log', 'log', 'audit', AuditPanel],
  ['settings', 'Settings', 'Settings', 'settings', 'settings', SettingsPanel],
  ['broadcast', 'Broadcast', 'Broadcast', 'broadcast', 'broadcast', BroadcastPanel],
  ['ads', 'Ads', 'Ads', 'ads', 'ads', AdsPanel]
];
// The bottom bar: Home, Payments (deposits + withdrawals), Players, Live; everything else is under More.
const BOTTOM = ['dashboard', 'payments', 'users', 'live'];
const PAYMENTS = ['deposits', 'withdrawals'];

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
  const [sheet, setSheet] = useState(null);
  const mainRef = useRef(null);
  useCardTables(mainRef, me);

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
  const sections = SECTIONS.filter(x => can(x[4]));
  const current = location.pathname.split('/')[2] || 'dashboard';
  const section = sections.find(([key]) => key === current) || sections[0];
  const Panel = section[5];
  const go = key => { setSheet(null); navigate(`/admin/${key}`); window.scrollTo(0, 0); };
  const pending = (badges.deposits || 0) + (badges.withdrawals || 0);
  const openPayments = () => go(!badges.deposits && badges.withdrawals ? 'withdrawals' : 'deposits');
  const bottom = BOTTOM.filter(key => (key === 'payments' ? can('payments') : sections.some(x => x[0] === key)));
  const more = sections.filter(([key]) => !BOTTOM.includes(key) && !PAYMENTS.includes(key));
  const activeTab = PAYMENTS.includes(section[0]) ? 'payments' : BOTTOM.includes(section[0]) ? section[0] : 'more';
  const label = key => (key === 'payments' ? 'Payments' : SECTIONS.find(x => x[0] === key)[1]);

  return (
    <AdminContext.Provider value={{ me, can, go, badges }}>
      <div className="admin admin-app">
        <header className="admin-topbar">
          <Logo size={30} />
          <div className="admin-topbar-title">
            <strong>{section[2]}</strong>
            <span>{me.role === 'owner' ? 'Owner dashboard' : 'Staff panel'}</span>
          </div>
          <button className="admin-avatar" onClick={() => setSheet('account')} aria-label="Account">
            {(me.name || '?').replace(/^@/, '').slice(0, 1).toUpperCase()}
          </button>
        </header>

        {PAYMENTS.includes(section[0]) && (
          <div className="admin-seg">
            {PAYMENTS.map(key => (
              <button key={key} className={key === section[0] ? 'active' : ''} onClick={() => go(key)}>
                <Icon name={key} size={18} />{label(key)}
                {badges[key] > 0 && <span className="count">{badges[key]}</span>}
              </button>
            ))}
          </div>
        )}

        <main className="admin-main" ref={mainRef}>
          <Panel />
        </main>

        <nav className="admin-bottom" aria-label="Admin sections">
          {bottom.map(key => (
            <button key={key} className={activeTab === key ? 'active' : ''} onClick={() => (key === 'payments' ? openPayments() : go(key))}>
              <span className="admin-bottom-icon">
                <Icon name={key === 'payments' ? 'payments' : SECTIONS.find(x => x[0] === key)[3]} />
                {key === 'payments' && pending > 0 && <span className="dot">{pending}</span>}
              </span>
              {label(key)}
            </button>
          ))}
          {more.length > 0 && (
            <button className={activeTab === 'more' ? 'active' : ''} onClick={() => setSheet('more')}>
              <span className="admin-bottom-icon"><Icon name="more" /></span>More
            </button>
          )}
        </nav>

        {sheet && (
          <div className="admin-sheet-backdrop" onClick={() => setSheet(null)}>
            <div className="admin-sheet" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true">
              <div className="admin-sheet-handle" />
              {sheet === 'more' ? (
                <>
                  <h3>More</h3>
                  <div className="admin-tiles">
                    {more.map(([key, menuLabel, , icon]) => (
                      <button key={key} className={key === section[0] ? 'active' : ''} onClick={() => go(key)}>
                        <Icon name={icon} size={24} />{menuLabel}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="admin-account">
                    <span className="admin-avatar big">{(me.name || '?').replace(/^@/, '').slice(0, 1).toUpperCase()}</span>
                    <div>
                      <strong>{me.name}</strong>
                      <span className={`chip role-${me.role}`}>{me.role}</span>
                    </div>
                  </div>
                  <div className="admin-menu">
                    <button onClick={() => { setSheet(null); navigate('/'); }}><Icon name="game" />Back to the game<Icon name="chevron" size={18} /></button>
                    <button className="danger" onClick={onLogout}><Icon name="logout" />Sign out<Icon name="chevron" size={18} /></button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </AdminContext.Provider>
  );
}
