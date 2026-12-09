// Guest / registered player, as in Qwixx AI: registered players sign in with a six-digit email code
// and their trainer progress is saved to the server; guests keep progress for this browser session.
// Servers without email (and the offline edition) skip all this and keep progress in the browser.
import { clear, h, toast } from './dom';
import { setLearningMode } from './learningStore';
import { browserProgress, getProgressMode, onProgressChange, setProgressMode, setSyncHook, type Progress } from './store';

interface Player { name: string; email: string }
const CHOICE_KEY = 'opengecko.session.choice';
let player: Player | null = null;
let registration = false;
let chip: HTMLElement;

async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const r = await fetch(path, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.message || `Request failed (${r.status})`), { code: data.error });
  return data as T;
}

const sessionChoice = () => { try { return sessionStorage.getItem(CHOICE_KEY); } catch { return null; } };
const setSessionChoice = (v: string) => { try { sessionStorage.setItem(CHOICE_KEY, v); } catch { /* ignore */ } };

export async function initAccount(container = document.getElementById('account')) {
  if (!container) return;
  chip = container;
  let session: { registration: boolean; player: Player | null };
  try { session = await api('/api/session'); } catch { return; } // offline edition / no server: browser-only progress
  registration = session.registration;
  if (session.player) { await signedIn(session.player, false); return; }
  if (!registration) return;
  setProgressMode('guest');
  setLearningMode('guest');
  renderChip();
  if (sessionChoice() !== 'guest') welcome();
}

function renderChip() {
  if (!chip) return;
  if (player) {
    clear(chip, h('span', { class: 'acct-name', title: player.email }, player.name),
      h('button', { type: 'button', class: 'acct-btn', onclick: signOut }, 'Sign out'));
  } else if (registration) {
    clear(chip, h('span', { class: 'acct-guest' }, 'Guest'),
      h('button', { type: 'button', class: 'acct-btn', onclick: () => signInDialog() }, 'Sign in'));
  } else clear(chip);
}

function overlay(...children: HTMLElement[]) {
  const o = h('div', { class: 'modal-overlay', role: 'dialog', 'aria-modal': 'true' }, h('div', { class: 'modal acct-modal' }, ...children));
  document.body.append(o);
  return o;
}

function welcome() {
  const o = overlay(
    h('h3', { id: 'welcome-title' }, 'Welcome to OpenGecko'),
    h('p', null, 'Choose how you want to play this session.'),
    h('div', { class: 'acct-choices' },
      h('button', { type: 'button', class: 'ghost', onclick: () => { setSessionChoice('guest'); o.remove(); } }, 'Guest play'),
      h('button', { type: 'button', class: 'primary', onclick: () => { o.remove(); signInDialog(); } }, 'Register / Sign in')),
    h('p', { class: 'note' }, 'Guest progress lasts only for this browser session. Registered players keep their stats, rating and leaks on any device.'));
  o.setAttribute('aria-labelledby', 'welcome-title');
}

