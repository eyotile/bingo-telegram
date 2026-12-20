import { birr } from '../format';
import { Loading, useAdmin, useAdminData } from './common';
import Icon from './icons';

const etb = cents => `${birr(cents)} ETB`;

function greeting() {
  const hour = (new Date().getUTCHours() + 3) % 24; // Addis Ababa
  return hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}

/** "4 min", "2 h", "3 days" */
function ago(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

/**
 * Whether the phone that forwards Telebirr SMS is working. Its regular check-in (heartbeat) is the signal:
 * Telebirr SMS only come when someone pays, so a quiet night says nothing about the phone.
 */
function SmsPhoneStatus({ phone, onSetup }) {
  const sms = phone.lastSmsAt ? `Last Telebirr SMS: ${ago(phone.now - phone.lastSmsAt)}` : 'No Telebirr SMS received yet';
  if (!phone.lastHeartbeatAt) {
    return (
      <div className="phone-status warn">
        <strong>📱 SMS phone check-in is not set up</strong>
        <span>{sms}. Turn on the heartbeat in the forwarder app so you are warned if the phone stops.</span>
        {onSetup && <button type="button" className="btn btn-small" onClick={onSetup}>How to set it up</button>}
      </div>
    );
  }
  const silent = phone.now - phone.lastHeartbeatAt;
  if (silent > phone.silentAfterMs) {
    return (
      <div className="phone-status bad">
        <strong>📱 SMS phone not responding (last check-in {ago(silent)})</strong>
        <span>Telebirr deposits now wait for approval by hand. Check the phone: power, internet, and that the forwarder app is running.</span>
        <span className="tiny">{sms}</span>
      </div>
    );
  }
  return (
    <div className="phone-status ok">
      <strong>📱 SMS phone online · checked in {ago(silent)}</strong>
      <span className="tiny">{sms}</span>
    </div>
  );
}

const STATUS = { playing: ['Playing', 'live'], selecting: ['Picking cartelas', 'wait'], finished: ['Finished', 'done'] };

/** Home: what needs doing now, today's numbers, totals and the rooms, sized for a phone. */
export default function Dashboard() {
  const { me, can, go } = useAdmin();
  const { data, error } = useAdminData('/stats', 5000);
  if (!data) return <Loading error={error} />;
  const { stats, rooms, smsPhone } = data;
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

      {smsPhone && <SmsPhoneStatus phone={smsPhone} onSetup={can('settings') ? () => go('settings') : null} />}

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
