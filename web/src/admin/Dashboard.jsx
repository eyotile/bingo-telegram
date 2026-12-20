import { birr } from '../format';
import { Loading, useAdmin, useAdminData } from './common';
import Icon from './icons';

const etb = cents => `${birr(cents)} ETB`;

function greeting() {
  const hour = (new Date().getUTCHours() + 3) % 24; // Addis Ababa
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

const STATUS = { playing: ['Playing', 'live'], selecting: ['Picking cartelas', 'wait'], finished: ['Finished', 'done'] };

/** Home: what needs doing now, today's numbers, totals and the rooms, sized for a phone. */
export default function Dashboard() {
  const { me, can, go } = useAdmin();
  const { data, error } = useAdminData('/stats', 5000);
  if (!data) return <Loading error={error} />;
  const { stats, rooms } = data;
  const has = key => stats[key] !== undefined;
  const waiting = (stats.deposits_pending || 0) + (stats.withdrawals_pending || 0);
  const first = String(me.name || '').replace(/^@/, '').split(' ')[0];

  const today = [
    // [stat, label, money?, page it opens, permission that page needs]
    ['deposits_today', 'Deposits', true, 'deposits', 'payments'],
    ['withdrawals_today', 'Paid out', true, 'withdrawals', 'payments'],
    ['bets_today', 'Bets', true, 'rounds', 'rounds'],
    ['users_today', 'New players', false, 'users', 'users.view'],
    ['agent_commission_today', 'Agent commission', true, 'agents', 'agents']
  ].filter(([key]) => has(key));

  const totals = [
    ['users', 'Players', false],
    ['fees_total', 'House earnings, all time', true],
    ['player_main_total', 'Money in player wallets', true],
    ['player_bonus_total', 'Bonus in player wallets', true]
  ].filter(([key]) => has(key));

  const quick = [
    ['reports', 'Reports', 'reports'], ['users', 'Find a player', 'users'], ['broadcast', 'Message players', 'broadcast'],
    ['rooms', 'Rooms', 'rooms'], ['settings', 'Settings', 'settings'], ['staff', 'Staff', 'staff']
  ].filter(([key]) => can(key === 'users' ? 'users.view' : key));

  return (
    <div className="home stack">
      <div className="home-hello">
        <span className="muted small">{greeting()}{first ? `, ${first}` : ''} 👋</span>
      </div>

      {can('payments') && (
        waiting > 0 ? (
          <div className="attention">
            {[['deposits', stats.deposits_pending, 'Deposits to check'], ['withdrawals', stats.withdrawals_pending, 'Withdrawals to pay']].map(([key, n, text]) => (
              <button key={key} className={`attention-tile ${n > 0 ? 'hot' : ''}`} onClick={() => go(key)}>
                <span className="attention-n">{n || 0}</span>
                <span className="attention-text">{text}</span>
                <Icon name="chevron" size={18} />
              </button>
            ))}
          </div>
        ) : (
          <div className="all-clear"><Icon name="check" size={20} /> All caught up: no payments waiting.</div>
        )
      )}

      {has('fees_today') && (
        <div className="hero-stat card">
          <span className="hero-label">House earnings today</span>
          <span className="hero-value">{etb(stats.fees_today)}</span>
          <span className="hero-sub">
            {has('games_today') && <>{stats.games_today} games</>}
            {has('bets_today') && <> · {etb(stats.bets_today)} in bets</>}
          </span>
        </div>
      )}

      {today.length > 0 && (
        <section>
          <h3 className="section-title">Today</h3>
          <div className="tile-grid">
            {today.map(([key, text, money, target, perm]) => (
              <button key={key} className="tile" disabled={!can(perm)} onClick={() => go(target)}>
                <span className="tile-label">{text}</span>
                <span className="tile-value">{money ? birr(stats[key]) : stats[key]}</span>
                {money && <span className="tile-unit">ETB</span>}
              </button>
            ))}
          </div>
        </section>
      )}

      {totals.length > 0 && (
        <section>
          <h3 className="section-title">Totals</h3>
          <div className="card rows">
            {totals.map(([key, text, money]) => (
              <div key={key} className="row-line"><span>{text}</span><b>{money ? etb(stats[key]) : stats[key]}</b></div>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="row-between">
          <h3 className="section-title">Rooms</h3>
          {can('live') && <button className="link-btn" onClick={() => go('live')}>Watch live</button>}
        </div>
        <div className="card rows">
          {rooms.map(r => {
            const [text, cls] = r.enabled === false ? ['Off', 'off'] : STATUS[r.status] || [r.status, 'wait'];
            return (
              <button key={r.roomId} className="room-line" onClick={() => can('live') && go('live')}>
                <span className="room-line-name">{r.name}</span>
                <span className={`pill pill-${cls}`}>{text}{r.status === 'playing' ? ` ${r.calledCount}/75` : ''}</span>
                <span className="room-line-meta">{r.playerCount} players · {r.cardCount} cartelas</span>
                <b>{birr(r.prizeCents || 0)} <small className="muted">ETB prize</small></b>
              </button>
            );
          })}
        </div>
      </section>

      {quick.length > 0 && (
        <section>
          <h3 className="section-title">Shortcuts</h3>
          <div className="quick-grid">
            {quick.map(([key, text, icon]) => (
              <button key={key} onClick={() => go(key)}><Icon name={icon} size={22} />{text}</button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
