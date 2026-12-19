import { useEffect, useState } from 'react';
import { serverNow } from './api';

/** Re-renders every `ms` and returns the server-corrected time. */
export function useNow(ms = 1000) {
  const [now, setNow] = useState(serverNow());
  useEffect(() => {
    const id = setInterval(() => setNow(serverNow()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
