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
import { playEffect, playNumber, preloadVoice, setSoundEnabled, soundEnabled, prepareNumber } from '../audio';
import BingoCard from '../components/BingoCard';
import CallWheel from '../components/CallWheel';
import AdSlot from '../components/AdBanner';
import WalletPill from '../components/WalletPill';
import { IconBack, IconLock, IconSound } from '../components/Icons';

const initial = { state: null, mine: null, result: null, cancelled: null, error: null };

// Every phone shows and announces a called number at the server's call time plus this delay. Phones whose
// network brings the call in sooner wait a little; so a fast and a slow phone show it at the same moment.
// A call that arrives later than this (a very slow network) is shown at once.
const PLAYOUT_MS = 450; // keep equal to the server's AUTO_CLAIM_DELAY_MS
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
  const [tickMode, setTickMode] = useTickMode();
  const tickModeRef = useRef(tickMode);
  mineRef.current = s.mine;
  voiceRef.current = me.user.voice;
  tickModeRef.current = tickMode;

  // Keep the countdown honest even if the phone clock is wrong.
  useEffect(() => { api.get('/api/rooms').then(d => syncClock(d.now)).catch(() => {}); }, []);
  // Have this player's voice ready before the first ball.
  useEffect(() => { preloadVoice(me.user.voice); }, [me.user.voice]);

  useEffect(() => {
    if (!socket) return undefined;
    const join = async () => {
      const reply = await emitAck(socket, 'join_room', { roomId });
      if (reply.ok) {
        dispatch({ type: 'JOINED', state: reply.state, mine: reply.mine });
        // Tell the room whether to call BINGO for this player (sent again after every reconnect).
        socket.emit('set_auto', { roomId, enabled: tickModeRef.current === 'auto' }, () => {});
      } else dispatch({ type: 'ERROR', error: reply.code === 'NO_ROOM' ? t('room.notFound') : errorText(t, reply) });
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
      // Get the voice ready while the number waits for its moment, so sound and picture land together.
      if (wait) prepareNumber(voiceRef.current, data.number);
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
    const onDq = mineRoom(data => dispatch({ type: 'DISQUALIFIED', data }));
    const onAuto = mineRoom(() => { haptic('success'); toast(`⚡ ${t('room.autoClaimed')}`, 'success'); });

    socket.on('connect', join);
    socket.on('room_state', onState);
    socket.on('cards_update', onCards);
    socket.on('number_called', onNumber);
    socket.on('claim_window', onWindow);
    socket.on('round_result', onResult);
    socket.on('round_cancelled', onCancelled);
    socket.on('card_disqualified', onDq);
    socket.on('auto_bingo', onAuto);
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
      socket.off('auto_bingo', onAuto);
      socket.emit('leave_room', { roomId }, () => {});
    };
  }, [socket, roomId, t, toast]);

  // A tapped cartela changes colour at once; the server's answer confirms it, or puts it back with the reason.
  const [picking, setPicking] = useState({});
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  const toggleCard = useCallback(async cardId => {
    const now = pickingRef.current;
    if (now[cardId]) return;
    const mine = s.mine && s.mine.cards.some(c => c.cardId === cardId);
    if (!mine) {
      const adds = Object.values(now).filter(v => v === 'add').length;
      const removes = Object.values(now).filter(v => v === 'remove').length;
      const max = s.state ? s.state.maxCardsPerUser : 4;
      if ((s.mine ? s.mine.cards.length : 0) + adds - removes >= max) {
        haptic('error');
        return toast(errorText(t, { code: 'MAX_CARDS', params: { max } }), 'error');
      }
    }
    haptic('light');
    const mark = value => setPicking(p => {
      const next = { ...p };
      if (value) next[cardId] = value; else delete next[cardId];
      return next;
    });
    mark(mine ? 'remove' : 'add');
    const reply = await emitAck(socket, mine ? 'deselect_card' : 'select_card', { roomId, cardId });
    if (reply.ok) dispatch({ type: 'MINE', mine: reply.mine });
    else { haptic('error'); toast(errorText(t, reply), 'error'); }
    mark(null);
  }, [s.mine, s.state, socket, roomId, toast, t]);

  // The numbers the player ticked on each cartela this round. Kept for the round, even if the app reloads.
  const [ticks, toggleTick, replaceTicks] = useTicks(s.mine && s.mine.roundId);
  const calledNow = s.state && s.state.round ? s.state.round.called : null;
  // In auto mode every called number on the player's cartelas counts as ticked, on top of any they ticked by
  // hand. The server checks a claim the same way in both modes: only numbers really called count.
  const marks = useMemo(() => {
    if (tickMode !== 'auto' || !s.mine || !calledNow) return ticks;
    const called = new Set(calledNow);
    const out = { ...ticks };
    for (const c of s.mine.cards) {
      out[c.cardId] = [...new Set([...(ticks[c.cardId] || []), ...c.card.flat().filter(n => n && called.has(n))])];
    }
    return out;
  }, [tickMode, s.mine, calledNow, ticks]);
  const chooseTickMode = useCallback(mode => {
    haptic('light');
    // Going back to manual keeps what auto had ticked, so no cell is suddenly unmarked mid-game.
    if (mode === 'manual' && tickMode === 'auto') replaceTicks(marks);
    setTickMode(mode);
    socket.emit('set_auto', { roomId, enabled: mode === 'auto' }, () => {});
  }, [tickMode, marks, replaceTicks, setTickMode, socket, roomId]);
  const tick = useCallback((cardId, n) => {
    const already = (ticks[cardId] || []).includes(n);
    if (!already && !(calledNow || []).includes(n)) {
      haptic('error');
      return toast(t('room.notCalled', { n }), 'error');
    }
    haptic('light');
    toggleTick(cardId, n);
  }, [ticks, calledNow, toggleTick, toast, t]);

  // One BINGO button: the server checks every cartela the player still has in the round.
  const claim = useCallback(async () => {
    haptic('heavy');
    const cards = {};
    for (const c of (s.mine ? s.mine.cards : [])) if (!c.disqualified) cards[c.cardId] = marks[c.cardId] || [];
    const reply = await emitAck(socket, 'claim', { roomId, cards });
    if (!reply.ok) return toast(errorText(t, reply), 'error');
    const r = reply.result;
    if (r.status === 'accepted') { haptic('success'); toast(t('room.claimAccepted'), 'success'); }
    else if (r.status === 'late') { haptic('error'); toast(t('room.dq.late'), 'error'); }
    else if (r.status === 'disqualified') {
      haptic('error');
      toast(t('room.dq.all'), 'error');
      for (const cardId of r.cardIds || [r.cardId]) dispatch({ type: 'DISQUALIFIED', data: { roundId: s.mine.roundId, cardId } });
    }
  }, [socket, roomId, toast, t, s.mine, marks]);

  const toggleSound = () => { setSoundEnabled(!sound); setSound(!sound); };

  const { state, mine, result, cancelled, error } = s;
  const round = state && state.round;

  let body;
  if (error) body = <div className="center-msg"><p className="error-text">{error}</p><Link className="btn" to="/">{t('common.back')}</Link></div>;
  else if (!state) body = <div className="center-msg"><div className="spinner" /></div>;
  else if (!state.enabled || !round) body = <div className="center-msg"><p>{t('room.closed')}</p></div>;
  else if (result) body = <ResultView result={result} mine={mine} t={t} />;
  else if (cancelled) body = <CancelledView reason={cancelled.reason} t={t} />;
  else if (round.status === 'selecting') body = <PickView state={state} mine={mine} picking={picking} t={t} onToggle={toggleCard} tickMode={tickMode} onTickMode={chooseTickMode} />;
  else if (round.status === 'playing') body = <GameView state={state} mine={mine} t={t} onClaim={claim} marks={marks} onTick={tickMode === 'auto' ? null : tick} tickMode={tickMode} onTickMode={chooseTickMode} />;
  else body = (
    <div className="waiting-next">
      <AdSlot roomId={state.roomId} t={t} />
      <div className="center-msg"><div className="spinner" /><p className="muted">{t('room.waitingNext')}</p></div>
    </div>
  );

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

