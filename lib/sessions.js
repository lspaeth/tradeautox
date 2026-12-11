// Persistent sessions in the existing SQLite database.
//
// Why: express-session's default store is in-memory, and a random
// per-boot secret invalidates every cookie on restart. Either one makes
// a form fetched before a deploy/restart (or from another process)
// fail CSRF forever from the user's point of view: the page looks fresh,
// but its token belongs to a session the server no longer knows.
// Storing sessions — and, when SESSION_SECRET is not set in the
// environment, a generated-once secret — in the DB on the persistent
// volume fixes both without hardcoding any known secret.
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const session = require('express-session');

const dbPath = process.env.DB_PATH || path.join(process.env.DATA_DIR || path.join(__dirname, '..'), 'tradeautox.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.exec(`
CREATE TABLE IF NOT EXISTS app_sessions (
  sid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expires ON app_sessions(expires_at);
CREATE TABLE IF NOT EXISTS app_secrets (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

function sessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  // Generate once, persist, and always read back the stored value so
  // concurrent boots converge on the same secret.
  db.prepare('INSERT OR IGNORE INTO app_secrets (name, value) VALUES (?, ?)')
    .run('session_secret', crypto.randomBytes(48).toString('hex'));
  return db.prepare('SELECT value FROM app_secrets WHERE name = ?').get('session_secret').value;
}

function expiryOf(sess) {
  const c = (sess && sess.cookie) || {};
  if (c.expires) return new Date(c.expires).getTime();
  if (c.maxAge) return Date.now() + c.maxAge;
  return Date.now() + 7 * 24 * 60 * 60 * 1000;
}

class SqliteSessionStore extends session.Store {
  get(sid, cb) {
    try {
      const row = db.prepare('SELECT data, expires_at FROM app_sessions WHERE sid = ?').get(sid);
      if (!row) return cb(null, null);
      if (row.expires_at <= Date.now()) {
        db.prepare('DELETE FROM app_sessions WHERE sid = ?').run(sid);
        return cb(null, null);
      }
      return cb(null, JSON.parse(row.data));
    } catch (e) { return cb(e); }
  }

  set(sid, sess, cb) {
    try {
      db.prepare(`INSERT INTO app_sessions (sid, data, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`)
        .run(sid, JSON.stringify(sess), expiryOf(sess));
      if (Math.random() < 0.01) db.prepare('DELETE FROM app_sessions WHERE expires_at <= ?').run(Date.now());
      if (cb) cb(null);
    } catch (e) { if (cb) cb(e); }
  }

  destroy(sid, cb) {
    try {
      db.prepare('DELETE FROM app_sessions WHERE sid = ?').run(sid);
      if (cb) cb(null);
    } catch (e) { if (cb) cb(e); }
  }

  touch(sid, sess, cb) {
    try {
      db.prepare('UPDATE app_sessions SET expires_at = ? WHERE sid = ?').run(expiryOf(sess), sid);
      if (cb) cb(null);
    } catch (e) { if (cb) cb(e); }
  }
}

module.exports = { SqliteSessionStore, sessionSecret };
