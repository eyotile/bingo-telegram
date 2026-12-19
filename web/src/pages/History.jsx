import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useApp } from '../store';
import { errorText } from '../i18n';
import { birr, dateTime } from '../format';

export default function History() {
  const { t, me, refreshMe } = useApp();
  const [page, setPage] = useState(1);
  const [bets, setBets] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => { refreshMe().catch(() => {}); }, [refreshMe]);
  useEffect(() => {
    setBets(null);
    api.get(`/api/me/bets?page=${page}`).then(d => setBets(d.bets)).catch(e => { setError(errorText(t, e)); setBets([]); });
  }, [page]);

  const { games, wins, betCents, wonCents } = me.stats;

  return (
    <div className="history">
      <h1 className="page-title">{t('history.title')}</h1>
      <p className="muted small">{t('history.subtitle')}</p>
      <div className="stats-grid four summary">
        <div className="stat"><span className="stat-label">{t('history.games')}</span><span className="stat-value">{games}</span></div>
        <div className="stat"><span className="stat-label">{t('history.wins')}</span><span className="stat-value">{wins}</span></div>
        <div className="stat"><span className="stat-label">{t('history.totalBet')}</span><span className="stat-value">{birr(betCents)}</span></div>
        <div className="stat accent"><span className="stat-label">{t('history.totalWon')}</span><span className="stat-value">{birr(wonCents)}</span></div>
      </div>

      {error && <p className="error-text">{error}</p>}
      {!bets ? <div className="spinner" /> : !bets.length ? <p className="empty">{t('history.empty')}</p> : (
        <div className="list">
          {bets.map(b => (
            <div key={b.id} className="list-row">
              <div>
                <strong>{b.room_name}</strong>
                <div className="muted tiny">{t('history.line', { round: b.round_id, card: b.card_id })} · {dateTime(b.created_at)}</div>
                <div className="tiny">
                  {t('history.bet', { amount: birr(b.amount_cents) })}
                  {b.win_cents > 0 && <span className="win-amount"> · {t('history.won', { amount: birr(b.win_cents) })}</span>}
                </div>
              </div>
              <div className="row-end">
                <span className={`chip chip-${b.status}`}>{t(`history.status.${b.status}`)}</span>
                {b.round_status === 'finished' && <Link className="tiny link" to={`/verify/${b.round_id}`}>{t('history.verify')}</Link>}
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="pager">
        <button className="btn btn-small" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>{t('common.prev')}</button>
        <span className="muted small">{t('common.page', { n: page })}</span>
        <button className="btn btn-small" disabled={!bets || bets.length < 20} onClick={() => setPage(p => p + 1)}>{t('common.next')}</button>
      </div>
    </div>
  );
}
