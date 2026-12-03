// Slows down password guessing on POST /api/auth/login.
//
// After MAX_FAILURES failed attempts for the same IP + username inside
// WINDOW_MS, further attempts get HTTP 429 until the window expires.
// A successful login clears the counter. In-memory only (resets on
// restart), which is enough for a single-server internal tool.
const WINDOW_MS = Number(process.env.LOGIN_WINDOW_MS) || 15 * 60 * 1000;
const MAX_FAILURES = Number(process.env.LOGIN_MAX_FAILURES) || 10;

const failures = new Map(); // key -> { count, firstAt }

function keyFor(req) {
  const username = String((req.body && req.body.username) || '').trim().toLowerCase();
  return `${req.ip}|${username}`;
}

function entryFor(key, now) {
  const entry = failures.get(key);
  if (entry && now - entry.firstAt > WINDOW_MS) {
    failures.delete(key);
    return null;
  }
  return entry || null;
}

/** Express middleware: rejects the request if this IP + username is locked out. */
function loginRateLimit(req, res, next) {
  const now = Date.now();
  const entry = entryFor(keyFor(req), now);
  if (entry && entry.count >= MAX_FAILURES) {
    const retryAfterSec = Math.ceil((entry.firstAt + WINDOW_MS - now) / 1000);
    res.set('Retry-After', String(retryAfterSec));
    return res.status(429).json({ error: 'Too many failed sign-in attempts. Try again later.' });
  }
  next();
}

function recordLoginFailure(req) {
  const key = keyFor(req);
  const now = Date.now();
  const entry = entryFor(key, now) || { count: 0, firstAt: now };
  entry.count += 1;
  failures.set(key, entry);
}

function recordLoginSuccess(req) {
  failures.delete(keyFor(req));
}

// Drop stale entries so the map can't grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of failures) {
    if (now - entry.firstAt > WINDOW_MS) failures.delete(key);
  }
}, 60 * 1000).unref();

module.exports = { loginRateLimit, recordLoginFailure, recordLoginSuccess, MAX_FAILURES };
