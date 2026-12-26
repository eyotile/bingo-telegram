import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { useAsk } from './ask';
import { Loading } from './common';

// Money settings are stored in santim but edited in birr.
const MONEY = ['minDepositCents', 'minWithdrawCents', 'maxWithdrawCents', 'referralBonusCents', 'welcomeBonusCents',
  'smsAutoApproveMaxCents', 'smsAutoApproveDailyCents'];
const MONEY_MAIN = MONEY.slice(0, 5);
const LABELS = {
  minDepositCents: 'Minimum deposit (ETB)',
  minWithdrawCents: 'Minimum withdrawal (ETB)',
  maxWithdrawCents: 'Maximum withdrawal (ETB)',
  referralBonusCents: 'Referral bonus to inviter (ETB, bonus wallet)',
  welcomeBonusCents: 'Welcome bonus for new players (ETB, bonus wallet)',
  minGamesBeforeWithdraw: 'Games played before first withdrawal',
  requireDepositBeforeWithdraw: 'Require an approved deposit before withdrawing',
  withdrawMethods: 'Withdrawal methods (comma separated: telebirr, cbe, abyssinia, awash)',
  smsSenders: 'Accepted SMS senders (comma separated; Telebirr is 127)',
  smsAutoApproveMaxCents: 'Largest SMS deposit approved automatically (ETB, 0 = no limit)',
  smsAutoApproveDailyCents: 'Automatic approvals per player per 24 hours (ETB, 0 = no limit)',
  smsAmountPattern: 'SMS amount pattern (regex)',
  smsTxnPattern: 'SMS transaction ID pattern (regex)',
  smsReceivedPattern: 'SMS "received" pattern (regex)',
  smsPayerPattern: 'SMS payer phone pattern (regex, captures the last 4 digits)',
  smsRequirePayerMatch: 'Hold payments from a number other than the player\'s phone for my approval (off: approve them at once and tell me the number)',
  maxPendingDeposits: 'Pending deposits allowed per player'
};

function toForm(settings) {
  const form = { ...settings };
  for (const key of MONEY) form[key] = String(settings[key] / 100);
  form.withdrawMethods = settings.withdrawMethods.join(', ');
  form.smsSenders = settings.smsSenders.join(', ');
  form.depositAccounts = settings.depositAccounts.map(a => ({ ...a }));
  return form;
}

function fromForm(form) {
  const out = { ...form };
  for (const key of MONEY) out[key] = Math.round(Number(form[key]) * 100);
  out.minGamesBeforeWithdraw = Number(form.minGamesBeforeWithdraw);
  out.maxPendingDeposits = Number(form.maxPendingDeposits);
  out.withdrawMethods = form.withdrawMethods.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  out.smsSenders = form.smsSenders.split(',').map(s => s.trim()).filter(Boolean);
  out.depositAccounts = form.depositAccounts.filter(a => a.accountNumber.trim());
  return out;
}

