'use strict';

const db = require('../db');

const TZ = 'Africa/Addis_Ababa';
const GROUPS = ['day', 'week', 'month'];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const n = v => Number(v || 0);

function parseRange({ from, to, group }) {
  const g = GROUPS.includes(group) ? group : 'day';
  if (!DATE.test(from || '') || !DATE.test(to || '')) throw new Error('Dates must look like 2026-01-31.');
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  if (!(days >= 0)) throw new Error('"From" must be on or before "to".');
  if (days > 1100) throw new Error('Pick at most three years.');
  if (g === 'day' && days > 400) throw new Error('Use weeks or months for more than 400 days.');
  return { from, to, group: g };
}

/** Rows of one metric source, bucketed by period (local Addis Ababa time). */
function bucketed(group, column, table, where, select, params) {
  const bucket = `to_char(date_trunc('${group}', ${column} AT TIME ZONE '${TZ}'), 'YYYY-MM-DD')`;
  return db.query(
    `SELECT ${bucket} AS period, ${select}
       FROM ${table}
      WHERE ${where}
        AND ${column} >= ($1::date)::timestamp AT TIME ZONE '${TZ}'
        AND ${column} <  ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'
      GROUP BY 1`,
    params
  ).then(r => r.rows);
}

/**
 * Money and activity per day / week / month.
 * profit = house fees − agent commission − bonuses given − manual balance adjustments.
 */
