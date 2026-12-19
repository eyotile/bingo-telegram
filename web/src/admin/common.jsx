import { useCallback, useEffect, useState } from 'react';
import { adminApi } from '../api';

/** Loads an admin endpoint and reloads it on demand or on an interval. */
export function useAdminData(path, intervalMs = 0) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(() => adminApi.get(path).then(d => { setData(d); setError(''); }).catch(e => setError(e.message)), [path]);
  useEffect(() => {
    setData(null);
    reload();
    if (!intervalMs) return undefined;
    const timer = setInterval(reload, intervalMs);
    return () => clearInterval(timer);
  }, [reload, intervalMs]);
  return { data, error, reload };
}

export function StatusFilter({ value, options, onChange }) {
  return (
    <div className="chip-select">
      {options.map(o => <button key={o} className={value === o ? 'active' : ''} onClick={() => onChange(o)}>{o}</button>)}
    </div>
  );
}

export function who(row) {
  const name = row.first_name || row.firstName || '—';
  const username = row.username ? ` @${row.username}` : '';
  return `${name}${username}`;
}

export function Loading({ error }) {
  if (error) return <p className="error-text">{error}</p>;
  return <div className="spinner" />;
}