export function SettingsPanel() {
  const toast = useToast();
  const [form, setForm] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [heartbeatUrl, setHeartbeatUrl] = useState(null);

  useEffect(() => {
    adminApi.get('/settings').then(d => { setForm(toForm(d.settings)); setHeartbeatUrl(d.heartbeatUrl); }).catch(e => setError(e.message));
  }, []);

  if (!form) return <Loading error={error} />;
  const set = (key, value) => setForm(f => ({ ...f, [key]: value }));
  const setAccount = (i, key, value) => setForm(f => ({ ...f, depositAccounts: f.depositAccounts.map((a, j) => (j === i ? { ...a, [key]: value } : a)) }));

  const save = async e => {
    e.preventDefault();
    setBusy(true);
    try {
      const { settings } = await adminApi.patch('/settings', fromForm(form));
      setForm(toForm(settings));
      toast('Settings saved', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="form settings-form" onSubmit={save}>
      <fieldset>
        <legend>Deposit accounts (shown to players)</legend>
        {form.depositAccounts.map((a, i) => (
          <div key={i} className="form-row">
            <select value={a.method} onChange={e => setAccount(i, 'method', e.target.value)}>
              {['telebirr', 'cbe', 'abyssinia', 'awash'].map(m => <option key={m} value={m}>{m}</option>)}
            </select>
            <input placeholder="Label" value={a.label || ''} onChange={e => setAccount(i, 'label', e.target.value)} />
            <input placeholder="Account name" value={a.accountName || ''} onChange={e => setAccount(i, 'accountName', e.target.value)} />
            <input placeholder="Number" value={a.accountNumber || ''} onChange={e => setAccount(i, 'accountNumber', e.target.value)} />
            <button type="button" className="btn btn-small btn-danger" onClick={() => set('depositAccounts', form.depositAccounts.filter((_, j) => j !== i))}>✕</button>
          </div>
        ))}
        <button type="button" className="btn btn-small" onClick={() => set('depositAccounts', [...form.depositAccounts, { method: 'telebirr', label: 'Telebirr', accountName: '', accountNumber: '' }])}>+ Add account</button>
        <p className="muted tiny">Automatic approval only works for Telebirr deposits that arrive at the phone running the SMS forwarder.</p>
      </fieldset>

      <fieldset>
        <legend>Money rules</legend>
        <div className="grid-2">
          {[...MONEY_MAIN, 'minGamesBeforeWithdraw'].map(key => (
            <label key={key}><span>{LABELS[key]}</span><input type="number" step="0.01" min="0" value={form[key]} onChange={e => set(key, e.target.value)} /></label>
          ))}
        </div>
        <label className="inline"><input type="checkbox" checked={form.requireDepositBeforeWithdraw} onChange={e => set('requireDepositBeforeWithdraw', e.target.checked)} /> {LABELS.requireDepositBeforeWithdraw}</label>
        <label><span>{LABELS.withdrawMethods}</span><input value={form.withdrawMethods} onChange={e => set('withdrawMethods', e.target.value)} /></label>
      </fieldset>

      <fieldset>
        <legend>SMS phone check-in</legend>
        <p className="muted small">
          So you are warned when the phone that forwards Telebirr SMS stops working. In the forwarder app open
          Settings → Heartbeat monitoring, turn on <b>Enable heartbeat</b>, paste this link as the <b>Heartbeat URL</b>{' '}
          and set the interval to <b>5</b> minutes.
        </p>
        {heartbeatUrl ? (
          <div className="copy-row">
            <code className="mono small break">{heartbeatUrl}</code>
            <button type="button" className="btn btn-small" onClick={async () => {
              try { await navigator.clipboard.writeText(heartbeatUrl); toast('Link copied', 'success'); } catch { toast('Copy failed: select the link and copy it', 'error'); }
            }}>Copy</button>
          </div>
        ) : <p className="text-warn small">SMS_WEBHOOK_SECRET or PUBLIC_URL is not set on the server.</p>}
        <p className="muted tiny">This link can only report that the phone is alive. It cannot add SMS or deposits.</p>
      </fieldset>

      <fieldset>
        <legend>Telebirr SMS reading</legend>
        <label><span>{LABELS.smsSenders}</span><input value={form.smsSenders} onChange={e => set('smsSenders', e.target.value)} /></label>
        {['smsAmountPattern', 'smsTxnPattern', 'smsReceivedPattern', 'smsPayerPattern'].map(key => (
          <label key={key}><span>{LABELS[key]}</span><input className="mono" value={form[key]} onChange={e => set(key, e.target.value)} /></label>
        ))}
        <label className="inline"><input type="checkbox" checked={form.smsRequirePayerMatch} onChange={e => set('smsRequirePayerMatch', e.target.checked)} /> {LABELS.smsRequirePayerMatch}</label>
        <label><span>{LABELS.maxPendingDeposits}</span><input type="number" min="1" value={form.maxPendingDeposits} onChange={e => set('maxPendingDeposits', e.target.value)} /></label>
        <div className="grid-2">
          {['smsAutoApproveMaxCents', 'smsAutoApproveDailyCents'].map(key => (
            <label key={key}><span>{LABELS[key]}</span><input type="number" step="0.01" min="0" value={form[key]} onChange={e => set(key, e.target.value)} /></label>
          ))}
        </div>
      </fieldset>

      <button className="btn btn-primary" disabled={busy}>{busy ? '…' : 'Save settings'}</button>
    </form>
  );
}

export function BroadcastPanel() {
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [ask, dialog] = useAsk();
  const send = async e => {
    e.preventDefault();
    if (!await ask({ title: 'Send to every player?', message: 'The bot sends this message to everyone who started it. It can\'t be taken back.', okLabel: 'Send' })) return;
    setBusy(true);
    try {
      const r = await adminApi.post('/broadcast', { text });
      setResult(r);
      setText('');
      toast('Broadcast started', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
    {dialog}
    <form className="form card" onSubmit={send}>
      <h3>Message all players</h3>
      <p className="muted small">Sent by the bot to everyone who started it. Players who blocked the bot are skipped.</p>
      <textarea rows={6} value={text} onChange={e => setText(e.target.value)} maxLength={3500} required />
      <button className="btn btn-primary" disabled={busy || !text.trim()}>{busy ? '…' : 'Send'}</button>
      {result && <p className="notice notice-success">Queued for {result.total ?? result.queued ?? '?'} players{result.sent != null ? `, sent ${result.sent}` : ''}{result.failed ? `, failed ${result.failed}` : ''}.</p>}
    </form>
    </>
  );
}
