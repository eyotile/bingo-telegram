import { useMemo, useState } from 'react';
import { birr } from '../format';
import { letterFor } from '../cards';
import BingoCard from '../components/BingoCard';
import { Loading, useAdminData } from './common';

function playerName(p) {
  return `${p.firstName || 'Player'}${p.username ? ` @${p.username}` : ''}`;
}

/** Watch every room as it plays: numbers called and every cartela with how close it is to winning. View only. */
export default function LivePanel() {
  const { data, error } = useAdminData('/live', 1500);
  const [roomId, setRoomId] = useState(null);
  const rooms = data ? data.rooms : [];
  const room = rooms.find(r => r.roomId === roomId) || rooms.find(r => r.cards.length) || rooms[0];
  const called = useMemo(() => new Set(room ? room.called : []), [room]);
  if (!data) return <Loading error={error} />;

  const last = room && room.called[room.called.length - 1];
  const players = room ? new Set(room.cards.map(c => c.userId)).size : 0;

  return (
    <div className="stack live">
      <p className="notice notice-info">
        View only. Upcoming numbers are never shown here, not even to the owner, so nobody can know or change who wins.
      </p>
      <div className="chip-select">
        {rooms.map(r => (
          <button key={r.roomId} className={room && r.roomId === room.roomId ? 'active' : ''} onClick={() => setRoomId(r.roomId)}>
            {r.name} · {r.status === 'playing' ? `🔴 ${r.calledCount}/75` : r.status === 'selecting' ? `picking (${r.cardCount})` : r.status}
          </button>
        ))}
      </div>

      {room && (
        <>
          <div className="admin-stats">
            <div className="stat"><span className="stat-label">Status</span><span className="stat-value">{room.status}</span></div>
            <div className="stat"><span className="stat-label">Round</span><span className="stat-value">{room.roundId ? `#${room.roundId}` : '—'}</span></div>
            <div className="stat"><span className="stat-label">Players</span><span className="stat-value">{players}</span></div>
            <div className="stat"><span className="stat-label">Cartelas</span><span className="stat-value">{room.cards.length}</span></div>
            <div className="stat"><span className="stat-label">Pot</span><span className="stat-value">{birr(room.potCents || 0)} ETB</span></div>
            <div className="stat accent"><span className="stat-label">Prize</span><span className="stat-value">{birr(room.prizeCents || 0)} ETB</span></div>
          </div>

          <div className="card">
            <div className="row-between">
              <h3>Numbers called ({room.called.length}/75)</h3>
              {last && <span className={`mini-ball big letter-${letterFor(last)}`}>{last}</span>}
            </div>
            <div className="called-list">
              {room.called.length
                ? room.called.map(n => <span key={n} className={`mini-ball letter-${letterFor(n)}`}>{n}</span>)
                : <span className="muted small">No numbers yet.</span>}
            </div>
          </div>

          <h3 className="section-title">Cartelas, closest to winning first</h3>
          {!room.cards.length && <p className="empty">Nobody has picked a cartela in this round yet.</p>}
          <div className="live-cards">
            {room.cards.map(c => (
              <div key={c.cardId} className={`live-card ${c.needed <= 1 ? 'hot' : ''} ${c.disqualified ? 'dq' : ''}`}>
                <div className="live-card-head">
                  <div>
                    <strong>{playerName(c.player)}</strong>
                    <span className="tiny muted">{c.player.phone || ''}</span>
                  </div>
                  <span className={`chip ${c.needed === 0 ? 'chip-won' : c.needed === 1 ? 'chip-pending' : ''}`}>
                    {c.disqualified ? 'disqualified' : c.needed === 0 ? 'BINGO' : `${c.needed} to go`}
                  </span>
                </div>
                <BingoCard card={c.card} called={called} lastNumber={last} size="sm" dimmed={c.disqualified}
                  title={`Cartela #${c.cardId}`} badge={c.claimed ? <span className="badge badge-gold">claimed</span> : null} />
              </div>
            ))}
          </div>
          {room.seedHash && <p className="muted tiny">Round commitment: <code>{room.seedHash}</code></p>}
        </>
      )}
    </div>
  );
}
