const PLAYER_KEY = 'bingo_token';
const ADMIN_KEY = 'bingo_admin_token';

let playerToken = sessionStorage.getItem(PLAYER_KEY) || null;
let adminToken = sessionStorage.getItem(ADMIN_KEY) || null;
// Server clock minus local clock, so countdowns are right even if the phone's clock is off.
let clockSkew = 0;

export const getToken = () => playerToken;
export function setToken(token) {
  playerToken = token;
  if (token) sessionStorage.setItem(PLAYER_KEY, token);
  else sessionStorage.removeItem(PLAYER_KEY);
}

export const getAdminToken = () => adminToken;
export function setAdminToken(token) {
  adminToken = token;
  if (token) sessionStorage.setItem(ADMIN_KEY, token);
  else sessionStorage.removeItem(ADMIN_KEY);
}

let bestRtt = Infinity;

export const serverNow = () => Date.now() + clockSkew;
/** Rough sync from an HTTP reply; used only until the live connection has measured the clock properly. */
export function syncClock(serverTime) {
  if (Number.isFinite(serverTime) && bestRtt === Infinity) clockSkew = serverTime - Date.now();
}
/** One clock sample over the live connection; the quickest round trip gives the most exact offset. */
export function addClockSample(serverTime, sentAt, receivedAt) {
  const rtt = receivedAt - sentAt;
  if (!Number.isFinite(serverTime) || rtt < 0 || rtt > bestRtt) return;
  bestRtt = rtt;
  clockSkew = serverTime + rtt / 2 - receivedAt;
}
export const clockMeasured = () => bestRtt < Infinity;
export function resetClockSamples() { bestRtt = Infinity; }

export class ApiError extends Error {
  constructor(status, body) {
    super((body && body.error) || `Request failed (${status})`);
    this.status = status;
    this.code = body && body.code;
    this.params = body && body.params;
  }
}

async function request(path, { method = 'GET', body, token, file } = {}) {
  const headers = {};
  if (file) headers['content-type'] = file.type;
  else if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(path, { method, headers, body: file || (body === undefined ? undefined : JSON.stringify(body)) });
  } catch {
    throw new ApiError(0, { error: 'No connection. Check your internet and try again.', code: 'NETWORK' });
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

export const api = {
  get: path => request(path, { token: playerToken }),
  post: (path, body = {}) => request(path, { method: 'POST', body, token: playerToken }),
  patch: (path, body = {}) => request(path, { method: 'PATCH', body, token: playerToken })
};

export const adminApi = {
  get: path => request(`/api/admin${path}`, { token: adminToken }),
  post: (path, body = {}) => request(`/api/admin${path}`, { method: 'POST', body, token: adminToken }),
  patch: (path, body = {}) => request(`/api/admin${path}`, { method: 'PATCH', body, token: adminToken }),
  delete: path => request(`/api/admin${path}`, { method: 'DELETE', token: adminToken }),
  /** Sends a file (Blob) as the raw request body. */
  upload: (path, file) => request(`/api/admin${path}`, { method: 'PUT', file, token: adminToken })
};

export const publicApi = {
  post: (path, body) => request(path, { method: 'POST', body })
};
