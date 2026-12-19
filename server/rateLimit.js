'use strict';

/**
 * In-memory rate limits (the game runs as a single process, so memory is enough).
 *
 * Players are counted by their signed-in account where possible, not by IP address: mobile carriers put
 * many phones behind one address, so per-address limits are kept generous.
 */

const session = require('./session');

/** Allows `max` hits per key in each `windowMs`. */
class WindowLimiter {
  constructor({ windowMs, max }) {
    this.windowMs = windowMs;
    this.max = max;
    this.hits = new Map(); // key -> { start, count }
  }

  /** Returns 0 if allowed, otherwise the milliseconds until the key may try again. */
  hit(key, now = Date.now()) {
    if (this.hits.size > 50000) this.prune(now);
    let entry = this.hits.get(key);
    if (!entry || now - entry.start >= this.windowMs) {
      entry = { start: now, count: 0 };
      this.hits.set(key, entry);
    }
    entry.count++;
    return entry.count > this.max ? this.windowMs - (now - entry.start) : 0;
  }

  prune(now) {
    for (const [key, entry] of this.hits) if (now - entry.start >= this.windowMs) this.hits.delete(key);
  }

  reset() {
    this.hits.clear();
  }
}

/** Smooths bursts: `capacity` actions at once, refilled at `perSecond`. For socket events. */
class TokenBucket {
  constructor({ capacity, perSecond }) {
    this.capacity = capacity;
    this.perSecond = perSecond;
    this.buckets = new Map(); // key -> { tokens, at }
  }

  take(key, now = Date.now()) {
    if (this.buckets.size > 50000) {
      for (const [k, b] of this.buckets) if (now - b.at > 60000) this.buckets.delete(k);
    }
    const bucket = this.buckets.get(key) || { tokens: this.capacity, at: now };
    bucket.tokens = Math.min(this.capacity, bucket.tokens + ((now - bucket.at) / 1000) * this.perSecond);
    bucket.at = now;
    this.buckets.set(key, bucket);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  reset() {
    this.buckets.clear();
  }
}

/** The signed-in player's id from the bearer token, if any (cheap: an HMAC check, no database). */
function accountKey(req) {
  const payload = session.verify(session.bearer(req));
  if (payload && payload.uid) return `u:${payload.uid}`;
  if (payload && payload.admin) return `a:${payload.admin}`;
  return null;
}

const all = [];

/**
 * Express middleware. `perAccount` limits signed-in requests by account, `perIp` everything by address.
 */
function httpLimit({ windowMs = 60000, perAccount, perIp, key }) {
  const byAccount = perAccount ? new WindowLimiter({ windowMs, max: perAccount }) : null;
  const byIp = perIp ? new WindowLimiter({ windowMs, max: perIp }) : null;
  all.push(byAccount, byIp);
  return (req, res, next) => {
    const now = Date.now();
    const account = key ? key(req) : accountKey(req);
    let wait = 0;
    if (byAccount && account) wait = byAccount.hit(account, now);
    if (!wait && byIp) wait = byIp.hit(req.ip || 'unknown', now);
    if (!wait) return next();
    const seconds = Math.ceil(wait / 1000);
    res.set('Retry-After', String(seconds));
    return res.status(429).json({
      error: `Too many requests. Try again in ${seconds} seconds.`, code: 'RATE_LIMIT', params: { seconds }
    });
  };
}

/** Clears every HTTP limiter (tests). */
function resetAll() {
  for (const limiter of all) if (limiter) limiter.reset();
}

module.exports = { WindowLimiter, TokenBucket, httpLimit, accountKey, resetAll };