function PickView({ state, mine, picking, t, onToggle, tickMode, onTickMode }) {
  const now = useNow(250);
  const round = state.round;
  // The player's cartelas as they will be once the taps on the way to the server are confirmed.
  const mineIds = useMemo(() => {
    const ids = new Set(mine ? mine.cards.map(c => c.cardId) : []);
    for (const [id, action] of Object.entries(picking)) {
      if (action === 'add') ids.add(Number(id)); else ids.delete(Number(id));
    }
    return ids;
  }, [mine, picking]);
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
      <AdSlot roomId={state.roomId} t={t} />
      <div className="pick-info">
        <strong>{t('room.pickTitle', { max: state.maxCardsPerUser })}</strong>
        <span className="muted small">
          {t('room.perCartela', { amount: birr(state.stakeCents) })} · {t('room.selected', { n: mineIds.size, max: state.maxCardsPerUser })}
        </span>
        <span className="muted small">{t('room.tapHint')}</span>
      </div>
      <TickSwitch mode={tickMode} onChange={onTickMode} t={t} />
      <p className="muted small tick-rules">{tickMode === 'auto' ? `⚡ ${t('room.tickAutoHint')}` : `✋ ${t('room.tickRules')}`}</p>
      <div className="cartela-grid">
        {CARD_IDS.map(id => {
          const isMine = mineIds.has(id);
          const isTaken = taken.has(id) && !isMine;
          return (
            <button
              key={id}
              className={`cartela-num ${isMine ? 'mine' : ''} ${isTaken ? 'taken' : ''} ${previewId === id ? 'previewing' : ''} ${picking[id] ? 'saving' : ''}`}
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

function GameView({ state, mine, t, onClaim, marks, onTick, tickMode, onTickMode }) {
  const now = useNow(250);
  const round = state.round;
  const called = useMemo(() => new Set(round.called), [round.called]);
  const last = round.called[round.called.length - 1];
  const cards = mine ? mine.cards : [];
  const windowOpen = round.claimWindowEndsAt && round.claimWindowEndsAt > now;
  const renderCard = c => (
    <div key={c.cardId} className="my-card">
      <BingoCard
        card={c.card}
        called={called}
        marks={new Set(marks[c.cardId] || [])}
        onTick={c.disqualified || !onTick ? null : n => onTick(c.cardId, n)}
        size="sm"
        dimmed={c.disqualified}
        title={t('room.cartela', { id: c.cardId })}
        badge={c.disqualified ? <span className="badge badge-red">{t('room.disqualified')}</span> : null}
      />
    </div>
  );

  return (
    <div className="game">
      <div className="game-top">
        <CallWheel called={round.called} />
        <div className="game-side">
          <div className="stats-grid two">
            <StatBox label={t('room.prize')} value={birr(round.prizeCents)} accent />
            <StatBox label={t('room.call')} value={`${round.called.length}/75`} />
            <StatBox label={t('room.players')} value={round.playerCount} />
            <StatBox label={t('room.cartelas')} value={round.cardCount} />
          </div>
          {cards.length > 0 && <TickSwitch mode={tickMode} onChange={onTickMode} t={t} />}
        </div>
      </div>
      {!last && <p className="muted small center">{t('room.waitingFirst')}</p>}

      {windowOpen && <div className="claim-banner">🎉 {t('room.claimWindow')}</div>}

      {/* Up to three cartelas sit beside the called-numbers board; a fourth goes under the board, where there
          is room, so all four show without scrolling sideways. From three cartelas on they are drawn smaller. */}
      <div className={`game-body ${cards.length >= 3 ? 'compact' : ''}`}>
        <div className="game-left">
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
          {cards.slice(3).map(renderCard)}
        </div>

        <div className="my-cards">
          {!cards.length && <div className="watching card">👀 {t('room.watching')}</div>}
          {cards.slice(0, 3).map(renderCard)}
        </div>
      </div>
      {/* In Auto, the bar at the bottom already says BINGO is called for the player. */}
      {cards.length > 0 && tickMode !== 'auto' && <p className="muted tiny center">✋ {t('room.tickRules')}</p>}

      {/* Pinned to the bottom of the screen, so BINGO is in reach the moment a number completes a line, even on
          small phones where the cartelas sit below the called-numbers board. One button checks every cartela. */}
      {cards.some(c => !c.disqualified) && (
        <div className={`claim-dock ${windowOpen ? 'hot' : ''}`}>
          {tickMode === 'auto'
            ? <div className="auto-bingo">⚡ {t('room.strictAuto')}</div>
            : <button className="btn bingo-btn" disabled={!last} onClick={onClaim}>{t('room.bingo')}</button>}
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
  const save = useCallback(next => {
    if (key) { try { sessionStorage.setItem(key, JSON.stringify(next)); } catch { /* storage full or blocked */ } }
  }, [key]);
  const toggle = useCallback((cardId, n) => {
    setTicks(prev => {
      const list = new Set(prev[cardId] || []);
      if (list.has(n)) list.delete(n); else list.add(n);
      const next = { ...prev, [cardId]: [...list] };
      save(next);
      return next;
    });
  }, [save]);
  const replace = useCallback(next => { setTicks(next); save(next); }, [save]);
  return [ticks, toggle, replace];
}

/** The player's choice of ticking by hand or automatically. Remembered on this phone for every room. */
const TICK_MODE_KEY = 'bingo_tick_mode';
function useTickMode() {
  const [mode, setMode] = useState(() => {
    try { return localStorage.getItem(TICK_MODE_KEY) === 'auto' ? 'auto' : 'manual'; } catch { return 'manual'; }
  });
  const choose = useCallback(next => {
    setMode(next);
    try { localStorage.setItem(TICK_MODE_KEY, next); } catch { /* storage blocked */ }
  }, []);
  return [mode, choose];
}

function TickSwitch({ mode, onChange, t }) {
  return (
    <div className="tick-switch" role="radiogroup">
      {['manual', 'auto'].map(m => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={mode === m}
          className={mode === m ? 'active' : ''}
          onClick={() => mode !== m && onChange(m)}
        >
          {t(m === 'auto' ? 'room.tickAuto' : 'room.tickManual')}
        </button>
      ))}
    </div>
  );
}
