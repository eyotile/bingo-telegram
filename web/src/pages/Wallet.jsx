import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { api } from '../api';
import { useApp, useToast } from '../store';
import { errorText } from '../i18n';
import { birr, dateTime } from '../format';
import { copyText, haptic } from '../telegram';
import AmountInput from '../components/AmountInput';

const TABS = ['deposit', 'withdraw', 'history'];

export default function Wallet() {
  const { tab: rawTab } = useParams();
  const tab = TABS.includes(rawTab) ? rawTab : 'deposit';
  const navigate = useNavigate();
  const { t, me, refreshMe } = useApp();
  const { mainCents, bonusCents } = me.user;

  useEffect(() => { refreshMe().catch(() => {}); }, [refreshMe]);

  return (
    <div className="wallet">
      <h1 className="page-title">{t('wallet.title')}</h1>
      <div className="wallet-card">
        <span className="wallet-coin c1" aria-hidden="true">ብ</span>
        <span className="wallet-coin c2" aria-hidden="true">ብ</span>
        <span className="muted small">{t('wallet.total')}</span>
        <div className="wallet-total">{t('common.etb', { amount: birr(mainCents + bonusCents) })}</div>
        <div className="wallet-split">
          <div>
            <span className="muted small">{t('wallet.main')}</span>
            <strong>{birr(mainCents)}</strong>
            <span className="tiny muted">{t('wallet.mainHint')}</span>
          </div>
          <div>
            <span className="muted small">{t('wallet.bonus')}</span>
            <strong>{birr(bonusCents)}</strong>
            <span className="tiny muted">{t('wallet.bonusHint')}</span>
          </div>
        </div>
      </div>

      <div className="tabs">
        {TABS.map(name => (
          <button key={name} className={tab === name ? 'active' : ''} onClick={() => navigate(`/wallet/${name}`, { replace: true })}>
            {t(`wallet.${name}Tab`)}
          </button>
        ))}
      </div>

      {tab === 'deposit' && <DepositForm />}
      {tab === 'withdraw' && <WithdrawForm />}
      {tab === 'history' && <WalletHistory />}
    </div>
  );
}

