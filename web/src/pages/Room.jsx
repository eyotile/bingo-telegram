import { RulesButton } from '../components/Rules';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, clockMeasured, serverNow, syncClock } from '../api';
import { emitAck, useApp, useToast } from '../store';
import { errorText } from '../i18n';
import { CARDS, CARD_IDS, LETTERS, letterFor } from '../cards';
import { birr, seconds } from '../format';
import { useNow } from '../hooks';
import { haptic } from '../telegram';
import { playEffect, playNumber, preloadVoice, setSoundEnabled, soundEnabled } from '../audio';
import BingoCard from '../components/BingoCard';
import CallWheel from '../components/CallWheel';
import WalletPill from '../components/WalletPill';
import { IconBack, IconLock, IconSound } from '../components/Icons';

const initial = { state: null, mine: null, result: null, cancelled: null, error: null };

// Every phone shows and announces a called number at the server's call time plus this delay. Phones whose
// network brings the call in sooner wait a little; so a fast and a slow phone show it at the same moment.
// A call that arrives later than this (a very slow network) is shown at once.
const PLAYOUT_MS = 700;
function playoutDelay(at) {
  if (!Number.isFinite(at) || !clockMeasured()) return 0;
  return Math.min(Math.max(at + PLAYOUT_MS - serverNow(), 0), PLAYOUT_MS);
}

function reducer(s, action) {
  switch (action.type) {
    case 'JOINED':
      return { ...s, state: action.state, mine: action.mine, error: null };
    case 'ERROR':
      return { ...s, error: action.error };
    case 'ROOM_STATE': {
      const next = action.state;
      const oldId = s.state && s.state.round ? s.state.round.id : null;
      const newId = next.round ? next.round.id : null;
      if (oldId !== newId) {
        return { ...s, state: next, mine: { roundId: newId, cards: [], autoClaim: s.mine ? s.mine.autoClaim : true }, result: null, cancelled: null };
      }
      return { ...s, state: next };
    }
    case 'CARDS_UPDATE': {
      const round = s.state && s.state.round;
      if (!round || round.id !== action.data.roundId) return s;
      const { taken, cardCount, playerCount, potCents, feePercent, prizeCents } = action.data;
      return { ...s, state: { ...s.state, round: { ...round, taken, cardCount, playerCount, potCents, feePercent, prizeCents } } };
    }
    case 'NUMBER_CALLED': {
      const round = s.state && s.state.round;
      if (!round || round.id !== action.data.roundId || round.called.length >= action.data.index) return s;
      return { ...s, state: { ...s.state, round: { ...round, status: 'playing', called: [...round.called, action.data.number] } } };
    }
    case 'CLAIM_WINDOW': {
      const round = s.state && s.state.round;
      if (!round || round.id !== action.data.roundId) return s;
      return { ...s, state: { ...s.state, round: { ...round, claimWindowEndsAt: action.data.endsAt } } };
    }
    case 'RESULT': {
      const round = s.state && s.state.round;
      if (!round || round.id !== action.data.roundId) return s;
      return { ...s, result: action.data, state: { ...s.state, round: { ...round, status: 'finished', called: action.data.called } } };
    }
    case 'CANCELLED': {
      const round = s.state && s.state.round;
      if (!round || round.id !== action.data.roundId) return s;
      return { ...s, cancelled: action.data, state: { ...s.state, round: { ...round, status: 'cancelled' } } };
    }
    case 'MINE':
      if (s.state && s.state.round && action.mine.roundId !== s.state.round.id) return s;
      return { ...s, mine: action.mine };
    case 'DISQUALIFIED': {
      if (!s.mine || s.mine.roundId !== action.data.roundId) return s;
      return { ...s, mine: { ...s.mine, cards: s.mine.cards.map(c => (c.cardId === action.data.cardId ? { ...c, disqualified: true } : c)) } };
    }
    default:
      return s;
  }
}

