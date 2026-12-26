import { useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { dateTime } from '../format';
import { Loading, useAdminData } from './common';

const ROLE_TEXT = {
  owner: 'Everything, including reports, settings, balance changes, agents, staff and the action log.',
  manager: 'Payments, players (ban/unban), manual deposits, rooms, rounds, live view, broadcasts and ads. No reports, settings or balance changes.',
  cashier: 'Approve or reject deposits, mark withdrawals paid or reject them, post and manage ads, and look up players. Gets the payment alerts in Telegram. No rooms, settings, reports or balance changes.'
};

/** Owner-only: give people limited access. Staff sign in by opening the mini app's admin page from Telegram. */
export default function StaffPanel() {
  const { data, error, reload } = useAdminData('/staff');
  const toast = useToast();
  const [form, setForm] = useState({ telegramId: '', name: '', role: 'cashier' });

  const run = async (fn, ok) => {
    try { await fn(); toast(ok, 'success'); reload(); } catch (e) { toast(e.message, 'error'); }
  };
  if (!data) return <Loading error={error} />;

  return (
    <div className="stack">
      <div className="card">
        <h3>Roles</h3>
        <dl className="kv">
          {Object.entries(ROLE_TEXT).map(([role, text]) => <><span key={role}>{role}</span><b key={`${role}t`}>{text}</b></>)}
        </dl>
        <p className="muted tiny">
          Owners are the Telegram IDs in ADMIN_TELEGRAM_IDS ({data.owners.join(', ') || 'none set'}) and anyone with the admin password.
          Changes here take effect immediately, even for someone who is signed in.
        </p>
      </div>

      <form className="card form" onSubmit={e => {
        e.preventDefault();
        run(() => adminApi.post('/staff', form), 'Staff member added').then(() => setForm({ telegramId: '', name: '', role: 'cashier' }));
      }}>
        <h3>Add staff</h3>
        <div className="form-row">
          <input inputMode="numeric" placeholder="Telegram ID (numbers)" value={form.telegramId} onChange={e => setForm(f => ({ ...f, telegramId: e.target.value }))} required />
          <input placeholder="Name" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} required />
          <select value={form.role} onChange={e => setForm(f => ({ ...f, role: e.target.value }))}>
            <option value="cashier">cashier</option>
            <option value="manager">manager</option>
          </select>
          <button className="btn btn-primary">Add</button>
        </div>
        <p className="muted tiny">They can find their Telegram ID with a bot such as @userinfobot. Then they open the mini app and go to its admin page.</p>
      </form>

      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Name</th><th>Telegram ID</th><th>Telegram name</th><th>Role</th><th>Status</th><th>Added</th><th /></tr></thead>
          <tbody>
            {!data.staff.length && <tr><td colSpan={7} className="muted">No staff yet.</td></tr>}
            {data.staff.map(s => (
              <tr key={s.telegram_id}>
                <td><b>{s.name}</b></td>
                <td><code>{s.telegram_id}</code></td>
                <td>{s.first_name ? `${s.first_name}${s.username ? ` @${s.username}` : ''}` : <span className="muted">hasn't opened the bot</span>}</td>
                <td>
                  <select value={s.role} disabled={!s.active}
                    onChange={e => run(() => adminApi.patch(`/staff/${s.telegram_id}`, { role: e.target.value }), 'Role changed')}>
                    <option value="cashier">cashier</option>
                    <option value="manager">manager</option>
                  </select>
                </td>
                <td>{s.active ? <span className="chip chip-approved">active</span> : <span className="chip chip-rejected">removed</span>}</td>
                <td>{dateTime(s.created_at)}</td>
                <td>
                  <button className={`btn btn-small ${s.active ? 'btn-danger' : ''}`}
                    onClick={() => run(() => adminApi.patch(`/staff/${s.telegram_id}`, { active: !s.active }), s.active ? 'Access removed' : 'Access restored')}>
                    {s.active ? 'Remove access' : 'Restore'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
