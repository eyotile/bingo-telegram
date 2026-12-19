import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../store';
import { errorText } from '../i18n';
import { birr } from '../format';
import { letterFor } from '../cards';

export default function Verify() {
  const { roundId } = useParams();
  const { t } = useApp();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get(`/api/rounds/${Number(roundId)}/verify`).then(setData).catch(e => setError(errorText(t, e)));
  }, [roundId]);

  return (
    <div className="verify">
      <h1 className="page-title">{t('verify.title', { id: roundId })}</h1>
      <p className="muted small">{t('verify.intro')}</p>
      {error && <p className="error-text">{error}</p>}
      {!data && !error && <div className="spinner" />}
      {data && (
        <div className="stack">
          <div className="card">
            <p className="muted tiny">{t('result.seedHash')}</p>
            <code className="hash">{data.seedHash}</code>
            <p className="muted tiny">{t('result.seed')}</p>
            {data.seed ? <code className="hash">{data.seed}</code> : <p>{t('verify.notRevealed')}</p>}
            {data.seed && (
              <ul className="checks">
                <li className={data.hashMatches ? 'ok' : 'bad'}>{data.hashMatches ? '✅' : '❌'} {t('verify.hashMatches')}</li>
                <li className={data.callsMatch ? 'ok' : 'bad'}>{data.callsMatch ? '✅' : '❌'} {t('verify.callsMatch')}</li>
              </ul>
            )}
            {data.status === 'finished' && (
              <p className="muted small">
                {t('room.prize')}: {t('common.etb', { amount: birr(data.prizeCents) })}
              </p>
            )}
          </div>
          <div className="card">
            <strong>{t('verify.calls', { n: data.called.length })}</strong>
            <div className="called-list">
              {data.called.map((n, i) => <span key={i} className={`mini-ball letter-${letterFor(n)}`}>{n}</span>)}
            </div>
          </div>
          {data.howToVerify && (
            <details className="card">
              <summary>{t('verify.how')}</summary>
              <p className="small mono">{data.howToVerify}</p>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
