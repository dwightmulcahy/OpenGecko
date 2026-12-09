import './app.css';
import './style.css';
import { initVersionLabel } from './about.mjs';
import { h } from './ui/dom';
import { preflopView } from './ui/preflop';
import { solverView } from './ui/solverView';
import { equityView } from './ui/equityView';
import { trainerView } from './ui/trainer';

const tabs = [
  { id: 'ranges', label: 'Ranges', make: preflopView },
  { id: 'solver', label: 'Solver', make: solverView },
  { id: 'equity', label: 'Equity', make: equityView },
  { id: 'trainer', label: 'Trainer', make: trainerView },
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
  const b = h('button', { type: 'button', onclick: () => show(t.id) }, t.label);
  b.dataset.id = t.id;
  nav.append(b);
}

initVersionLabel();
const initial = location.hash.slice(1);
show(tabs.some((t) => t.id === initial) ? initial : 'ranges');
document.body.dataset.ready = 'true';
