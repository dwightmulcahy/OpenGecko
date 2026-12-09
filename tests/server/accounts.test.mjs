// API tests for player accounts: runs server.mjs with MAIL_TRANSPORT=log and reads codes from stdout.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const PORT = 18000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
let proc, out = '', dir;

before(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'og-accounts-'));
  mkdirSync(path.join(dir, 'public'));
  writeFileSync(path.join(dir, 'public', 'index.html'), '<!doctype html><title>t</title>');
  proc = spawn(process.execPath, ['server.mjs'], {
    cwd: root, env: { ...process.env, PORT: String(PORT), PUBLIC_DIR: path.join(dir, 'public'), DATA_DIR: path.join(dir, 'data'), MAIL_TRANSPORT: 'log' },
  });
  proc.stdout.on('data', (d) => { out += d; });
  proc.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !out.includes('listening'); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(out.includes('player accounts on'), out);
});
after(() => { proc?.kill(); rmSync(dir, { recursive: true, force: true }); });

const post = (p, body, cookie) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const codeFor = async (email) => {
  for (let i = 0; i < 50; i++) {
    const m = [...out.matchAll(new RegExp(`to=${email.replace('.', '\\.')} subject=Your OpenGecko code: (\\d{6})`, 'g'))].pop();
    if (m) return m[1];
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('no code mailed');
};

test('session reports registration available and signed out', async () => {
  const s = await (await fetch(base + '/api/session')).json();
  assert.deepEqual(s, { registration: true, player: null });
});

test('register, verify, save and read stats, sign out', async () => {
  const email = 'ann@example.com';
  let r = await post('/api/auth/request', { email });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'name_required');
  r = await post('/api/auth/request', { email, name: 'Ann' });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).newPlayer, true);
  const again = await post('/api/auth/request', { email, name: 'Ann' });
  assert.equal(again.status, 429, 'second request within 60 s is refused');
  const code = await codeFor(email);
  r = await post('/api/auth/verify', { email, code });
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).player, { name: 'Ann', email });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  const s = await (await fetch(base + '/api/session', { headers: { cookie } })).json();
  assert.equal(s.player.name, 'Ann');

  const records = [{ t: 1, mode: 'preflop', category: 'BTN open', grade: 'good', evLoss: null, street: 'Preflop', position: 'BTN' }];
  r = await fetch(base + '/api/stats', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ records, rating: { value: 1234, history: [1210, 1234] } }) });
  assert.equal(r.status, 200);
  let saved = await (await fetch(base + '/api/stats', { headers: { cookie } })).json();
  assert.equal(saved.rating.value, 1234);
  // A fresh browser has no rating yet: null must be accepted
  r = await fetch(base + '/api/stats', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ records, rating: null }) });
  assert.equal(r.status, 200);
  saved = await (await fetch(base + '/api/stats', { headers: { cookie } })).json();
  assert.equal(saved.rating, null);
  r = await fetch(base + '/api/stats', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ rating: { value: 1234, history: [1234] } }) });
  saved = await (await fetch(base + '/api/stats', { headers: { cookie } })).json();
  assert.equal(saved.records.length, 1);
  assert.equal(saved.records[0].category, 'BTN open');
  assert.equal(saved.rating.value, 1234);

  r = await post('/api/auth/logout', {}, cookie);
  assert.equal(r.status, 200);
  assert.equal((await fetch(base + '/api/stats', { headers: { cookie } })).status, 401);
});

test('wrong codes are limited to five tries', async () => {
  const email = 'bob@example.com';
  await post('/api/auth/request', { email, name: 'Bob' });
  const code = await codeFor(email);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/auth/verify', { email, code: wrong })).status, 400);
  const r = await post('/api/auth/verify', { email, code });
  assert.equal((await r.json()).error, 'code_expired', 'the real code no longer works');
});

test('refuses cross-site posts and non-JSON bodies', async () => {
  let r = await fetch(base + '/api/auth/request', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: '{}' });
  assert.equal(r.status, 403);
  r = await fetch(base + '/api/auth/request', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' });
  assert.equal(r.status, 415);
});

test('learning profiles are saved per player and kept apart', async () => {
  const signIn = async (email, name) => {
    await post('/api/auth/request', { email, name });
    const r = await post('/api/auth/verify', { email, code: await codeFor(email) });
    return r.headers.get('set-cookie').split(';')[0];
  };
  const a = await signIn('cara@example.com', 'Cara'), b = await signIn('dan@example.com', 'Dan');
  const put = (cookie, profile) => fetch(base + '/api/learning', { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ profile }) });
  const get = async (cookie) => (await (await fetch(base + '/api/learning', { headers: { cookie } })).json()).profile;
  assert.equal(await get(a), null);
  assert.equal((await put(a, { v: 1, createdAt: 1, decisions: [{ id: 'x1' }], archivedCount: 0, settings: {} })).status, 200);
  assert.equal((await get(a)).decisions[0].id, 'x1');
  assert.equal(await get(b), null, "another player's profile is not visible");
  assert.equal((await put(b, { v: 2, decisions: [] })).status, 400);
  assert.equal((await fetch(base + '/api/learning')).status, 401);
});
