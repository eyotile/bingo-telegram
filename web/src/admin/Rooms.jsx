import { useState } from 'react';
import { adminApi } from '../api';
import { useToast } from '../store';
import { birr } from '../format';
import Modal from '../components/Modal';
import { Loading, useAdminData } from './common';

const PRESETS = ['A', 'O', 'TG', 'AT', 'AE', 'ATW'];

const NEW_ROOM = {
  name: '', stake: '', mode: 'easy', patterns: { rows: true, columns: true, diagonals: true, corners: false },
  selection_seconds: 45, call_interval_ms: 4000, declaration_ms: 2500, break_seconds: 8, min_players: 2,
  max_cards_per_user: 4, auto_required_from: 3, commission: { mode: 'manual', manualPercent: 20 }, enabled: true, sort_order: 0
};

function describeCommission(c) {
  if (!c) return '—';
  if (c.mode === 'manual') return `${c.manualPercent}%`;
  if (c.mode === 'preset') return `preset ${c.preset}`;
  if (c.mode === 'auto') return `auto ${c.auto?.basePercent}% +${c.auto?.incrementPercent}%`;
  return 'by cartela count';
}

export default function RoomsPanel() {
  const { data, error, reload } = useAdminData('/rooms');
  const [editing, setEditing] = useState(null);
  if (!data) return <Loading error={error} />;
  return (
    <div className="stack">
      <div className="row-between">
        <p className="muted small">Changes apply from the next round. Players never see other players' cartelas or the seed before a round ends.</p>
        <button className="btn btn-primary" onClick={() => setEditing({ ...NEW_ROOM })}>+ New room</button>
      </div>
      <div className="table-wrap">
        <table className="table clickable">
          <thead>
            <tr><th>#</th><th>Name</th><th>Stake</th><th>Mode</th><th>Lines</th><th>Pick / Call</th><th>Min players</th><th>Max cards</th><th>House cut</th><th>On</th></tr>
          </thead>
          <tbody>
            {data.rooms.map(r => (
              <tr key={r.id} onClick={() => setEditing({ ...r, stake: birr(r.stake_cents).replace(/,/g, '') })}>
                <td>{r.id}</td>
                <td>{r.name}</td>
                <td>{birr(r.stake_cents)}</td>
                <td><span className={`badge mode-${r.mode}`}>{r.mode}</span></td>
                <td className="tiny">{Object.entries(r.patterns).filter(([, v]) => v).map(([k]) => k).join(', ')}</td>
                <td>{r.selection_seconds}s / {r.call_interval_ms / 1000}s</td>
                <td>{r.min_players}</td>
                <td>{r.max_cards_per_user}</td>
                <td>{describeCommission(r.commission)}</td>
                <td>{r.enabled ? '✅' : '⛔'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <RoomEditor room={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); reload(); }} />}
    </div>
  );
}

function NumberField({ label, value, onChange, hint, step = 1 }) {
  return (
    <label>
      <span>{label}</span>
      <input type="number" step={step} value={value} onChange={e => onChange(e.target.value === '' ? '' : Number(e.target.value))} />
      {hint && <span className="muted tiny">{hint}</span>}
    </label>
  );
}

function RoomEditor({ room, onClose, onSaved }) {
  const toast = useToast();
  const [form, setForm] = useState(room);
  const [commissionText, setCommissionText] = useState(JSON.stringify(room.commission || {}, null, 2));
  const [busy, setBusy] = useState(false);
  const set = (key, value) => setForm(f => ({ ...f, [key]: value }));
  const setPattern = (key, value) => setForm(f => ({ ...f, patterns: { ...f.patterns, [key]: value } }));
  const commission = (() => { try { return JSON.parse(commissionText); } catch { return null; } })();
  const setCommission = changes => setCommissionText(JSON.stringify({ ...(commission || {}), ...changes }, null, 2));

  const save = async e => {
    e.preventDefault();
    if (!commission) return toast('House cut settings are not valid JSON.', 'error');
    setBusy(true);
    const body = {
      name: form.name, stake: form.stake, mode: form.mode, patterns: form.patterns,
      selection_seconds: form.selection_seconds, call_interval_ms: form.call_interval_ms, declaration_ms: form.declaration_ms,
      break_seconds: form.break_seconds, min_players: form.min_players, max_cards_per_user: form.max_cards_per_user,
      auto_required_from: form.auto_required_from, commission, enabled: form.enabled, sort_order: form.sort_order
    };
    try {
      if (room.id) await adminApi.patch(`/rooms/${room.id}`, body);
      else await adminApi.post('/rooms', body);
      toast(room.id ? 'Saved. Applies from the next round.' : 'Room created', 'success');
      onSaved();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={room.id ? `Edit room #${room.id}` : 'New room'} onClose={onClose} wide>
      <form className="form room-form" onSubmit={save}>
        <div className="grid-2">
          <label><span>Name</span><input value={form.name} onChange={e => set('name', e.target.value)} maxLength={40} required /></label>
          <label><span>Stake per cartela (ETB)</span><input type="number" step="0.01" value={form.stake} onChange={e => set('stake', e.target.value)} required /></label>
        </div>

        <fieldset>
          <legend>Mode</legend>
          <div className="chip-select">
            <button type="button" className={form.mode === 'easy' ? 'active' : ''} onClick={() => set('mode', 'easy')}>Easy</button>
            <button type="button" className={form.mode === 'strict' ? 'active' : ''} onClick={() => set('mode', 'strict')}>Strict</button>
          </div>
          <p className="muted tiny">
            {form.mode === 'easy'
              ? 'Easy: cartelas are marked and BINGO is called automatically for every player.'
              : 'Strict: players press BINGO themselves right when their last number is called; late or wrong claims disqualify that cartela. Auto-BINGO is required from the cartela count below.'}
          </p>
        </fieldset>

        <fieldset>
          <legend>Winning lines</legend>
          <div className="checks-row">
            {['rows', 'columns', 'diagonals', 'corners'].map(k => (
              <label key={k} className="inline"><input type="checkbox" checked={Boolean(form.patterns[k])} onChange={e => setPattern(k, e.target.checked)} /> {k === 'corners' ? '4 corners' : k}</label>
            ))}
          </div>
        </fieldset>

        <div className="grid-3">
          <NumberField label="Picking time (s)" value={form.selection_seconds} onChange={v => set('selection_seconds', v)} hint="10–300" />
          <NumberField label="Call every (ms)" value={form.call_interval_ms} onChange={v => set('call_interval_ms', v)} hint="1500–15000" step={100} />
          <NumberField label="Claim window (ms)" value={form.declaration_ms} onChange={v => set('declaration_ms', v)} hint="1000–10000" step={100} />
          <NumberField label="Break between rounds (s)" value={form.break_seconds} onChange={v => set('break_seconds', v)} hint="3–120" />
          <NumberField label="Minimum players" value={form.min_players} onChange={v => set('min_players', v)} hint="Refunded if fewer join" />
          <NumberField label="Max cartelas / player" value={form.max_cards_per_user} onChange={v => set('max_cards_per_user', v)} hint="1–10" />
          <NumberField label="Auto-BINGO required from" value={form.auto_required_from} onChange={v => set('auto_required_from', v)} hint="Strict mode, cartelas" />
          <NumberField label="Order in lobby" value={form.sort_order} onChange={v => set('sort_order', v)} />
          <label className="inline enabled-toggle"><input type="checkbox" checked={form.enabled} onChange={e => set('enabled', e.target.checked)} /> Room enabled</label>
        </div>

        <fieldset>
          <legend>House cut (taken from the pot)</legend>
          <div className="chip-select">
            {['manual', 'preset', 'auto', 'interval'].map(m => (
              <button type="button" key={m} className={commission?.mode === m ? 'active' : ''} onClick={() => setCommission({ mode: m })}>{m}</button>
            ))}
          </div>
          {commission?.mode === 'manual' && (
            <NumberField label="Percent of the pot" value={commission.manualPercent ?? 20} onChange={v => setCommission({ manualPercent: v })} step={0.5} />
          )}
          {commission?.mode === 'preset' && (
            <div className="chip-select">
              {PRESETS.map(p => <button type="button" key={p} className={commission.preset === p ? 'active' : ''} onClick={() => setCommission({ preset: p })}>{p}</button>)}
            </div>
          )}
          <details>
            <summary className="tiny">Advanced (JSON)</summary>
            <textarea className="mono" rows={8} value={commissionText} onChange={e => setCommissionText(e.target.value)} />
          </details>
          {!commission && <p className="error-text tiny">Not valid JSON.</p>}
        </fieldset>

        <div className="btn-row">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? '…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