function signInDialog() {
  const email = h('input', { type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
  const name = h('input', { type: 'text', autocomplete: 'nickname', maxlength: 40, placeholder: 'Shown on your progress' });
  const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, pattern: '[0-9]{6}', placeholder: '123456' });
  const msg = h('p', { class: 'acct-msg', role: 'status' });
  const body = h('div');
  const close = () => { o.remove(); if (!player) setSessionChoice('guest'); };
  const o = overlay(h('div', { class: 'acct-head' }, h('h3', null, 'Register or sign in'),
    h('button', { type: 'button', class: 'about-x', 'aria-label': 'Close', onclick: close }, '✕')), body, msg);
  const busy = (b: HTMLButtonElement, on: boolean) => { b.disabled = on; };

  const stepEmail = () => {
    const send = h('button', { type: 'submit', class: 'primary' }, 'Email me a code');
    const form = h('form', { class: 'acct-form', onsubmit: async (e: Event) => {
      e.preventDefault();
      msg.textContent = '';
      busy(send, true);
      try {
        const r = await api<{ newPlayer: boolean }>('/api/auth/request', { email: email.value, name: name.value });
        stepCode(r.newPlayer);
      } catch (err) {
        msg.textContent = (err as Error).message;
        if ((err as { code?: string }).code === 'name_required') name.focus();
      } finally { busy(send, false); }
    } },
      h('label', { class: 'field' }, h('span', null, 'Email'), email),
      h('label', { class: 'field' }, h('span', null, 'Display name (new players only)'), name),
      send,
      h('p', { class: 'note' }, "We'll email you a six-digit code. No password needed."));
    clear(body, form);
    email.focus();
  };

  const stepCode = (isNew: boolean) => {
    const verify = h('button', { type: 'submit', class: 'primary' }, isNew ? 'Create account' : 'Sign in');
    const resend = h('button', { type: 'button', class: 'ghost sm', disabled: true }, 'Send a new code');
    let left = 60;
    const tick = window.setInterval(() => {
      left--;
      resend.textContent = left > 0 ? `Send a new code (${left}s)` : 'Send a new code';
      if (left <= 0) { resend.disabled = false; clearInterval(tick); }
    }, 1000);
    resend.addEventListener('click', () => { clearInterval(tick); stepEmail(); msg.textContent = 'Ask for a new code below.'; });
    const form = h('form', { class: 'acct-form', onsubmit: async (e: Event) => {
      e.preventDefault();
      msg.textContent = '';
      busy(verify, true);
      try {
        const r = await api<{ player: Player }>('/api/auth/verify', { email: email.value, code: code.value });
        clearInterval(tick);
        o.remove();
        await signedIn(r.player, true);
      } catch (err) { msg.textContent = (err as Error).message; code.select(); } finally { busy(verify, false); }
    } },
      h('p', null, `We sent a code to ${email.value}. It expires in 10 minutes.`),
      h('label', { class: 'field' }, h('span', null, 'Six-digit code'), code),
      verify,
      h('div', { class: 'row' }, resend, h('button', { type: 'button', class: 'ghost sm', onclick: () => { clearInterval(tick); stepEmail(); } }, 'Use a different email')));
    clear(body, form);
    code.focus();
  };
  stepEmail();
}

async function signedIn(p: Player, justNow: boolean) {
  player = p;
  let saved: Progress;
  try { saved = await api<Progress>('/api/stats'); } catch { saved = { records: [], rating: null }; }
  setSyncHook((progress) => {
    api('/api/stats', progress, 'PUT').catch((e) => toast(`Couldn't save your progress: ${(e as Error).message}`, 'error'));
  });
  setProgressMode('player', { records: saved.records ?? [], rating: saved.rating ?? null });
  let learning: { profile: unknown } = { profile: null };
  try { learning = await api<{ profile: unknown }>('/api/learning'); } catch { /* older server: profile stays empty */ }
  setLearningMode('player', { profile: learning.profile, legacyRecords: saved.records });
  renderChip();
  if (justNow) {
    toast(`Signed in as ${p.name}`);
    const local = browserProgress();
    if (!saved.records?.length && local.records.length) offerImport(local);
  }
}

function offerImport(local: Progress) {
  const o = overlay(h('h3', null, 'Bring your progress?'),
    h('p', null, `This browser has ${local.records.length} graded hands${local.rating ? ` and a rating of ${local.rating.value}` : ''} from before you signed in. Add them to your account?`),
    h('div', { class: 'acct-choices' },
      h('button', { type: 'button', class: 'ghost', onclick: () => o.remove() }, 'Start fresh'),
      h('button', { type: 'button', class: 'primary', onclick: async () => {
        o.remove();
        try {
          await api('/api/stats', local, 'PUT');
          setProgressMode('player', local);
          toast(`Added ${local.records.length} hands to your account`);
        } catch (e) { toast((e as Error).message, 'error'); }
      } }, 'Add to my account')));
}

async function signOut() {
  try { await api('/api/auth/logout', {}); } catch { /* cookie is cleared server-side when reachable */ }
  player = null;
  setSyncHook(null);
  setSessionChoice('guest');
  setProgressMode(registration ? 'guest' : 'local');
  setLearningMode(registration ? 'guest' : 'local');
  renderChip();
  toast('Signed out. You are playing as a guest.');
}

/** Short line for the progress panel about where stats are kept. */
export function progressNote(): string {
  const m = getProgressMode();
  if (m === 'player') return `Saved to your account${player ? ` (${player.name})` : ''}.`;
  if (m === 'guest') return 'Guest: progress lasts for this browser session. Sign in to keep it.';
  return 'Saved in this browser.';
}
export { onProgressChange };
