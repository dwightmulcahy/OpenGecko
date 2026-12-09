// Email-verified player accounts (passwordless, six-digit codes) and saved trainer stats.
// Rules match Qwixx AI: codes expire in 10 minutes, one request per email per 60 s,
// five wrong guesses void the code, sign-ins last 30 days. Guests never touch this.
import crypto from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const CODE_TTL = 10 * 60_000, RESEND_GAP = 60_000, MAX_ATTEMPTS = 5, SESSION_TTL = 30 * 86_400_000;
const MAX_BODY = 2_000_000, MAX_LEARNING_BODY = 6_000_000, MAX_RECORDS = 5000, COOKIE = 'og_session';
const EMAIL_RE = /^[^\s@<>"',;:()[\]\\]{1,64}@[^\s@<>"',;:()[\]\\]{1,190}\.[a-z]{2,24}$/i;

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

class HttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }

export function createAccounts({ dataDir, mailer, cookieSecure = false, now = () => Date.now() }) {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, 'players.sqlite3'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS codes (email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, name TEXT, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL, sent_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, player_id INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS stats (player_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS learning (player_id INTEGER PRIMARY KEY, data TEXT NOT NULL, updated_at INTEGER NOT NULL);
  `);
  const q = {
    playerByEmail: db.prepare('SELECT * FROM players WHERE email = ?'),
    playerById: db.prepare('SELECT * FROM players WHERE id = ?'),
    addPlayer: db.prepare('INSERT INTO players (email, name, created_at) VALUES (?, ?, ?)'),
    code: db.prepare('SELECT * FROM codes WHERE email = ?'),
    putCode: db.prepare('INSERT OR REPLACE INTO codes (email, code_hash, name, expires_at, attempts, sent_at) VALUES (?, ?, ?, ?, 0, ?)'),
    bumpCode: db.prepare('UPDATE codes SET attempts = attempts + 1 WHERE email = ?'),
    dropCode: db.prepare('DELETE FROM codes WHERE email = ?'),
    session: db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?'),
    addSession: db.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)'),
    dropSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    purge: db.prepare('DELETE FROM sessions WHERE expires_at <= ?'),
    stats: db.prepare('SELECT data FROM stats WHERE player_id = ?'),
    putStats: db.prepare('INSERT OR REPLACE INTO stats (player_id, data, updated_at) VALUES (?, ?, ?)'),
    learning: db.prepare('SELECT data FROM learning WHERE player_id = ?'),
    putLearning: db.prepare('INSERT OR REPLACE INTO learning (player_id, data, updated_at) VALUES (?, ?, ?)'),
  };

  const cookieOf = (req) => {
    const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,100})`));
    return m ? m[1] : null;
  };
  const setCookie = (res, token, maxAgeS) => res.setHeader('set-cookie',
    `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeS}${cookieSecure ? '; Secure' : ''}`);
  const currentPlayer = (req) => {
    const token = cookieOf(req);
    if (!token) return null;
    const s = q.session.get(sha(token), now());
    return s ? q.playerById.get(s.player_id) : null;
  };

  async function readJson(req, limit = MAX_BODY) {
    if (!/^application\/json\b/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'json_required', 'Send JSON');
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      size += c.length;
      if (size > limit) throw new HttpError(413, 'too_large', 'Request too large');
      chunks.push(c);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'bad_json', 'Invalid JSON'); }
  }

  /** Same-origin check: a browser always sends Origin on POST; it must match Host. */
  function checkOrigin(req) {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) throw new HttpError(403, 'bad_origin', 'Cross-site request refused');
  }

  async function requestCode(req) {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'bad_email', 'Enter a valid email address');
    const existing = q.playerByEmail.get(email);
    const name = String(body.name || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 40);
    if (!existing && !name) throw new HttpError(400, 'name_required', 'New players need a display name');
    const prev = q.code.get(email);
    if (prev && now() - prev.sent_at < RESEND_GAP) {
      throw new HttpError(429, 'too_soon', `Wait ${Math.ceil((RESEND_GAP - (now() - prev.sent_at)) / 1000)} s before asking for another code`);
    }
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    q.putCode.run(email, sha(`${email}:${code}`), existing ? null : name, now() + CODE_TTL, now());
    try {
      await mailer.send({
        to: email,
        subject: `Your OpenGecko code: ${code}`,
        text: `Your OpenGecko sign-in code is ${code}\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.\n`,
      });
    } catch (e) {
      q.dropCode.run(email);
      console.error('[accounts] email failed:', e.message);
      throw new HttpError(502, 'mail_failed', "Couldn't send the email. Try again later.");
    }
    return { sent: true, newPlayer: !existing };
  }

  async function verifyCode(req, res) {
    const body = await readJson(req);
    const email = String(body.email || '').trim().toLowerCase();
    const code = String(body.code || '').trim();
    const row = q.code.get(email);
    if (!row || row.expires_at < now() || row.attempts >= MAX_ATTEMPTS) {
      if (row) q.dropCode.run(email);
      throw new HttpError(400, 'code_expired', 'That code has expired. Ask for a new one.');
    }
    const ok = /^\d{6}$/.test(code) && crypto.timingSafeEqual(Buffer.from(sha(`${email}:${code}`)), Buffer.from(row.code_hash));
    if (!ok) {
      q.bumpCode.run(email);
      if (row.attempts + 1 >= MAX_ATTEMPTS) q.dropCode.run(email);
      throw new HttpError(400, 'bad_code', 'That code is not right');
    }
    q.dropCode.run(email);
    let player = q.playerByEmail.get(email);
    if (!player) { q.addPlayer.run(email, row.name || email.split('@')[0], now()); player = q.playerByEmail.get(email); }
    const token = crypto.randomBytes(32).toString('base64url');
    q.purge.run(now());
    q.addSession.run(sha(token), player.id, now() + SESSION_TTL);
    setCookie(res, token, SESSION_TTL / 1000);
    return { player: { name: player.name, email: player.email } };
  }

  function sanitizeStats(body) {
    const out = {};
    if (body.records !== undefined) {
      if (!Array.isArray(body.records)) throw new HttpError(400, 'bad_stats', 'records must be a list');
      out.records = body.records.slice(-MAX_RECORDS).filter((r) => r && typeof r === 'object' && typeof r.t === 'number' && typeof r.grade === 'string')
        .map((r) => ({
          t: r.t, mode: String(r.mode || '').slice(0, 20), category: String(r.category || '').slice(0, 80), grade: String(r.grade).slice(0, 20),
          evLoss: typeof r.evLoss === 'number' && Number.isFinite(r.evLoss) ? r.evLoss : null,
          ...(r.street ? { street: String(r.street).slice(0, 10) } : {}), ...(r.position ? { position: String(r.position).slice(0, 10) } : {}),
          ...(r.potType ? { potType: String(r.potType).slice(0, 60) } : {}), ...(r.review ? { review: true } : {}),
        }));
    }
    if (body.rating === null) out.rating = null; // no graded hands yet
    else if (body.rating !== undefined) {
      const r = body.rating;
      if (!r || typeof r.value !== 'number' || !Array.isArray(r.history)) throw new HttpError(400, 'bad_stats', 'rating is malformed');
      out.rating = { value: Math.round(r.value), history: r.history.slice(-200).filter((x) => typeof x === 'number').map(Math.round) };
    }
    return out;
  }

  const json = (res, status, obj) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(JSON.stringify(obj));
  };

  /** Handles /api/session, /api/auth/*, /api/stats. Returns false for other paths. */
  async function handle(req, res, pathname) {
    if (!pathname.startsWith('/api/session') && !pathname.startsWith('/api/auth/') && pathname !== '/api/stats' && pathname !== '/api/learning') return false;
    try {
      if (req.method !== 'GET') checkOrigin(req);
      if (pathname === '/api/session' && req.method === 'GET') {
        const p = currentPlayer(req);
        return json(res, 200, { registration: mailer.enabled, player: p ? { name: p.name, email: p.email } : null }), true;
      }
      if (pathname === '/api/auth/request' && req.method === 'POST') {
        if (!mailer.enabled) throw new HttpError(503, 'no_mail', 'Accounts are not set up on this server');
        return json(res, 200, await requestCode(req)), true;
      }
      if (pathname === '/api/auth/verify' && req.method === 'POST') return json(res, 200, await verifyCode(req, res)), true;
      if (pathname === '/api/auth/logout' && req.method === 'POST') {
        const token = cookieOf(req);
        if (token) q.dropSession.run(sha(token));
        setCookie(res, '', 0);
        return json(res, 200, { ok: true }), true;
      }
      if (pathname === '/api/stats') {
        const p = currentPlayer(req);
        if (!p) throw new HttpError(401, 'signed_out', 'Sign in to save stats');
        const saved = JSON.parse(q.stats.get(p.id)?.data || '{"records":[],"rating":null}');
        if (req.method === 'GET') return json(res, 200, saved), true;
        if (req.method === 'PUT') {
          const next = { ...saved, ...sanitizeStats(await readJson(req)) };
          q.putStats.run(p.id, JSON.stringify(next), now());
          return json(res, 200, { ok: true, records: next.records.length }), true;
        }
      }
      if (pathname === '/api/learning') { // learning-engine profile (issue #16), stored as one document per player
        const p = currentPlayer(req);
        if (!p) throw new HttpError(401, 'signed_out', 'Sign in to save your learning profile');
        if (req.method === 'GET') return json(res, 200, { profile: JSON.parse(q.learning.get(p.id)?.data || 'null') }), true;
        if (req.method === 'PUT') {
          const body = await readJson(req, MAX_LEARNING_BODY);
          const prof = body.profile;
          if (!prof || typeof prof !== 'object' || prof.v !== 1 || !Array.isArray(prof.decisions) || prof.decisions.length > 10_000) {
            throw new HttpError(400, 'bad_profile', 'Learning profile is malformed');
          }
          q.putLearning.run(p.id, JSON.stringify(prof), now());
          return json(res, 200, { ok: true, decisions: prof.decisions.length }), true;
        }
      }
      throw new HttpError(405, 'method', 'Method not allowed');
    } catch (e) {
      if (e instanceof HttpError) return json(res, e.status, { error: e.code, message: e.message }), true;
      console.error('[accounts]', e);
      return json(res, 500, { error: 'server', message: 'Server error' }), true;
    }
  }

  return { handle, close: () => db.close() };
}
