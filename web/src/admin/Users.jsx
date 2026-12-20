import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { birr, dateTime } from '../format';
import Modal from '../components/Modal';
import { Loading } from './common';
import { useAdmin } from './common';

export default function UsersPanel() {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [list, setList] = useState(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState(null);

  const load = q => {
    setList(null);
    adminApi.get(`/users?q=${encodeURIComponent(q)}`).then(d => { setList(d.users); setError(''); }).catch(e => setError(e.message));
  };
  useEffect(() => { load(submitted); }, [submitted]);

  return (
    <div className="stack">
      <form className="search-row" onSubmit={e => { e.preventDefault(); setSubmitted(query.trim()); }}>
        <input type="search" placeholder="Name, @username, phone or ID" value={query} onChange={e => setQuery(e.target.value)} />
        <button className="btn btn-primary">Search</button>
      </form>
      {!list ? <Loading error={error} /> : !list.length ? <p className="empty">No players found.</p> : (
        <div className="card rows">
          {list.map(u => (
            <button key={u.id} className="player-line" onClick={() => setOpenId(u.id)}>
              <span className="player-avatar">{(u.firstName || '?').slice(0, 1).toUpperCase()}</span>
              <span className="player-main">
                <strong>{u.firstName || 'Player'}{u.username && <span className="muted"> @{u.username}</span>}</strong>
                <span className="muted tiny">#{u.id} · {u.phone || 'no phone'}{u.invited ? ` · invited ${u.invited}` : ''}</span>
                {(u.banned || u.isAgent) && (
                  <span>
                    {u.banned && <span className="chip chip-rejected">banned</span>}
                    {u.isAgent && <span className="chip chip-approved">agent {u.agentRatePct}%</span>}
                  </span>
                )}
              </span>
              <span className="player-money">
                <b>{birr(u.mainCents)} <small className="muted">ETB</small></b>
                {u.bonusCents > 0 && <span className="muted tiny">+{birr(u.bonusCents)} bonus</span>}
              </span>
            </button>
          ))}
        </div>
      )}
      {openId && <UserDetail id={openId} onClose={() => setOpenId(null)} onChanged={() => load(submitted)} />}
    </div>
  );
}

function UserDetail({ id, onClose, onChanged }) {
  const { can } = useAdmin();
  const toast = useToast();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [adjust, setAdjust] = useState({ amount: '', wallet: 'main', note: '' });
  const [deposit, setDeposit] = useState({ amount: '', note: '' });
  const [rate, setRate] = useState('');

  const load = () => adminApi.get(`/users/${id}`).then(d => { setData(d); setRate(String(d.user.agentRatePct)); }).catch(e => setError(e.message));
  useEffect(() => { load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (fn, message) => {
    try {
      await fn();
      toast(message, 'success');
      await load();
      onChanged();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  const u = data && data.user;
  return (
    <Modal title={u ? `${u.firstName || 'Player'} #${u.id}` : `Player #${id}`} onClose={onClose} wide>
      {!data ? <Loading error={error} /> : (
        <div className="stack">
          <div className="kv">
            <span>Telegram ID</span><b>{u.telegramId}</b>
            <span>Username</span><b>{u.username ? `@${u.username}` : '—'}</b>
            <span>Phone</span><b>{u.phone || '—'}</b>
            <span>Invite code</span><b>{u.refCode}</b>
            <span>Joined</span><b>{dateTime(u.createdAt)}</b>
            <span>Main / Bonus</span><b>{birr(u.mainCents)} / {birr(u.bonusCents)} ETB</b>
            <span>Games / Wins</span><b>{data.stats.games} / {data.stats.wins}</b>
            <span>Bet / Won</span><b>{birr(data.stats.betCents)} / {birr(data.stats.wonCents)} ETB</b>
          </div>

          <div className="btn-row">
            {can('users.flags') && <button className={`btn btn-small ${u.banned ? '' : 'btn-danger'}`}
              onClick={() => run(() => adminApi.post(`/users/${id}/flags`, { banned: !u.banned }), u.banned ? 'Unbanned' : 'Banned')}>
              {u.banned ? 'Unban' : 'Ban'}
            </button>}
            {can('agents') && <>
            <button className="btn btn-small" onClick={() => run(() => adminApi.post(`/users/${id}/flags`, { isAgent: !u.isAgent }), 'Saved')}>
              {u.isAgent ? 'Remove agent' : 'Make agent'}
            </button>
            <label className="inline">
              Agent %
              <input className="input-small" type="number" min="0" max="100" value={rate} onChange={e => setRate(e.target.value)} />
            </label>
            <button className="btn btn-small" onClick={() => run(() => adminApi.post(`/users/${id}/flags`, { agentRatePct: Number(rate) }), 'Rate saved')}>Save rate</button>
            </>}
          </div>

          {can('payments.manual') && <form className="card form" onSubmit={e => { e.preventDefault(); run(() => adminApi.post(`/users/${id}/deposit`, deposit), 'Deposit added'); setDeposit({ amount: '', note: '' }); }}>
            <h4>Manual deposit (counts as a real deposit: referral bonus, withdrawal rules)</h4>
            <div className="form-row">
              <input type="number" placeholder="Amount (ETB)" value={deposit.amount} onChange={e => setDeposit(d => ({ ...d, amount: e.target.value }))} required />
              <input placeholder="Note / payment ref" value={deposit.note} onChange={e => setDeposit(d => ({ ...d, note: e.target.value }))} />
              <button className="btn btn-primary">Add</button>
            </div>
          </form>}

          {can('users.adjust') && <form className="card form" onSubmit={e => { e.preventDefault(); run(() => adminApi.post(`/users/${id}/adjust`, adjust), 'Balance adjusted'); setAdjust(a => ({ ...a, amount: '', note: '' })); }}>
            <h4>Adjust balance (negative to take away)</h4>
            <div className="form-row">
              <input type="number" step="0.01" placeholder="± ETB" value={adjust.amount} onChange={e => setAdjust(a => ({ ...a, amount: e.target.value }))} required />
              <select value={adjust.wallet} onChange={e => setAdjust(a => ({ ...a, wallet: e.target.value }))}>
                <option value="main">main</option>
                <option value="bonus">bonus</option>
              </select>
              <input placeholder="Reason (required)" value={adjust.note} onChange={e => setAdjust(a => ({ ...a, note: e.target.value }))} required />
              <button className="btn">Apply</button>
            </div>
          </form>}

          <h4>Last 50 wallet entries</h4>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>When</th><th>Kind</th><th>Wallet</th><th>Amount</th><th>After</th><th>Note</th></tr></thead>
              <tbody>
                {data.ledger.map(l => (
                  <tr key={l.id}>
                    <td>{dateTime(l.created_at)}</td>
                    <td>{l.kind}{l.ref_id ? ` #${l.ref_id}` : ''}</td>
                    <td>{l.wallet}</td>
                    <td className={l.amount_cents < 0 ? 'neg' : 'pos'}>{birr(l.amount_cents)}</td>
                    <td>{birr(l.balance_after)}</td>
                    <td className="tiny">{l.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
