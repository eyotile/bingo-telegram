import { birr } from '../format';
import { Loading, useAdminData } from './common';

const CARDS = [
  ['fees_today', 'House earnings today', true],
  ['games_today', 'Games today'],
  ['bets_today', 'Bets today', true],
  ['deposits_today', 'Deposits today', true],
  ['withdrawals_today', 'Withdrawals paid today', true],
  ['users_today', 'New players today'],
  ['users', 'Players'],
  ['fees_total', 'House earnings (all time)', true],
  ['player_main_total', 'Player main wallets', true],
  ['player_bonus_total', 'Player bonus wallets', true],
  ['agent_commission_today', 'Agent commission today', true],
  ['deposits_pending', 'Deposits waiting'],
  ['withdrawals_pending', 'Withdrawals waiting']
];

export default function Dashboard() {
  const { data, error } = useAdminData('/stats', 5000);
  if (!data) return <Loading error={error} />;
  const { stats, rooms } = data;
  return (
    <div className="stack">
      <div className="admin-stats">
        {CARDS.filter(([key]) => stats[key] !== undefined).map(([key, label, money]) => (
          <div key={key} className={`stat ${key.endsWith('pending') && stats[key] > 0 ? 'warn' : ''}`}>
            <span className="stat-label">{label}</span>
            <span className="stat-value">{money ? `${birr(stats[key])} ETB` : stats[key]}</span>
          </div>
        ))}
      </div>
      <h3 className="section-title">Live rooms</h3>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>Room</th><th>Mode</th><th>Status</th><th>Players</th><th>Cartelas</th><th>Calls</th><th>Prize</th></tr></thead>
          <tbody>
            {rooms.map(r => (
              <tr key={r.roomId}>
                <td>{r.name}</td>
                <td>{r.mode}</td>
                <td>{r.enabled === false ? 'disabled' : r.status}</td>
                <td>{r.playerCount}</td>
                <td>{r.cardCount}</td>
                <td>{r.calledCount}</td>
                <td>{birr(r.prizeCents || 0)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
