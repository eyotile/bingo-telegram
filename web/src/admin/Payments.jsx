import { useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { birr, dateTime } from '../format';
import { copyText } from '../telegram';
import { Loading, StatusFilter, useAdminData, who } from './common';

export function DepositsPanel() {
  const [status, setStatus] = useState('pending');
  const [view, setView] = useState('deposits');
  return (
    <div className="stack">
      <div className="row-between">
        <StatusFilter value={view} options={['deposits', 'sms inbox']} onChange={setView} />
        {view === 'deposits' && <StatusFilter value={status} options={['pending', 'approved', 'rejected']} onChange={setStatus} />}
      </div>
      {view === 'deposits' ? <DepositList status={status} /> : <SmsInbox />}
    </div>
  );
}

function DepositList({ status }) {
  const toast = useToast();
  const { data, error, reload } = useAdminData(`/deposits?status=${status}`, status === 'pending' ? 5000 : 0);
  const [amounts, setAmounts] = useState({});

  const act = async (id, action) => {
    try {
      if (action === 'approve') {
        await adminApi.post(`/deposits/${id}/approve`, { amount: amounts[id] ?? '' });
        toast(`Deposit #${id} approved`, 'success');
      } else {
        const note = window.prompt('Reason shown to the player (optional):') ?? null;
        if (note === null) return;
        await adminApi.post(`/deposits/${id}/reject`, { note });
        toast(`Deposit #${id} rejected`, 'info');
      }
      reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  if (!data) return <Loading error={error} />;
  if (!data.deposits.length) return <p className="empty">No {status} deposits.</p>;
  return (
    <div className="list">
      {data.deposits.map(d => (
        <div key={d.id} className="list-row admin-row">
          <div className="grow">
            <strong>#{d.id} · {who(d)}</strong>
            <div className="muted tiny">{d.phone || 'no phone'} · {dateTime(d.created_at)}</div>
            <div className="small">
              Claimed <b>{birr(d.claimed_cents)} ETB</b>
              {d.amount_cents != null && <> · Credited <b>{birr(d.amount_cents)} ETB</b></>}
              {' · '}Txn <code className="mono">{d.txn_id || '—'}</code>
            </div>
            {d.user_text && <details className="tiny"><summary>Player's text</summary><pre className="pre">{d.user_text}</pre></details>}
            {d.note && <div className="muted tiny">Note: {d.note}</div>}
          </div>
          {status === 'pending' && (
            <div className="row-actions">
              <input className="input-small" type="number" placeholder={birr(d.claimed_cents)} value={amounts[d.id] ?? ''}
                onChange={e => setAmounts(a => ({ ...a, [d.id]: e.target.value }))} title="Amount to credit (blank = claimed amount)" />
              <button className="btn btn-small btn-primary" onClick={() => act(d.id, 'approve')}>Approve</button>
              <button className="btn btn-small btn-danger" onClick={() => act(d.id, 'reject')}>Reject</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function SmsInbox() {
  const { data, error } = useAdminData('/sms', 10000);
  if (!data) return <Loading error={error} />;
  if (!data.sms.length) return <p className="empty">No SMS received yet. Point your SMS-forwarder app at /api/sms/incoming.</p>;
  return (
    <div className="list">
      {data.sms.map(s => (
        <div key={s.id} className="list-row admin-row">
          <div className="grow">
            <strong>#{s.id} · from {s.sender || '?'}</strong>
            <div className="muted tiny">{dateTime(s.received_at)}</div>
            <div className="small">
              {s.amount_cents != null ? `${birr(s.amount_cents)} ETB` : 'amount ?'} · Txn <code className="mono">{s.txn_id || '—'}</code>
              {s.matched_deposit_id ? ` · used by deposit #${s.matched_deposit_id}` : ' · not matched yet'}
            </div>
            <pre className="pre tiny">{s.body}</pre>
          </div>
        </div>
      ))}
    </div>
  );
}

export function WithdrawalsPanel() {
  const toast = useToast();
  const [status, setStatus] = useState('pending');
  const { data, error, reload } = useAdminData(`/withdrawals?status=${status}`, status === 'pending' ? 5000 : 0);

  const act = async (id, action) => {
    try {
      if (action === 'paid') {
        const note = window.prompt('Payment reference (optional):');
        if (note === null) return;
        await adminApi.post(`/withdrawals/${id}/paid`, { note });
        toast(`Withdrawal #${id} marked paid`, 'success');
      } else {
        const note = window.prompt('Reason (the money goes back to the player):');
        if (note === null) return;
        await adminApi.post(`/withdrawals/${id}/reject`, { note });
        toast(`Withdrawal #${id} rejected and refunded`, 'info');
      }
      reload();
    } catch (e) {
      toast(e.message, 'error');
    }
  };

  return (
    <div className="stack">
      <StatusFilter value={status} options={['pending', 'paid', 'rejected']} onChange={setStatus} />
      {!data ? <Loading error={error} /> : !data.withdrawals.length ? <p className="empty">No {status} withdrawals.</p> : (
        <div className="list">
          {data.withdrawals.map(w => (
            <div key={w.id} className="list-row admin-row">
              <div className="grow">
                <strong>#{w.id} · {who(w)} · {birr(w.amount_cents)} ETB</strong>
                <div className="small">
                  {w.method.toUpperCase()} · <code className="mono">{w.account}</code>
                  <button className="link-btn" onClick={async () => { if (await copyText(w.account)) toast('Copied', 'success'); }}>copy</button>
                  {w.account_name && ` · ${w.account_name}`}
                </div>
                <div className="muted tiny">{w.phone || 'no phone'} · {dateTime(w.created_at)}</div>
                {w.note && <div className="muted tiny">Note: {w.note}</div>}
              </div>
              {status === 'pending' && (
                <div className="row-actions">
                  <button className="btn btn-small btn-primary" onClick={() => act(w.id, 'paid')}>Mark paid</button>
                  <button className="btn btn-small btn-danger" onClick={() => act(w.id, 'reject')}>Reject</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
