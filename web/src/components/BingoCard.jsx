import { LETTERS } from '../cards';

/**
 * A 5×5 cartela. `called` is a Set of called numbers; `win` is a Set of "r-c" cells in a winning line.
 */
export default function BingoCard({ card, called, win, size = 'md', title, badge, dimmed, lastNumber }) {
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
            const marked = free || (called && called.has(value));
            const inWin = win && win.has(`${r}-${c}`);
            const isLast = lastNumber && value === lastNumber;
            return (
              <div
                key={`${r}-${c}`}
                className={`bingo-cell ${marked ? 'marked' : ''} ${inWin ? 'win' : ''} ${free ? 'free' : ''} ${isLast ? 'last' : ''}`}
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
