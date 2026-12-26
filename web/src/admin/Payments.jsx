import { useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { birr, dateTime } from '../format';
import { copyText } from '../telegram';
import { Loading, StatusFilter, useAdminData, who } from './common';
import Icon from './icons';
import { useAsk } from './ask';

export function DepositsPanel() {
  const [status, setStatus] = useState('pending');
  const [view, setView] = useState('deposits');
  return (
    <div className="stack">
      {view === 'deposits' && <StatusFilter value={status} options={['pending', 'approved', 'rejected']} onChange={setStatus} />}
      <button className="link-btn self-end" onClick={() => setView(view === 'deposits' ? 'sms inbox' : 'deposits')}>
        {view === 'deposits' ? 'Telebirr SMS inbox →' : '← Back to deposits'}
      </button>
      {view === 'deposits' ? <DepositList status={status} /> : <SmsInbox />}
    </div>
  );
}

function DepositList({ status }) {
  const toast = useToast();
  const { data, error, reload } = useAdminData(`/deposits?status=${status}`, status === 'pending' ? 5000 : 0);
  const [amounts, setAmounts] = useState({});
  const [ask, dialog] = useAsk();

  const act = async (id, action) => {
    try {
      if (action === 'approve') {
        await adminApi.post(`/deposits/${id}/approve`, { amount: amounts[id] ?? '' });
        toast(`Deposit #${id} approved`, 'success');
      } else {
        const note = await ask({ title: `Reject deposit #${id}?`, input: 'Reason shown to the player (optional)', okLabel: 'Reject', danger: true });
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
    <div className="pay-list">
      {dialog}
      {data.deposits.map(d => (
        <div key={d.id} className="pay-card card">
          <div className="pay-head">
            <div>
              <span className="pay-amount">{birr(d.claimed_cents)} <small>ETB</small></span>
              <span className="pay-who">{who(d)}</span>
            </div>
            <span className="pay-id">#{d.id}</span>
          </div>
          <div className="pay-lines">
            {d.sms_cents != null && (
              <div><span>SMS says</span><b className={d.sms_cents !== d.claimed_cents ? 'text-warn' : undefined}>
                {birr(d.sms_cents)} ETB{d.sms_cents !== d.claimed_cents ? ' ⚠️ differs' : ''}</b></div>
            )}
            <div><span>Transaction</span><b className="mono">{d.txn_id || '—'}</b>
              {d.txn_id && <CopyButton text={d.txn_id} />}</div>
            {d.amount_cents != null && <div><span>Credited</span><b>{birr(d.amount_cents)} ETB</b></div>}
            <div><span>Phone</span><b>{d.phone || '—'}</b></div>
            <div><span>Sent</span><b>{dateTime(d.created_at)}</b></div>
          </div>
          {d.user_text && <details className="tiny"><summary>Player's message</summary><pre className="pre">{d.user_text}</pre></details>}
          {d.note && <div className="muted tiny">Note: {d.note}</div>}
          {status === 'pending' && (
            <div className="pay-actions">
              <label className="pay-credit">
                <span>Credit (ETB)</span>
                <input type="number" inputMode="decimal" placeholder={birr(d.sms_cents ?? d.claimed_cents)} value={amounts[d.id] ?? ''}
                  onChange={e => setAmounts(a => ({ ...a, [d.id]: e.target.value }))} />
              </label>
              <div className="pay-buttons">
                <button className="btn btn-danger" onClick={() => act(d.id, 'reject')}>Reject</button>
                <button className="btn btn-primary" onClick={() => act(d.id, 'approve')}>Approve</button>
              </div>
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

function CopyButton({ text }) {
  const toast = useToast();
  return (
    <button className="copy-btn" onClick={async () => { if (await copyText(text)) toast('Copied', 'success'); }} aria-label="Copy">
      <Icon name="copy" size={16} />
    </button>
  );
}

export function WithdrawalsPanel() {
  const toast = useToast();
  const [status, setStatus] = useState('pending');
  const { data, error, reload } = useAdminData(`/withdrawals?status=${status}`, status === 'pending' ? 5000 : 0);
  const [ask, dialog] = useAsk();

  const act = async (id, action) => {
    try {
      if (action === 'paid') {
        const note = await ask({
          title: `Mark withdrawal #${id} as paid?`, message: 'Only after you have sent the money in Telebirr.',
          input: 'Telebirr transaction number (optional)', okLabel: 'Mark paid'
        });
        if (note === null) return;
        await adminApi.post(`/withdrawals/${id}/paid`, { note });
        toast(`Withdrawal #${id} marked paid`, 'success');
      } else {
        const note = await ask({
          title: `Reject withdrawal #${id}?`, message: 'The money goes back to the player\'s balance.',
          input: 'Reason shown to the player (optional)', okLabel: 'Reject and refund', danger: true
        });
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
      {dialog}
      <StatusFilter value={status} options={['pending', 'paid', 'rejected']} onChange={setStatus} />
      {!data ? <Loading error={error} /> : !data.withdrawals.length ? <p className="empty">No {status} withdrawals.</p> : (
        <div className="pay-list">
          {data.withdrawals.map(w => (
            <div key={w.id} className="pay-card card">
              <div className="pay-head">
                <div>
                  <span className="pay-amount">{birr(w.amount_cents)} <small>ETB</small></span>
                  <span className="pay-who">{who(w)}</span>
                </div>
                <span className="pay-id">#{w.id}</span>
              </div>
              <div className="pay-account">
                <span className="chip">{w.method.toUpperCase()}</span>
                <b className="mono">{w.account}</b>
                <CopyButton text={w.account} />
              </div>
              <div className="pay-lines">
                {w.account_name && <div><span>Account name</span><b>{w.account_name}</b></div>}
                <div><span>Phone</span><b>{w.phone || '—'}</b></div>
                <div><span>Asked</span><b>{dateTime(w.created_at)}</b></div>
              </div>
              {w.note && <div className="muted tiny">Note: {w.note}</div>}
              {status === 'pending' && (
                <div className="pay-buttons">
                  <button className="btn btn-danger" onClick={() => act(w.id, 'reject')}>Reject</button>
                  <button className="btn btn-primary" onClick={() => act(w.id, 'paid')}>Mark paid</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
