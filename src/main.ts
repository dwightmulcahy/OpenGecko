import './app.css';
import './style.css';
import { initVersionLabel } from './about.mjs';
import { initAccount } from './ui/account';
import { h } from './ui/dom';
import { preflopView } from './ui/preflop';
import { solverView } from './ui/solverView';
import { equityView } from './ui/equityView';
import { trainerView } from './ui/trainer';
import { liveView } from './ui/live';

// The trainer is the main view; the rest are study tools.
const tabs = [
  { id: 'trainer', label: 'Trainer', make: trainerView, primary: true },
  { id: 'ranges', label: 'Ranges', make: preflopView, primary: false },
  { id: 'solver', label: 'Solver', make: solverView, primary: false },
  { id: 'equity', label: 'Equity', make: equityView, primary: false },
  // research study: manual hand entry beside the ClubGG window (consenting private club only)
  { id: 'live', label: 'Live', make: liveView, primary: false },
];

const nav = document.getElementById('tabs')!;
const content = document.getElementById('main')!;
const views = new Map<string, HTMLElement>();

function show(id: string) {
  if (!views.has(id)) { const v = tabs.find((t) => t.id === id)!.make(); views.set(id, v); content.append(v); }
  for (const [k, v] of views) v.classList.toggle('hidden', k !== id);
  nav.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.id === id));
  try { history.replaceState(null, '', '#' + id); } catch { /* sandboxed frame */ }
}

for (const t of tabs) {
  if (!t.primary && !nav.querySelector('.tabs-sep')) nav.append(h('span', { class: 'tabs-sep' }, 'Study tools'));
  const b = h('button', { type: 'button', class: t.primary ? 'primary-tab' : 'study-tab', onclick: () => show(t.id) }, t.label);
  b.dataset.id = t.id;
  nav.append(b);
}

initVersionLabel();
const initial = location.hash.slice(1);
show(tabs.some((t) => t.id === initial) ? initial : 'trainer');
document.body.dataset.ready = 'true';
initAccount();
