import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { birr, dateTime } from '../format';
import { Loading } from './common';

const ACTIONS = [
  ['', 'Everything'], ['deposit', 'Deposits'], ['dep', 'Deposits (bot)'], ['withdrawal', 'Withdrawals'], ['wd', 'Withdrawals (bot)'],
  ['user', 'Players'], ['room', 'Rooms'], ['settings', 'Settings'], ['staff', 'Staff'], ['broadcast', 'Broadcasts'], ['login', 'Sign-ins']
];

/** Turns a log entry's details into one readable line. */
function describe(e) {
  const d = e.details || {};
  switch (e.action) {
    case 'user.adjust': return `Player #${d.userId}: ${d.amount > 0 ? '+' : ''}${d.amount} ETB (${d.wallet}) — "${d.note}"`;
    case 'user.flags': return `Player #${d.userId}: ${[d.banned !== undefined && (d.banned ? 'banned' : 'unbanned'), d.isAgent !== undefined && (d.isAgent ? 'made agent' : 'agent removed'), d.agentRatePct !== undefined && `agent rate ${d.agentRatePct}%`].filter(Boolean).join(', ')}`;
    case 'deposit.approve': return `Deposit #${d.id} approved: ${birr(d.amountCents)} ETB`;
    case 'deposit.reject': return `Deposit #${d.id} rejected`;
    case 'deposit.manual': return `Manual deposit for player #${d.userId}: ${birr(d.amountCents)} ETB`;
    case 'withdrawal.paid': return `Withdrawal #${d.id} marked paid`;
    case 'withdrawal.reject': return `Withdrawal #${d.id} rejected and refunded`;
    case 'staff.add': return `Added ${d.name} (${d.telegramId}) as ${d.role}`;
    case 'staff.update': return `Staff ${d.telegramId}: ${Object.entries(d).filter(([k]) => k !== 'telegramId').map(([k, v]) => `${k} → ${v}`).join(', ')}`;
    case 'broadcast': return `Message to ${d.queued} players: "${String(d.text || '').slice(0, 80)}"`;
    case 'login.password': return `Signed in with the admin password from ${d.ip}`;
    case 'login.failed': return `Wrong admin password from ${d.ip}`;
    default: return JSON.stringify(d).slice(0, 160);
  }
}

/** Owner-only: who did what, newest first. */
export default function AuditPanel() {
  const [filter, setFilter] = useState({ actor: '', action: '' });
  const [entries, setEntries] = useState(null);
  const [actors, setActors] = useState([]);
  const [error, setError] = useState('');
  const [more, setMore] = useState(false);

  const load = async before => {
    const params = new URLSearchParams();
    if (filter.actor) params.set('actor', filter.actor);
    if (filter.action) params.set('action', filter.action);
    if (before) params.set('before', before);
    try {
      const data = await adminApi.get(`/audit?${params}`);
      setActors(data.actors);
      setEntries(prev => (before ? [...prev, ...data.entries] : data.entries));
      setMore(data.entries.length === 100);
      setError('');
    } catch (e) { setError(e.message); }
  };
  useEffect(() => { setEntries(null); load(); }, [filter.actor, filter.action]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="stack">
      <div className="range-picker">
        <select value={filter.action} onChange={e => setFilter(f => ({ ...f, action: e.target.value }))} aria-label="Kind">
          {ACTIONS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <select value={filter.actor} onChange={e => setFilter(f => ({ ...f, actor: e.target.value }))} aria-label="Who">
          <option value="">Everyone</option>
          {actors.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>
      {!entries ? <Loading error={error} /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
            <tbody>
              {!entries.length && <tr><td colSpan={4} className="muted">Nothing here.</td></tr>}
              {entries.map(e => (
                <tr key={e.id}>
                  <td>{dateTime(e.created_at)}</td>
                  <td>{e.actor_name || e.actor}<div className="tiny muted">{e.actor}</div></td>
                  <td><span className="chip">{e.action}</span></td>
                  <td className="wrap">{describe(e)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more && <button className="btn" onClick={() => load(entries[entries.length - 1].id)}>Load older</button>}
    </div>
  );
}
