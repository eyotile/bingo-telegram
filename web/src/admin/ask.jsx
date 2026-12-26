import { useCallback, useState } from 'react';
import Modal from '../components/Modal';

/**
 * In-app replacement for window.confirm / window.prompt, which Telegram's in-app browser blocks (they return
 * "cancelled" at once, so buttons that used them seemed dead). Usage:
 *   const [ask, dialog] = useAsk();  ...  {dialog}
 *   const note = await ask({ title, message, input: 'Reason', okLabel: 'Reject', danger: true }); // null = cancelled
 *   if (await ask({ title, message, okLabel: 'Delete', danger: true })) ...                        // true = OK
 */
export function useAsk() {
  const [request, setRequest] = useState(null);
  const ask = useCallback(options => new Promise(resolve => setRequest({ ...options, resolve })), []);
  const done = useCallback(value => {
    setRequest(current => { if (current) current.resolve(value); return null; });
  }, []);
  const dialog = request ? <AskDialog {...request} onDone={done} /> : null;
  return [ask, dialog];
}

function AskDialog({ title, message, input, placeholder, okLabel = 'OK', danger, onDone }) {
  const [text, setText] = useState('');
  return (
    <Modal title={title} onClose={() => onDone(null)}>
      <form className="form" onSubmit={e => { e.preventDefault(); onDone(input ? text.trim() : true); }}>
        {message && <p className="muted">{message}</p>}
        {input && (
          <label>
            <span>{input}</span>
            <input autoFocus value={text} onChange={e => setText(e.target.value)} placeholder={placeholder} maxLength={200} />
          </label>
        )}
        <div className="btn-row">
          <button type="button" className="btn" onClick={() => onDone(null)}>Cancel</button>
          <button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}>{okLabel}</button>
        </div>
      </form>
    </Modal>
  );
}
