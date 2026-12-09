import { SUIT_SYMBOLS, RANKS, rankOf, suitOf } from '../engine/cards';

type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K, attrs?: Record<string, any> | null, ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'string') el.style.cssText = v; // CSSOM, allowed under CSP style-src
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k in el && k !== 'list') (el as any)[k] = v;
      else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

function append(el: Element, children: (Child | Child[])[]) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function clear(el: Element, ...children: (Child | Child[])[]) {
  el.replaceChildren();
  append(el, children);
}

export function cardChip(c: number, size: 'sm' | 'md' | 'lg' = 'md') {
  return h('span', { class: `card card-${size} suit-${suitOf(c)}` },
    h('b', null, RANKS[rankOf(c)] === 'T' ? '10' : RANKS[rankOf(c)]), h('i', null, SUIT_SYMBOLS[suitOf(c)]));
}

export const fmt = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '–');
export const pct = (x: number, d = 1) => (Number.isFinite(x) ? (100 * x).toFixed(d) + '%' : '–');

export function field(label: string, input: HTMLElement, hint?: string) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null);
}

export function toast(msg: string, kind: 'error' | 'info' = 'info') {
  const t = h('div', { class: `toast toast-${kind}` }, msg);
  document.body.append(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, kind === 'error' ? 6000 : 2500);
}

/** In-page modal (native prompt/confirm are blocked in sandboxed iframes). */
export function modal(title: string, body: HTMLElement | string, buttons: { label: string; value: any; primary?: boolean }[]): Promise<any> {
  return new Promise((resolve) => {
    const close = (v: any) => { overlay.remove(); resolve(v); };
    const overlay = h('div', { class: 'modal-overlay', onclick: (e: Event) => { if (e.target === overlay) close(null); } },
      h('div', { class: 'modal' }, h('h3', null, title), typeof body === 'string' ? h('p', null, body) : body,
        h('div', { class: 'modal-actions' }, ...buttons.map((b) => h('button', { class: b.primary ? 'primary' : 'ghost', onclick: () => close(typeof b.value === 'function' ? b.value() : b.value) }, b.label)))));
    document.body.append(overlay);
  });
}

export function textModal(title: string, initial = '', okLabel = 'OK'): Promise<string | null> {
  const ta = h('textarea', { class: 'modal-text', rows: 12, spellcheck: false, value: initial });
  setTimeout(() => ta.select(), 0);
  return modal(title, ta, [{ label: 'Cancel', value: null }, { label: okLabel, value: () => ta.value, primary: true }]);
}

export const confirmModal = (msg: string) => modal('Are you sure?', msg, [{ label: 'Cancel', value: false }, { label: 'Confirm', value: true, primary: true }]);
