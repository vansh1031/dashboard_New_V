// Lightweight auth: scrypt password hashing (Node's built-in crypto, no
// extra dependency like bcrypt needed) + opaque bearer-token sessions
// stored in SQLite. Good enough for a small internal tool; swap for a
// real identity provider before this is exposed on the open internet.
const crypto = require('crypto');
const db = require('./db');

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const stmts = {
  insertUser: db.prepare('INSERT INTO users (username, password_hash, role) VALUES (@username, @password_hash, @role)'),
  getUserByUsername: db.prepare('SELECT * FROM users WHERE username = ?'),
  getUserById: db.prepare('SELECT id, username, role, created_at FROM users WHERE id = ?'),
  allUsers: db.prepare('SELECT id, username, role, created_at FROM users ORDER BY id'),
  deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
  countAdmins: db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'"),
  insertSession: db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (@token, @user_id, @expires_at)'),
  getSession: db.prepare('SELECT * FROM sessions WHERE token = ?'),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
  deleteExpiredSessions: db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')"),
};

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const check = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(check, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createUser(username, password, role) {
  const password_hash = hashPassword(password);
  const info = stmts.insertUser.run({ username, password_hash, role: role === 'admin' ? 'admin' : 'user' });
  return stmts.getUserById.get(info.lastInsertRowid);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires_at = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  stmts.insertSession.run({ token, user_id: userId, expires_at });
  return { token, expires_at };
}

function userFromToken(token) {
  if (!token) return null;
  const session = stmts.getSession.get(token);
  if (!session) return null;
  if (new Date(session.expires_at) < new Date()) {
    stmts.deleteSession.run(token);
    return null;
  }
  return stmts.getUserById.get(session.user_id);
}

function tokenFromReq(req) {
  const header = req.headers['authorization'] || '';
  return header.startsWith('Bearer ') ? header.slice(7).trim() : null;
}

// No login: unless DT_REQUIRE_LOGIN=1, every visitor is the admin account
// (the app opens already signed in, with every feature available).
const LOGIN_REQUIRED = process.env.DT_REQUIRE_LOGIN === '1';
const firstAdmin = db.prepare("SELECT id, username, role, created_at FROM users WHERE role = 'admin' ORDER BY id LIMIT 1");

// Attaches req.user if a valid bearer token is present; never blocks.
function attachUser(req, res, next) {
  req.user = userFromToken(tokenFromReq(req));
  if (!req.user && !LOGIN_REQUIRED) req.user = firstAdmin.get() || null;
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Sign in required' });
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
  next();
}

// Seed a default admin account on first run so the app is usable
// out of the box. Prints the generated/known credentials once.
function seedDefaultAdmin() {
  stmts.deleteExpiredSessions.run();
  const existing = stmts.countAdmins.get().n;
  if (existing > 0) return;
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || 'admin123';
  createUser(username, password, 'admin');
  console.log('----------------------------------------------------------');
  console.log(' No admin account existed — created a default one:');
  console.log(`   username: ${username}`);
  console.log(`   password: ${password}`);
  console.log(' Sign in and change this (or set ADMIN_USERNAME/ADMIN_PASSWORD');
  console.log(' env vars before first run) — this only prints when there');
  console.log(' are zero admin accounts in the database.');
  console.log('----------------------------------------------------------');
}

module.exports = {
  stmts,
  hashPassword,
  verifyPassword,
  createUser,
  createSession,
  userFromToken,
  attachUser,
  requireAuth,
  requireAdmin,
  seedDefaultAdmin,
  LOGIN_REQUIRED,
};
