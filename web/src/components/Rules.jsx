import { useState } from 'react';
import { useApp } from '../store';
import Modal from './Modal';

// Every room's winning lines unless the room says otherwise.
const DEFAULT_PATTERNS = { rows: true, columns: true, diagonals: true, corners: true };

// Cells (row, column) lit up in each little example card.
const EXAMPLES = {
  row: { key: 'rules.row', cells: [0, 1, 2, 3, 4].map(c => [2, c]), when: p => p.rows },
  column: { key: 'rules.column', cells: [0, 1, 2, 3, 4].map(r => [r, 1]), when: p => p.columns },
  diagonal: { key: 'rules.diagonal', cells: [0, 1, 2, 3, 4].map(i => [i, i]), when: p => p.diagonals },
  corners: { key: 'rules.corners', cells: [[0, 0], [0, 4], [4, 0], [4, 4]], when: p => p.corners }
};

/** A 5×5 mini cartela with one winning line lit. */
function LineExample({ cells, label }) {
  const lit = new Set(cells.map(([r, c]) => r * 5 + c));
  return (
    <figure className="line-example">
      <div className="mini-card" aria-hidden="true">
        {Array.from({ length: 25 }, (_, i) => (
          <span key={i} className={`${lit.has(i) ? 'lit' : ''} ${i === 12 ? 'free' : ''}`}>{i === 12 ? '★' : ''}</span>
        ))}
      </div>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

/**
 * The winning rules. Inside a room, `room` is its public state, so the lines, cartela limit and minimum
 * players shown are that room's own.
 */
export function RulesModal({ onClose, room }) {
  const { t } = useApp();
  const patterns = (room && room.patterns) || DEFAULT_PATTERNS;
  const max = (room && room.maxCardsPerUser) || 4;
  const min = (room && room.minPlayers) || 2;
  const sections = [
    ['✋', 'rules.claimTitle', t('rules.claim')],
    ['⚡', 'rules.autoTitle', t('rules.auto')],
    ['🥇', 'rules.firstTitle', t('rules.first')],
    ['❌', 'rules.wrongTitle', t('rules.wrong')],
    ['💰', 'rules.prizeTitle', t('rules.prize')],
    ['🎟️', 'rules.cardsTitle', t('rules.cards', { max })],
    ['↩️', 'rules.refundTitle', t('rules.refund', { min })],
    ['🔒', 'rules.fairTitle', t('rules.fair')]
  ];
  return (
    <Modal title={`🏆 ${t('rules.title')}`} onClose={onClose}>
      <div className="win-rules">
        <section className="rule-win">
          <h3>{t('rules.winTitle')}</h3>
          <p>{t('rules.win')}</p>
          <div className="line-examples">
            {Object.entries(EXAMPLES).filter(([, e]) => e.when(patterns)).map(([name, e]) => (
              <LineExample key={name} cells={e.cells} label={t(e.key)} />
            ))}
          </div>
          <p className="muted small">★ {t('rules.free')}</p>
        </section>
        {sections.map(([icon, title, text]) => (
          <section key={title} className="rule-item">
            <span className="rule-icon" aria-hidden="true">{icon}</span>
            <div>
              <h4>{t(title)}</h4>
              <p>{text}</p>
            </div>
          </section>
        ))}
        <button className="btn btn-primary btn-block" onClick={onClose}>{t('lobby.gotIt')}</button>
      </div>
    </Modal>
  );
}

/** A "Rules" button that opens the winning rules; usable on any screen. */
export function RulesButton({ room, className = '' }) {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`rules-btn ${className}`} onClick={() => setOpen(true)} aria-label={t('rules.title')}>
        <span aria-hidden="true">📜</span> {t('rules.button')}
      </button>
      {open && <RulesModal room={room} onClose={() => setOpen(false)} />}
    </>
  );
}
