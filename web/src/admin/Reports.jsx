import { useState } from 'react';
import { birr } from '../format';
import { BarChart, Loading, RangePicker, initialRange, useAdminData } from './common';

// Validated for colour-blind separation on the dark admin surface (dataviz validator).
const COLORS = { profit: '#d28e05', deposits: '#00a888', withdrawals: '#e76624' };
const etb = v => `${birr(v)}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function periodLabel(group) {
  return p => {
    const [y, m, d] = p.split('-').map(Number);
    if (group === 'month') return `${MONTHS[m - 1]} ${String(y).slice(2)}`;
    return `${MONTHS[m - 1]} ${d}`;
  };
}

function Tile({ label, value, hint, accent, negative }) {
  return (
    <div className={`stat ${accent ? 'accent' : ''}`}>
      <span className="stat-label">{label}</span>
      <span className={`stat-value ${negative ? 'neg' : ''}`}>{value}</span>
      {hint && <span className="tiny muted">{hint}</span>}
    </div>
  );
}

export default function ReportsPanel() {
  const [range, setRange] = useState(() => initialRange('30d'));
  const query = `/reports?from=${range.from}&to=${range.to}&group=${range.group}`;
  const { data, error } = useAdminData(query);
  const label = periodLabel(range.group);

  return (
    <div className="stack">
      <RangePicker value={range} onChange={setRange} />
      <MoneyCheck />
      {!data ? <Loading error={error} /> : (
        <>
          <div className="admin-stats">
            <Tile label="House profit" value={`${birr(data.totals.profit)} ETB`} hint="fees − agents − bonuses − adjustments" accent negative={data.totals.profit < 0} />
            <Tile label="House fees" value={`${birr(data.totals.fees)} ETB`} hint={`from ${data.totals.games} games`} />
            <Tile label="Bets" value={`${birr(data.totals.bets)} ETB`} />
            <Tile label="Paid to winners" value={`${birr(data.totals.wins)} ETB`} />
            <Tile label="Agent commission" value={`${birr(data.totals.agent_commission)} ETB`} />
            <Tile label="Bonuses given" value={`${birr(data.totals.bonuses)} ETB`} />
            <Tile label="Manual adjustments" value={`${birr(data.totals.adjustments)} ETB`} />
            <Tile label="Deposits" value={`${birr(data.totals.deposits)} ETB`} hint={`${data.totals.deposit_count} payments`} />
            <Tile label="Withdrawals paid" value={`${birr(data.totals.withdrawals)} ETB`} hint={`${data.totals.withdrawal_count} payments`} />
            <Tile label="Cash in − cash out" value={`${birr(data.totals.net_cash)} ETB`} negative={data.totals.net_cash < 0} />
            <Tile label="Active players" value={data.totals.active_players} />
            <Tile label="New players" value={data.totals.new_players} />
          </div>

          <div className="card">
            <h3>House profit per {range.group}</h3>
            <BarChart rows={data.rows} series={[{ key: 'profit', label: 'House profit', color: COLORS.profit }]} format={etb} periodLabel={label} />
          </div>
          <div className="card">
            <h3>Deposits and withdrawals per {range.group}</h3>
            <BarChart rows={data.rows} format={etb} periodLabel={label} series={[
              { key: 'deposits', label: 'Deposits', color: COLORS.deposits },
              { key: 'withdrawals', label: 'Withdrawals paid', color: COLORS.withdrawals }
            ]} />
          </div>

          <h3 className="section-title">By {range.group} (ETB)</h3>
          <div className="table-wrap">
            <table className="table numeric">
              <thead>
                <tr>
                  <th>Period</th><th>Games</th><th>Bets</th><th>Fees</th><th>Agents</th><th>Bonuses</th><th>Adjust.</th><th>Profit</th>
                  <th>Deposits</th><th>Withdrawals</th><th>Active</th><th>New</th>
                </tr>
              </thead>
              <tbody>
                {[...data.rows].reverse().map(r => (
                  <tr key={r.period}>
                    <td>{label(r.period)}</td><td>{r.games}</td><td>{birr(r.bets)}</td><td>{birr(r.fees)}</td>
                    <td>{birr(r.agent_commission)}</td><td>{birr(r.bonuses)}</td><td>{birr(r.adjustments)}</td>
                    <td className={r.profit < 0 ? 'neg' : ''}><b>{birr(r.profit)}</b></td>
                    <td>{birr(r.deposits)}</td><td>{birr(r.withdrawals)}</td><td>{r.active_players}</td><td>{r.new_players}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

/** All-time check that every Birr is accounted for, worked out two independent ways. */
function MoneyCheck() {
  const { data, error, reload } = useAdminData('/money-check', 30000);
  if (!data) return <Loading error={error} />;
  return (
    <div className={`card money-check ${data.ok ? 'ok' : 'bad'}`}>
      <div className="row-between">
        <h3>{data.ok ? '✅ Money check: everything adds up' : '⚠️ Money check: something does not add up'}</h3>
        <button className="btn btn-small" onClick={reload}>Check again</button>
      </div>
      <div className="money-grid">
        <div>
          <h4>By cash</h4>
          <dl className="kv">
            <span>Deposits received</span><b>{birr(data.deposits)}</b>
            <span>− Withdrawals paid</span><b>{birr(data.withdrawals_paid)}</b>
            <span>= Cash you should hold</span><b>{birr(data.cashHeld)}</b>
            <span>− Players' wallets</span><b>{birr(data.balances)}</b>
            <span>− Withdrawals waiting</span><b>{birr(data.withdrawals_pending)}</b>
            <span>= House result</span><b className="big">{birr(data.byCash)} ETB</b>
          </dl>
        </div>
        <div>
          <h4>By games</h4>
          <dl className="kv">
            <span>House fees</span><b>{birr(data.fees)}</b>
            <span>+ Stakes in running rounds</span><b>{birr(data.stakes_in_play)}</b>
            <span>− Agent commission</span><b>{birr(data.agent_commission)}</b>
            <span>− Bonuses given</span><b>{birr(data.bonuses)}</b>
            <span>− Manual adjustments</span><b>{birr(data.adjustments)}</b>
            <span>= House result</span><b className="big">{birr(data.byGames)} ETB</b>
          </dl>
        </div>
      </div>
      <ul className="checks">
        {data.checks.map(c => (
          <li key={c.key} className={c.ok ? 'ok' : 'bad'}>
            {c.ok ? '✓' : '✗'} {c.label}{!c.ok && ` (expected ${birr(c.expected)}, found ${birr(c.actual)} ETB)`}
          </li>
        ))}
      </ul>
      <p className="muted tiny">
        Cash you should hold = what should be in your Telebirr and bank accounts from players. If a check fails, look at
        the action log for manual changes, and compare with your Telebirr statement.
      </p>
    </div>
  );
}
