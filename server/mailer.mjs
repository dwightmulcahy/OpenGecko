// Minimal SMTP client (STARTTLS on 587, implicit TLS on 465, AUTH PLAIN). No dependencies.
import net from 'node:net';
import tls from 'node:tls';
import os from 'node:os';

const clean = (s) => String(s).replace(/[\r\n]/g, ' ');

/** Returns { enabled, send({ to, subject, text }) }. MAIL_TRANSPORT=log prints mail to stdout (development/tests only). */
export function createMailer(env = process.env) {
  if (env.MAIL_TRANSPORT === 'log') {
    return { enabled: true, async send({ to, subject, text }) { console.log(`[mail] to=${clean(to)} subject=${clean(subject)}\n${text}`); } };
  }
  const host = env.SMTP_HOST, user = env.SMTP_USER, pass = env.SMTP_PASS;
  if (!host || !user || !pass) return { enabled: false, async send() { throw new Error('Email is not configured'); } };
  const port = Number(env.SMTP_PORT || 587);
  const from = env.SMTP_FROM || user;
  return { enabled: true, send: (msg) => smtpSend({ host, port, user, pass, from, ...msg }) };
}

function reader(sock) {
  let buf = '';
  const waiters = [];
  const onData = (d) => {
    buf += d.toString('utf8');
    for (;;) {
      // A complete reply ends with a line "NNN text" (no hyphen after the code).
      const m = buf.match(/^((?:\d{3}-[^\r\n]*\r\n)*)(\d{3}) [^\r\n]*\r\n/);
      if (!m) break;
      const reply = m[0];
      buf = buf.slice(reply.length);
      const w = waiters.shift();
      if (w) w.resolve({ code: Number(m[2]), text: reply });
    }
  };
  sock.on('data', onData);
  return {
    next: () => new Promise((resolve, reject) => { waiters.push({ resolve, reject }); }),
    detach: () => sock.off('data', onData),
    fail: (e) => { for (const w of waiters.splice(0)) w.reject(e); },
  };
}

async function smtpSend({ host, port, user, pass, from, to, subject, text, timeoutMs = 20000 }) {
  if (/[\r\n<>]/.test(to) || /[\r\n<>]/.test(from)) throw new Error('Invalid address');
  let sock = port === 465 ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  sock.setTimeout(timeoutMs, () => sock.destroy(new Error('SMTP timeout')));
  let r = reader(sock);
  sock.on('error', (e) => r.fail(e));
  const cmd = async (line, ok) => {
    if (line !== null) sock.write(line + '\r\n');
    const res = await r.next();
    if (!ok.includes(res.code)) throw new Error(`SMTP ${res.code}: ${res.text.trim().slice(0, 200)}`);
    return res;
  };
  try {
    await cmd(null, [220]);
    const name = os.hostname() || 'localhost';
    let ehlo = await cmd(`EHLO ${name}`, [250]);
    if (port !== 465) {
      if (!/STARTTLS/i.test(ehlo.text)) throw new Error('SMTP server does not offer STARTTLS');
      await cmd('STARTTLS', [220]);
      r.detach();
      sock = tls.connect({ socket: sock, servername: host });
      sock.setTimeout(timeoutMs, () => sock.destroy(new Error('SMTP timeout')));
      await new Promise((res, rej) => { sock.once('secureConnect', res); sock.once('error', rej); });
      r = reader(sock);
      sock.on('error', (e) => r.fail(e));
      ehlo = await cmd(`EHLO ${name}`, [250]);
    }
    await cmd(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString('base64')}`, [235]);
    await cmd(`MAIL FROM:<${from}>`, [250]);
    await cmd(`RCPT TO:<${to}>`, [250, 251]);
    await cmd('DATA', [354]);
    const body = text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    const msg = [
      `From: OpenGecko <${from}>`, `To: <${to}>`, `Subject: ${clean(subject)}`, `Date: ${new Date().toUTCString()}`,
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', body, '.',
    ].join('\r\n');
    await cmd(msg, [250]);
    sock.write('QUIT\r\n');
  } finally {
    sock.end();
  }
}