export default function Room() {
  const { roomId: rawId } = useParams();
  const roomId = Number(rawId);
  const { t, socket, me } = useApp();
  const toast = useToast();
  const navigate = useNavigate();
  const [s, dispatch] = useReducer(reducer, initial);
  const [sound, setSound] = useState(soundEnabled());
  const mineRef = useRef(null);
  const voiceRef = useRef(me.user.voice);
  mineRef.current = s.mine;
  voiceRef.current = me.user.voice;

  // Keep the countdown honest even if the phone clock is wrong.
  useEffect(() => { api.get('/api/rooms').then(d => syncClock(d.now)).catch(() => {}); }, []);
  // Have this player's voice ready before the first ball.
  useEffect(() => { preloadVoice(me.user.voice); }, [me.user.voice]);

  useEffect(() => {
    if (!socket) return undefined;
    const join = async () => {
      const reply = await emitAck(socket, 'join_room', { roomId });
      if (reply.ok) dispatch({ type: 'JOINED', state: reply.state, mine: reply.mine });
      else dispatch({ type: 'ERROR', error: reply.code === 'NO_ROOM' ? t('room.notFound') : errorText(t, reply) });
    };
    const mineRoom = handler => data => { if (data && data.roomId === roomId) handler(data); };
    const onState = mineRoom(state => dispatch({ type: 'ROOM_STATE', state }));
    const onCards = mineRoom(data => dispatch({ type: 'CARDS_UPDATE', data }));
    const pending = new Set();
    const onNumber = mineRoom(data => {
      const show = () => {
        dispatch({ type: 'NUMBER_CALLED', data });
        playNumber(voiceRef.current, data.number);
      };
      const wait = playoutDelay(data.at);
      if (!wait) return show();
      const timer = setTimeout(() => { pending.delete(timer); show(); }, wait);
      pending.add(timer);
      return undefined;
    });
    // Telegram pauses a mini app in the background; when it comes back, fetch the room as it is now.
    const onVisible = () => { if (document.visibilityState === 'visible' && socket.connected) join(); };
    document.addEventListener('visibilitychange', onVisible);
    const onWindow = mineRoom(data => dispatch({ type: 'CLAIM_WINDOW', data }));
    const onResult = mineRoom(data => {
      dispatch({ type: 'RESULT', data });
      const mine = mineRef.current;
      const won = mine && data.winners.some(w => mine.cards.some(c => c.cardId === w.cardId));
      playEffect('win');
      if (won) haptic('success');
    });
    const onCancelled = mineRoom(data => dispatch({ type: 'CANCELLED', data }));
    const onDq = mineRoom(data => {
      dispatch({ type: 'DISQUALIFIED', data });
      haptic('error');
      toast(`${t('room.cartela', { id: data.cardId })}: ${t(`room.dq.${data.reason}`)}`, 'error');
    });

    socket.on('connect', join);
    socket.on('room_state', onState);
    socket.on('cards_update', onCards);
    socket.on('number_called', onNumber);
    socket.on('claim_window', onWindow);
    socket.on('round_result', onResult);
    socket.on('round_cancelled', onCancelled);
    socket.on('card_disqualified', onDq);
    if (socket.connected) join();
    return () => {
      pending.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onVisible);
      socket.off('connect', join);
      socket.off('room_state', onState);
      socket.off('cards_update', onCards);
      socket.off('number_called', onNumber);
      socket.off('claim_window', onWindow);
      socket.off('round_result', onResult);
      socket.off('round_cancelled', onCancelled);
      socket.off('card_disqualified', onDq);
      socket.emit('leave_room', { roomId }, () => {});
    };
  }, [socket, roomId, t, toast]);

  const toggleCard = useCallback(async cardId => {
    const mine = s.mine && s.mine.cards.some(c => c.cardId === cardId);
    haptic('light');
    const reply = await emitAck(socket, mine ? 'deselect_card' : 'select_card', { roomId, cardId });
    if (reply.ok) dispatch({ type: 'MINE', mine: reply.mine });
    else { haptic('error'); toast(errorText(t, reply), 'error'); }
  }, [s.mine, socket, roomId, toast, t]);

  // The numbers the player ticked on each cartela this round. Kept for the round, even if the app reloads.
  const [ticks, toggleTick] = useTicks(s.mine && s.mine.roundId);
  const calledNow = s.state && s.state.round ? s.state.round.called : null;
  const tick = useCallback((cardId, n) => {
    const already = (ticks[cardId] || []).includes(n);
    if (!already && !(calledNow || []).includes(n)) {
      haptic('error');
      return toast(t('room.notCalled', { n }), 'error');
    }
    haptic('light');
    toggleTick(cardId, n);
  }, [ticks, calledNow, toggleTick, toast, t]);

  const claim = useCallback(async cardId => {
    haptic('heavy');
    const reply = await emitAck(socket, 'claim', { roomId, cardId, marks: ticks[cardId] || [] });
    if (!reply.ok) return toast(errorText(t, reply), 'error');
    const r = reply.result;
    if (r.status === 'accepted') { haptic('success'); toast(t('room.claimAccepted'), 'success'); }
    else if (r.status === 'disqualified') {
      dispatch({ type: 'DISQUALIFIED', data: { roundId: s.mine.roundId, cardId } });
    }
  }, [socket, roomId, toast, t, s.mine, ticks]);

  const toggleSound = () => { setSoundEnabled(!sound); setSound(!sound); };

  const { state, mine, result, cancelled, error } = s;
  const round = state && state.round;

  let body;
  if (error) body = <div className="center-msg"><p className="error-text">{error}</p><Link className="btn" to="/">{t('common.back')}</Link></div>;
  else if (!state) body = <div className="center-msg"><div className="spinner" /></div>;
  else if (!state.enabled || !round) body = <div className="center-msg"><p>{t('room.closed')}</p></div>;
  else if (result) body = <ResultView result={result} mine={mine} t={t} />;
  else if (cancelled) body = <CancelledView reason={cancelled.reason} t={t} />;
  else if (round.status === 'selecting') body = <PickView state={state} mine={mine} t={t} onToggle={toggleCard} />;
  else if (round.status === 'playing') body = <GameView state={state} mine={mine} t={t} onClaim={claim} ticks={ticks} onTick={tick} />;
  else body = <div className="center-msg"><div className="spinner" /><p className="muted">{t('room.waitingNext')}</p></div>;

  return (
    <div className="room">
      <header className="room-header">
        <button className="icon-btn" onClick={() => navigate('/')} aria-label={t('common.back')}><IconBack /></button>
        <div className="room-title">
          <strong>{state ? state.name : '…'}</strong>
        </div>
        <WalletPill compact avatar={false} />
        <RulesButton room={state} className="compact" />
        <button className="icon-btn" onClick={toggleSound} aria-label={t('room.sound')}><IconSound off={!sound} /></button>
      </header>
      {body}
    </div>
  );
}

