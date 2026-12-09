import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createAccounts } from './server/accounts.mjs';
import { createMailer } from './server/mailer.mjs';

const PORT = Number(process.env.PORT ?? 8080);
const ROOT = path.resolve(process.env.PUBLIC_DIR ?? path.join(import.meta.dirname, 'public'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

const STARTED_AT = new Date().toISOString();

// Player accounts (email codes) need a writable DATA_DIR and SMTP settings; without SMTP the
// app runs as before with progress kept in each browser.
const mailer = createMailer();
let accounts = null;
try {
  accounts = createAccounts({ dataDir: path.resolve(process.env.DATA_DIR ?? path.join(import.meta.dirname, 'data')), mailer,
    cookieSecure: process.env.OPENGECKO_COOKIE_SECURE === 'true' });
} catch (e) {
  console.error(`[accounts] disabled: ${e.message}`);
}

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end('{"status":"ok"}');
  }
  if (pathname === '/api/about') { // server start time for the About dialog (no dependency versions)
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ started_at: STARTED_AT }));
  }
  if (pathname.startsWith('/api/')) {
    if (accounts && await accounts.handle(req, res, pathname)) return;
    if (pathname === '/api/session') { // accounts unavailable: the app falls back to browser-only progress
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end('{"registration":false,"player":null}');
    }
    res.writeHead(404); return res.end('Not found');
  }
  const file = path.join(ROOT, path.normalize(pathname === '/' ? '/index.html' : pathname));
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'self'",
    });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
});

server.listen(PORT, () => console.log(`listening on :${PORT}${mailer.enabled ? ' (player accounts on)' : ''}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => process.exit(0)));