function DepositForm() {
  const { t, config, refreshMe } = useApp();
  const toast = useToast();
  const [amount, setAmount] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  const submit = async e => {
    e.preventDefault();
    // A phone number can never match a payment: say so before it waits in the queue.
    if (/^\+?[0-9][0-9\s-]{6,}$/.test(text.trim())) {
      haptic('error');
      setMessage({ type: 'error', text: t('error.TXN_PHONE') });
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const { deposit } = await api.post('/api/deposits', { amount, text });
      if (deposit.status === 'approved') {
        haptic('success');
        setMessage({ type: 'success', text: t('wallet.depositApproved', { amount: birr(deposit.amount_cents) }) });
      } else {
        setMessage({ type: 'info', text: t('wallet.depositPending') });
      }
      setAmount('');
      setText('');
      refreshMe().catch(() => {});
    } catch (error) {
      haptic('error');
      setMessage({ type: 'error', text: errorText(t, error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <h3>{t('wallet.howTo')}</h3>
        <ol className="steps">
          <li>{t('wallet.step1')}</li>
          <li>{t('wallet.step2')}</li>
          <li>{t('wallet.step3')}</li>
          <li>{t('wallet.step4')}</li>
        </ol>
        {config.depositAccounts.map((acc, i) => (
          <div key={i} className="account">
            <div className="account-method">{acc.label || acc.method}</div>
            <div className="account-row"><span className="muted small">{t('wallet.accountName')}</span><strong>{acc.accountName}</strong></div>
            <div className="account-row">
              <span className="muted small">{t('wallet.accountNumber')}</span>
              <strong className="mono">{acc.accountNumber}</strong>
              <button type="button" className="btn btn-small" onClick={async () => { if (await copyText(acc.accountNumber)) toast(t('common.copied'), 'success'); }}>
                {t('common.copy')}
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="card receipt-example">
        <h3>{t('wallet.exampleTitle')}</h3>
        <img src="/img/telebirr-example.webp" alt={t('wallet.exampleAlt')} width="1070" height="972" loading="lazy" decoding="async" />
        <ol className="receipt-legend">
          <li><span className="receipt-mark gold">1</span>{t('wallet.exampleAmount')}</li>
          <li><span className="receipt-mark red">2</span>{t('wallet.exampleTxn')}</li>
        </ol>
      </div>
      <form className="card form" onSubmit={submit}>
        <AmountInput label={t('wallet.amount')} value={amount} onChange={setAmount} hint={t('wallet.minDeposit', { amount: birr(config.minDepositCents) })} />
        <label>
          <span>{t('wallet.sms')}</span>
          <textarea rows={4} value={text} onChange={e => setText(e.target.value)} placeholder={t('wallet.smsPlaceholder')} required />
          <small className="muted">{t('wallet.txnHint')}</small>
        </label>
        {message && <p className={`notice notice-${message.type}`}>{message.text}</p>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? '…' : t('wallet.depositButton')}</button>
      </form>
    </div>
  );
}

function WithdrawForm() {
  const { t, config, me, refreshMe } = useApp();
  const methods = config.withdrawMethods || ['telebirr'];
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState(methods[0]);
  const [account, setAccount] = useState(/^\+251\d{9}$/.test(me.user.phone || '') ? `0${me.user.phone.slice(4)}` : '');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);
  const games = me.stats ? me.stats.games : 0;

  const submit = async e => {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api.post('/api/withdrawals', { amount, method, account, accountName: name });
      haptic('success');
      setMessage({ type: 'success', text: t('wallet.withdrawSent') });
      setAmount('');
      refreshMe().catch(() => {});
    } catch (error) {
      haptic('error');
      setMessage({ type: 'error', text: errorText(t, error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <h3>{t('wallet.withdrawRules')}</h3>
        <ul className="rules compact">
          <li>{t('wallet.ruleMin', { amount: birr(config.minWithdrawCents) })}</li>
          <li className={games >= config.minGamesBeforeWithdraw ? 'ok' : 'todo'}>
            {t('wallet.ruleGames', { n: config.minGamesBeforeWithdraw, games })}
          </li>
          <li>{t('wallet.ruleMain')}</li>
        </ul>
      </div>
      <form className="card form" onSubmit={submit}>
        <AmountInput label={t('wallet.amount')} value={amount} onChange={setAmount} quick={[100, 200, 500, 1000]} />
        <label>
          <span>{t('wallet.method')}</span>
          <div className="chip-select">
            {methods.map(m => (
              <button type="button" key={m} className={method === m ? 'active' : ''} onClick={() => setMethod(m)}>
                {t(`wallet.method.${m}`)}
              </button>
            ))}
          </div>
        </label>
        <label>
          <span>{t('wallet.account')}</span>
          <input inputMode="tel" value={account} onChange={e => setAccount(e.target.value)} required />
        </label>
        <label>
          <span>{t('wallet.accountHolder')}</span>
          <input value={name} onChange={e => setName(e.target.value)} />
        </label>
        {message && <p className={`notice notice-${message.type}`}>{message.text}</p>}
        <button className="btn btn-primary btn-block" disabled={busy}>{busy ? '…' : t('wallet.withdrawButton')}</button>
      </form>
    </div>
  );
}

function StatusChip({ status, t }) {
  return <span className={`chip chip-${status}`}>{t(`wallet.status.${status}`)}</span>;
}

function WalletHistory() {
  const { t } = useApp();
  const [deposits, setDeposits] = useState(null);
  const [withdrawals, setWithdrawals] = useState(null);
  useEffect(() => {
    api.get('/api/me/deposits').then(d => setDeposits(d.deposits)).catch(() => setDeposits([]));
    api.get('/api/me/withdrawals').then(d => setWithdrawals(d.withdrawals)).catch(() => setWithdrawals([]));
  }, []);
  return (
    <div className="stack">
      <section>
        <h3 className="section-title">{t('wallet.deposits')}</h3>
        {!deposits ? <div className="spinner" /> : !deposits.length ? <p className="empty">{t('wallet.noDeposits')}</p> : (
          <div className="list">
            {deposits.map(d => (
              <div key={d.id} className="list-row">
                <div>
                  <strong>{t('common.etb', { amount: birr(d.amount_cents || d.claimed_cents) })}</strong>
                  <div className="muted tiny">{d.method === 'manual' ? t('wallet.method.manual') : d.txn_id} · {dateTime(d.created_at)}</div>
                  {d.note && d.status === 'rejected' && <div className="muted tiny">{d.note}</div>}
                </div>
                <StatusChip status={d.status} t={t} />
              </div>
            ))}
          </div>
        )}
      </section>
      <section>
        <h3 className="section-title">{t('wallet.withdrawals')}</h3>
        {!withdrawals ? <div className="spinner" /> : !withdrawals.length ? <p className="empty">{t('wallet.noWithdrawals')}</p> : (
          <div className="list">
            {withdrawals.map(w => (
              <div key={w.id} className="list-row">
                <div>
                  <strong>{t('common.etb', { amount: birr(w.amount_cents) })}</strong>
                  <div className="muted tiny">{t(`wallet.method.${w.method}`)} · {w.account} · {dateTime(w.created_at)}</div>
                </div>
                <StatusChip status={w.status} t={t} />
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