function StatBox({ label, value, accent }) {
  return (
    <div className={`stat ${accent ? 'accent' : ''}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">{value}</span>
    </div>
  );
}

function PickView({ state, mine, t, onToggle }) {
  const now = useNow(250);
  const round = state.round;
  const mineIds = useMemo(() => new Set(mine ? mine.cards.map(c => c.cardId) : []), [mine]);
  const taken = useMemo(() => new Set(round.taken), [round.taken]);
  const [preview, setPreview] = useState(null);
  const remaining = round.selectingEndsAt - now;
  const previewId = preview || (mine && mine.cards.length ? mine.cards[mine.cards.length - 1].cardId : null);

  return (
    <div className="pick">
      <div className="pick-top">
        <div className={`countdown ${remaining < 10000 ? 'urgent' : ''}`}>
          <span className="countdown-num">{seconds(remaining)}</span>
          <span className="countdown-label">{t('room.startsIn')}</span>
        </div>
        <div className="stats-grid three">
          <StatBox label={t('room.prize')} value={birr(round.prizeCents)} accent />
          <StatBox label={t('room.players')} value={round.playerCount} />
          <StatBox label={t('room.cartelas')} value={round.cardCount} />
        </div>
      </div>
      <div className="pick-info">
        <strong>{t('room.pickTitle', { max: state.maxCardsPerUser })}</strong>
        <span className="muted small">
          {t('room.perCartela', { amount: birr(state.stakeCents) })} · {t('room.selected', { n: mineIds.size, max: state.maxCardsPerUser })}
        </span>
        <span className="muted small">{t('room.tapHint')}</span>
      </div>
      <p className="muted small tick-rules">✋ {t('room.tickRules')}</p>
      <div className="cartela-grid">
        {CARD_IDS.map(id => {
          const isMine = mineIds.has(id);
          const isTaken = taken.has(id) && !isMine;
          return (
            <button
              key={id}
              className={`cartela-num ${isMine ? 'mine' : ''} ${isTaken ? 'taken' : ''} ${previewId === id ? 'previewing' : ''}`}
              disabled={isTaken}
              onClick={() => { setPreview(id); onToggle(id); }}
            >
              {id}
            </button>
          );
        })}
      </div>
      {previewId && (
        <div className="preview">
          <BingoCard
            card={CARDS.get(previewId)}
            title={t('room.cartela', { id: previewId })}
            badge={mineIds.has(previewId) ? <span className="badge badge-gold">{t('room.yours')}</span> : null}
            size="md"
          />
        </div>
      )}
      <p className="muted small center seed-line">{t('room.seedHash')}: <code>{round.seedHash.slice(0, 16)}…</code></p>
    </div>
  );
}

function GameView({ state, mine, t, onClaim, ticks, onTick }) {
  const now = useNow(250);
  const round = state.round;
  const called = useMemo(() => new Set(round.called), [round.called]);
  const last = round.called[round.called.length - 1];
  const cards = mine ? mine.cards : [];
  const windowOpen = round.claimWindowEndsAt && round.claimWindowEndsAt > now;

  return (
    <div className="game">
      <div className="game-top">
        <CallWheel called={round.called} />
        <div className="stats-grid two">
          <StatBox label={t('room.prize')} value={birr(round.prizeCents)} accent />
          <StatBox label={t('room.call')} value={`${round.called.length}/75`} />
          <StatBox label={t('room.players')} value={round.playerCount} />
          <StatBox label={t('room.cartelas')} value={round.cardCount} />
        </div>
      </div>
      {!last && <p className="muted small center">{t('room.waitingFirst')}</p>}

      {windowOpen && <div className="claim-banner">🎉 {t('room.claimWindow')}</div>}

      <div className="game-body">
        <div className="board" aria-label={t('room.calledNumbers')}>
          {LETTERS.map((letter, col) => (
            <div key={letter} className="board-col">
              <div className={`board-head head-${col}`}>{letter}</div>
              {Array.from({ length: 15 }, (_, i) => col * 15 + i + 1).map(n => (
                <div key={n} className={`board-cell ${called.has(n) ? 'on' : ''} ${n === last ? 'last' : ''}`}>{n}</div>
              ))}
            </div>
          ))}
        </div>

        <div className="my-cards">
          {!cards.length && <div className="watching card">👀 {t('room.watching')}</div>}
          {cards.map(c => (
            <div key={c.cardId} className="my-card">
              <BingoCard
                card={c.card}
                called={called}
                marks={new Set(ticks[c.cardId] || [])}
                onTick={c.disqualified ? null : n => onTick(c.cardId, n)}
                size="sm"
                dimmed={c.disqualified}
                title={t('room.cartela', { id: c.cardId })}
                badge={c.disqualified ? <span className="badge badge-red">{t('room.disqualified')}</span> : null}
              />
            </div>
          ))}
          {cards.length > 0 && <p className="muted tiny center">✋ {t('room.tickRules')}</p>}
        </div>
      </div>

      {/* Pinned to the bottom of the screen, so the button is in reach the moment a number completes a line,
          even on small phones where the cartelas sit below the called-numbers board. */}
      {cards.some(c => !c.disqualified) && (
        <div className={`claim-dock ${windowOpen ? 'hot' : ''}`}>
          {cards.filter(c => !c.disqualified).map(c => (
            <button key={c.cardId} className="btn bingo-btn" disabled={!last} onClick={() => onClaim(c.cardId)}>
              {t('room.bingo')}{cards.length > 1 && <small> #{c.cardId}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ResultView({ result, mine, t }) {
  const mineIds = new Set(mine ? mine.cards.map(c => c.cardId) : []);
  const youWon = result.winners.some(w => mineIds.has(w.cardId));
  const called = new Set(result.called);
  const last = result.called[result.called.length - 1];
  return (
    <div className="result">
      <div className={`result-banner ${youWon ? 'won' : ''}`}>
        <h2>{youWon ? `🏆 ${t('result.youWon')}` : `🎉 ${t('result.title')}`}</h2>
        {result.winners.length > 1 && <p>{t('result.shared', { n: result.winners.length })}</p>}
      </div>
      <div className="winners">
        {result.winners.map(w => {
          const win = new Set(w.lines.flat().map(([r, c]) => `${r}-${c}`));
          return (
            <div key={w.cardId} className={`winner ${mineIds.has(w.cardId) ? 'is-me' : ''}`}>
              <div className="winner-head">
                <strong>{t('result.won', { name: w.name })}</strong>
                <span className="prize-chip">{t('result.prize', { amount: birr(w.prizeCents) })}</span>
              </div>
              <BingoCard card={w.card} called={called} win={win} lastNumber={last} size="md" title={t('room.cartela', { id: w.cardId })} />
            </div>
          );
        })}
      </div>
      <div className="card fairness">
        <strong className="fair-title"><IconLock /> {t('result.fair')}</strong>
        <p className="muted tiny">{t('result.seedHash')}</p>
        <code className="hash">{result.seedHash}</code>
        <p className="muted tiny">{t('result.seed')}</p>
        <code className="hash">{result.seed}</code>
        <Link className="btn btn-small" to={`/verify/${result.roundId}`}>{t('result.verify')}</Link>
      </div>
      <p className="muted center small">{t('result.next')}</p>
    </div>
  );
}

function CancelledView({ reason, t }) {
  return (
    <div className="center-msg">
      <div className="big-emoji">⏳</div>
      <p>{t(`room.cancelled.${reason}`)}</p>
      <p className="muted small">{t('room.refunded')}</p>
      <p className="muted small">{t('room.waitingNext')}</p>
    </div>
  );
}

/** Ticks per cartela for one round: { [cardId]: number[] }, saved in sessionStorage. */
function useTicks(roundId) {
  const key = roundId ? `ticks:${roundId}` : null;
  const [ticks, setTicks] = useState({});
  useEffect(() => {
    if (!key) { setTicks({}); return; }
    try { setTicks(JSON.parse(sessionStorage.getItem(key)) || {}); } catch { setTicks({}); }
  }, [key]);
  const toggle = useCallback((cardId, n) => {
    setTicks(prev => {
      const list = new Set(prev[cardId] || []);
      if (list.has(n)) list.delete(n); else list.add(n);
      const next = { ...prev, [cardId]: [...list] };
      if (key) { try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* storage full or blocked */ } }
      return next;
    });
  }, [key]);
  return [ticks, toggle];
}
