import { useState } from 'react';
import { birr } from '../format';
import { Loading, RangePicker, initialRange, useAdminData, who } from './common';

/** Agents with their players' activity and the commission they earned. */
export default function AgentsPanel() {
  const [range, setRange] = useState(() => initialRange('30d'));
  const { data, error } = useAdminData(`/agents?from=${range.from}&to=${range.to}`);
  const totals = data ? data.agents.reduce((t, a) => ({
    stakes: t.stakes + a.stakes, commission: t.commission + a.commission, players: t.players + a.players
  }), { stakes: 0, commission: 0, players: 0 }) : null;

  return (
    <div className="stack">
      <RangePicker value={range} onChange={setRange} showGroup={false} />
      <p className="muted small">
        Make someone an agent from the Players tab (open a player, then "Make agent"). An agent earns their rate of the house fee from games their invited players play.
      </p>
      {!data ? <Loading error={error} /> : (
        <>
          <div className="admin-stats">
            <div className="stat"><span className="stat-label">Agents</span><span className="stat-value">{data.agents.length}</span></div>
            <div className="stat"><span className="stat-label">Their players</span><span className="stat-value">{totals.players}</span></div>
            <div className="stat"><span className="stat-label">Players' bets</span><span className="stat-value">{birr(totals.stakes)} ETB</span></div>
            <div className="stat accent"><span className="stat-label">Commission paid</span><span className="stat-value">{birr(totals.commission)} ETB</span></div>
          </div>
          {!data.agents.length ? <p className="empty">No agents yet.</p> : (
            <div className="table-wrap">
              <table className="table numeric">
                <thead>
                  <tr>
                    <th>Agent</th><th>Code</th><th>Rate</th><th>Players</th><th>New</th><th>Active</th>
                    <th>Players' bets</th><th>Players' deposits</th><th>Commission</th><th>All time</th><th>Balance</th>
                  </tr>
                </thead>
                <tbody>
                  {data.agents.map(a => (
                    <tr key={a.id}>
                      <td>{who(a)}{a.banned && <span className="chip chip-rejected">banned</span>}<div className="tiny muted">{a.phone}</div></td>
                      <td><code>{a.ref_code}</code></td>
                      <td>{a.agent_rate_pct}%</td>
                      <td>{a.players}</td><td>{a.new_players}</td><td>{a.active_players}</td>
                      <td>{birr(a.stakes)}</td><td>{birr(a.deposits)}</td>
                      <td><b>{birr(a.commission)}</b></td><td>{birr(a.commission_all_time)}</td>
                      <td>{birr(Number(a.main_cents) + Number(a.bonus_cents))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
