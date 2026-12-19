import { letterFor } from '../cards';

const SLOTS = 12;

/** A glossy bingo ball: coloured shell with a white face showing letter and number. */
export function Ball({ number, size = 'md' }) {
  if (!number) return <div className={`ball ball-${size} ball-empty`}><span className="ball-face">–</span></div>;
  const letter = letterFor(number);
  return (
    <div className={`ball ball-${size} letter-${letter}`} key={number}>
      <span className="ball-face">
        <span className="ball-letter">{letter}</span>
        <span className="ball-num">{number}</span>
      </span>
    </div>
  );
}

/**
 * The current call in the middle of a ring of the previous calls (newest at the top, going clockwise).
 */
export default function CallWheel({ called }) {
  const last = called[called.length - 1];
  const previous = called.slice(-SLOTS - 1, -1).reverse();
  return (
    <div className="wheel" aria-label={last ? `${letterFor(last)} ${last}` : ''}>
      <div className="wheel-ring">
        {Array.from({ length: SLOTS }, (_, i) => {
          const n = previous[i];
          const angle = (360 / SLOTS) * i;
          return (
            <span
              key={i}
              className={`wheel-chip ${n ? `letter-${letterFor(n)}` : 'empty'} ${i === 0 && n ? 'newest' : ''}`}
              style={{ transform: `rotate(${angle}deg) translateY(calc(var(--wheel-r) * -1))` }}
            >
              <span>{n || ''}</span>
            </span>
          );
        })}
      </div>
      <div className="wheel-hub">
        <Ball number={last} size="lg" />
      </div>
    </div>
  );
}