async function periodReport(query) {
  const { from, to, group } = parseRange(query);
  const p = [from, to];
  const [periods, rounds, ledger, deps, wds, joined, active] = await Promise.all([
    db.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS period
         FROM generate_series(date_trunc('${group}', $1::date), $2::date, '1 ${group}') AS d`, p
    ).then(r => r.rows.map(x => x.period)),
    bucketed(group, 'ended_at', 'rounds', `status = 'finished'`,
      'COUNT(*) AS games, SUM(pot_cents) AS bets, SUM(fee_cents) AS fees', p),
    bucketed(group, 'created_at', 'ledger', `kind IN ('win', 'agent_commission', 'referral_bonus', 'welcome_bonus', 'admin_adjust')`,
      `SUM(amount_cents) FILTER (WHERE kind = 'win') AS wins,
       SUM(amount_cents) FILTER (WHERE kind = 'agent_commission') AS agent_commission,
       SUM(amount_cents) FILTER (WHERE kind IN ('referral_bonus', 'welcome_bonus')) AS bonuses,
       SUM(amount_cents) FILTER (WHERE kind = 'admin_adjust') AS adjustments`, p),
    bucketed(group, 'decided_at', 'deposits', `status = 'approved'`, 'COUNT(*) AS deposit_count, SUM(amount_cents) AS deposits', p),
    bucketed(group, 'decided_at', 'withdrawals', `status = 'paid'`, 'COUNT(*) AS withdrawal_count, SUM(amount_cents) AS withdrawals', p),
    bucketed(group, 'created_at', 'users', 'true', 'COUNT(*) AS new_players', p),
    bucketed(group, 'created_at', 'bets', `status <> 'refunded'`, 'COUNT(DISTINCT user_id) AS active_players', p)
  ]);

  const byPeriod = new Map(periods.map(period => [period, { period }]));
  for (const source of [rounds, ledger, deps, wds, joined, active]) {
    for (const row of source) {
      const target = byPeriod.get(row.period) || byPeriod.set(row.period, { period: row.period }).get(row.period);
      for (const [k, v] of Object.entries(row)) if (k !== 'period') target[k] = n(v);
    }
  }
  const FIELDS = ['games', 'bets', 'fees', 'wins', 'agent_commission', 'bonuses', 'adjustments', 'deposit_count', 'deposits',
    'withdrawal_count', 'withdrawals', 'new_players', 'active_players'];
  const rows = [...byPeriod.values()].sort((a, b) => a.period.localeCompare(b.period)).map(r => {
    for (const f of FIELDS) r[f] = n(r[f]);
    r.profit = r.fees - r.agent_commission - r.bonuses - r.adjustments;
    r.net_cash = r.deposits - r.withdrawals;
    return r;
  });
  const totals = Object.fromEntries([...FIELDS, 'profit', 'net_cash'].filter(f => f !== 'active_players')
    .map(f => [f, rows.reduce((s, r) => s + r[f], 0)]));
  const { rows: [act] } = await db.query(
    `SELECT COUNT(DISTINCT user_id) AS c FROM bets WHERE status <> 'refunded'
        AND created_at >= ($1::date)::timestamp AT TIME ZONE '${TZ}' AND created_at < ($2::date + 1)::timestamp AT TIME ZONE '${TZ}'`, p);
  totals.active_players = n(act.c);
  return { from, to, group, rows, totals };
}

/**
 * All-time money check, computed two independent ways:
 *  by cash:  approved deposits − paid withdrawals − what players hold − withdrawals waiting to be paid
 *  by games: house fees + stakes in rounds still running − agent commission − bonuses − adjustments
 * Both are the house's result, so they must be equal. Also checks the ledger against wallet balances.
 */
async function moneyCheck() {
  const { rows: [r] } = await db.query(`
    SELECT
      (SELECT COALESCE(SUM(amount_cents),0) FROM deposits WHERE status = 'approved') AS deposits,
      (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE kind = 'deposit') AS ledger_deposits,
      (SELECT COALESCE(SUM(amount_cents),0) FROM withdrawals WHERE status = 'paid') AS withdrawals_paid,
      (SELECT COALESCE(SUM(amount_cents),0) FROM withdrawals WHERE status = 'pending') AS withdrawals_pending,
      (SELECT COALESCE(SUM(main_cents),0) FROM users) AS main_balances,
      (SELECT COALESCE(SUM(bonus_cents),0) FROM users) AS bonus_balances,
      (SELECT COALESCE(SUM(amount_cents),0) FROM ledger) AS ledger_total,
      (SELECT COALESCE(SUM(fee_cents),0) FROM rounds WHERE status = 'finished') AS fees,
      (SELECT COALESCE(SUM(b.amount_cents),0) FROM bets b JOIN rounds r ON r.id = b.round_id
        WHERE r.status IN ('selecting', 'playing') AND b.status IN ('active', 'disqualified')) AS stakes_in_play,
      (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE kind = 'agent_commission') AS agent_commission,
      (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE kind IN ('referral_bonus', 'welcome_bonus')) AS bonuses,
      (SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE kind = 'admin_adjust') AS adjustments
  `);
  const v = Object.fromEntries(Object.entries(r).map(([k, x]) => [k, n(x)]));
  const balances = v.main_balances + v.bonus_balances;
  const cashHeld = v.deposits - v.withdrawals_paid;
  const owed = balances + v.withdrawals_pending;
  const byCash = cashHeld - owed;
  const byGames = v.fees + v.stakes_in_play - v.agent_commission - v.bonuses - v.adjustments;
  const checks = [
    { key: 'ledger', label: 'Every wallet balance matches its transaction history', ok: v.ledger_total === balances, expected: v.ledger_total, actual: balances },
    { key: 'deposits', label: 'Approved deposits match the money credited for them', ok: v.deposits === v.ledger_deposits, expected: v.deposits, actual: v.ledger_deposits },
    { key: 'house', label: 'House result by cash equals house result by games', ok: byCash === byGames, expected: byGames, actual: byCash }
  ];
  return { ...v, balances, cashHeld, owed, byCash, byGames, checks, ok: checks.every(c => c.ok) };
}

/** Agents with their players' activity and commission, for a date range. */
async function agentReport(query) {
  const { from, to } = parseRange({ ...query, group: 'month' });
  const { rows } = await db.query(`
    WITH range AS (
      SELECT ($1::date)::timestamp AT TIME ZONE '${TZ}' AS f, ($2::date + 1)::timestamp AT TIME ZONE '${TZ}' AS t
    )
    SELECT a.id, a.telegram_id, a.first_name, a.username, a.phone, a.ref_code, a.agent_rate_pct, a.main_cents, a.bonus_cents, a.banned,
      (SELECT COUNT(*) FROM users p WHERE p.referred_by = a.id) AS players,
      (SELECT COUNT(*) FROM users p, range WHERE p.referred_by = a.id AND p.created_at >= range.f AND p.created_at < range.t) AS new_players,
      (SELECT COUNT(DISTINCT b.user_id) FROM bets b JOIN users p ON p.id = b.user_id, range
        WHERE p.referred_by = a.id AND b.status <> 'refunded' AND b.created_at >= range.f AND b.created_at < range.t) AS active_players,
      (SELECT COALESCE(SUM(b.amount_cents),0) FROM bets b JOIN users p ON p.id = b.user_id, range
        WHERE p.referred_by = a.id AND b.status <> 'refunded' AND b.created_at >= range.f AND b.created_at < range.t) AS stakes,
      (SELECT COALESCE(SUM(d.amount_cents),0) FROM deposits d JOIN users p ON p.id = d.user_id, range
        WHERE p.referred_by = a.id AND d.status = 'approved' AND d.decided_at >= range.f AND d.decided_at < range.t) AS deposits,
      (SELECT COALESCE(SUM(l.amount_cents),0) FROM ledger l, range
        WHERE l.user_id = a.id AND l.kind = 'agent_commission' AND l.created_at >= range.f AND l.created_at < range.t) AS commission,
      (SELECT COALESCE(SUM(l.amount_cents),0) FROM ledger l WHERE l.user_id = a.id AND l.kind = 'agent_commission') AS commission_all_time
    FROM users a
    WHERE a.is_agent
    ORDER BY commission DESC, stakes DESC, a.id`, [from, to]);
  const agents = rows.map(a => ({
    ...a,
    agent_rate_pct: Number(a.agent_rate_pct),
    players: n(a.players), new_players: n(a.new_players), active_players: n(a.active_players),
    stakes: n(a.stakes), deposits: n(a.deposits), commission: n(a.commission), commission_all_time: n(a.commission_all_time)
  }));
  return { from, to, agents };
}

module.exports = { periodReport, moneyCheck, agentReport, parseRange, TZ };
