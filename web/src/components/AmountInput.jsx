import { IconMinus, IconPlus } from './Icons';

const QUICK = [50, 100, 200, 500];

/** Amount field with ETB badge, −/+ steppers and quick-amount chips. Value is a string in Birr. */
export default function AmountInput({ label, value, onChange, hint, step = 10, min = 0, quick = QUICK }) {
  const current = Number(value) || 0;
  const set = n => onChange(String(Math.max(min, Math.round(n * 100) / 100)));
  return (
    <div className="amount">
      <span className="amount-label">{label}</span>
      <div className="amount-row">
        <div className="amount-field">
          <input
            type="number" inputMode="decimal" min="1" step="0.01" value={value}
            onChange={e => onChange(e.target.value)} placeholder="0.00" required aria-label={label}
          />
          <span className="amount-unit">ETB</span>
        </div>
        <button type="button" className="step-btn" onClick={() => set(current - step)} aria-label="−"><IconMinus /></button>
        <button type="button" className="step-btn" onClick={() => set(current + step)} aria-label="+"><IconPlus /></button>
      </div>
      <div className="quick-row">
        {quick.map(q => (
          <button type="button" key={q} className={current === q ? 'active' : ''} onClick={() => set(q)}>{q}</button>
        ))}
      </div>
      {hint && <span className="muted tiny">{hint}</span>}
    </div>
  );
}
