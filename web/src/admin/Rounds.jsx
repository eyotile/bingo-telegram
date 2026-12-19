import { useEffect, useState } from 'react';
import { adminApi } from '../api';
import { birr, dateTime } from '../format';
import Modal from '../components/Modal';
import { Loading, useAdminData } from './common';

export default function RoundsPanel() {
  const [roomId, setRoomId] = useState('');
  const rooms = useAdminData('/rooms');
  const { data, error } = useAdminData(`/rounds${roomId ? `?roomId=${roomId}` : ''}`, 10000);
  const [open, setOpen] = useState(null);
  const roomName = id => rooms.data?.rooms.find(r => r.id === id)?.name || `#${id}`;

  return (
    <div className="stack">
      <label className="inline">
        Room
        <select value={roomId} onChange={e => setRoomId(e.target.value)}>
          <option value="">All rooms</option>
          {rooms.data?.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      </label>
      {!data ? <Loading error={error} /> : !data.rounds.length ? <p className="empty">No rounds yet.</p> : (
        <div className="table-wrap">
          <table className="table clickable">
            <thead><tr><th>Round</th><th>Room</th><th>Status</th><th>Players</th><th>Cartelas</th><th>Calls</th><th>Pot</th><th>Cut</th><th>Prize</th><th>Ended</th></tr></thead>
            <tbody>
              {data.rounds.map(r => (
                <tr key={r.id} onClick={() => setOpen(r.id)}>
                  <td>{r.id}</td>
                  <td>{roomName(r.room_id)}</td>
                  <td>{r.status}{r.cancel_reason ? ` (${r.cancel_reason})` : ''}</td>
                  <td>{r.player_count}</td>
                  <td>{r.card_count}</td>
                  <td>{r.calls || 0}</td>
                  <td>{birr(r.pot_cents)}</td>
                  <td>{birr(r.fee_cents)} ({r.fee_percent}%)</td>
                  <td>{birr(r.prize_cents)}</td>
                  <td>{dateTime(r.ended_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {open && <RoundDetail id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function RoundDetail({ id, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { adminApi.get(`/rounds/${id}`).then(setData).catch(e => setError(e.message)); }, [id]);
  return (
    <Modal title={`Round #${id}`} onClose={onClose} wide>
      {!data ? <Loading error={error} /> : (
        <div className="stack">
          <div className="kv">
            <span>Status</span><b>{data.round.status}</b>
            <span>Seed hash</span><code className="hash">{data.round.seed_hash}</code>
            <span>Seed</span><code className="hash">{data.round.seed || '(not revealed yet)'}</code>
            <span>Called</span><b className="small">{(data.round.called || []).join(', ') || '—'}</b>
          </div>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Cartela</th><th>Player</th><th>Bet</th><th>From bonus</th><th>Status</th><th>Won</th></tr></thead>
              <tbody>
                {data.bets.map(b => (
                  <tr key={b.id}>
                    <td>{b.card_id}</td>
                    <td>{b.first_name}{b.username ? ` @${b.username}` : ''}</td>
                    <td>{birr(b.amount_cents)}</td>
                    <td>{birr(b.from_bonus_cents)}</td>
                    <td>{b.status}</td>
                    <td>{b.win_cents ? birr(b.win_cents) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Modal>
  );
}
