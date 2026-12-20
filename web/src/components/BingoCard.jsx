import { LETTERS } from '../cards';

/**
 * A 5×5 cartela. `called` is a Set of called numbers; `win` is a Set of "r-c" cells in a winning line.
 * In play, pass `marks` (the numbers the player ticked) and `onTick`: then only ticked cells are marked,
 * nothing is marked automatically, and tapping a number ticks or unticks it.
 */
export default function BingoCard({ card, called, win, size = 'md', title, badge, dimmed, lastNumber, marks, onTick }) {
  const tickMode = Boolean(marks);
  if (!card) return null;
  return (
    <div className={`bingo-card size-${size} ${dimmed ? 'dimmed' : ''}`}>
      {(title || badge) && (
        <div className="bingo-card-title">
          <span>{title}</span>
          {badge}
        </div>
      )}
      <div className="bingo-grid">
        {LETTERS.map((letter, i) => (
          <div key={letter} className={`bingo-head head-${i}`}>{letter}</div>
        ))}
        {card.map((row, r) =>
          row.map((value, c) => {
            const free = value === 0;
            const marked = free || (tickMode ? marks.has(value) : called && called.has(value));
            const inWin = win && win.has(`${r}-${c}`);
            const isLast = !tickMode && lastNumber && value === lastNumber;
            const tappable = tickMode && onTick && !free;
            return (
              <div
                key={`${r}-${c}`}
                className={`bingo-cell ${marked ? 'marked' : ''} ${inWin ? 'win' : ''} ${free ? 'free' : ''} ${isLast ? 'last' : ''} ${tappable ? 'tappable' : ''}`}
                {...(tappable ? {
                  role: 'button', tabIndex: 0, 'aria-pressed': marked,
                  onClick: () => onTick(value),
                  onKeyDown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onTick(value); } }
                } : {})}
              >
                {free ? '★' : value}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
