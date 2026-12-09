import { clear, confirmModal, fmt, h, pct, textModal, toast } from './dom';
import { renderTable, SEATS } from './table';
import { clearHands, exportHands, filterHands, getHands, handHasMiss, importHands, type HandFilter, type HandRecord } from './history';

const GRADE_TEXT = { perfect: 'Perfect', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake' } as const;

/** Trainer "History" mode: list saved hands, step through one on the table. */
export function historyView(setKey: (f: ((e: KeyboardEvent) => void) | null) => void, openDecisionId?: string): HTMLElement {
  const filter: HandFilter = { missesOnly: false, street: '', position: '' };
  // open the hand (and step) that holds a given learning-engine decision
  let selected: HandRecord | null = openDecisionId ? getHands().find((hd) => hd.steps.some((st) => st.decisionId === openDecisionId)) ?? null : null;
  let step = selected ? selected.steps.findIndex((st) => st.decisionId === openDecisionId) : 0;
  const list = h('div', { class: 'hand-list' });
  const viewer = h('div', { class: 'replay' });
  const count = h('span', { class: 'muted' });

  const misses = h('input', { type: 'checkbox', onchange: () => { filter.missesOnly = misses.checked; renderList(); } });
  const street = h('select', { onchange: () => { filter.street = street.value; renderList(); } },
    h('option', { value: '' }, 'All streets'), ...['Preflop', 'Flop', 'Turn', 'River'].map((s) => h('option', { value: s }, s)));
  const position = h('select', { onchange: () => { filter.position = position.value; renderList(); } },
    h('option', { value: '' }, 'All positions'), ...SEATS.map((s) => h('option', { value: s }, s)));

  function renderList() {
    const hands = filterHands(filter);
    count.textContent = `${hands.length} of ${getHands().length} hands`;
    if (!hands.length) {
      clear(list, h('p', { class: 'muted' }, getHands().length ? 'No hands match these filters.' : 'Hands you play in the trainer are saved here, in this browser, so you can replay them.'));
      clear(viewer);
      return;
    }
    if (!selected || !hands.some((x) => x.id === selected!.id)) { selected = hands[0]; step = 0; }
    clear(list, ...hands.slice(0, 150).map((hd) => {
      const d = new Date(hd.t);
      return h('button', { class: 'hand-item' + (hd.id === selected!.id ? ' active' : '') + (handHasMiss(hd) ? ' miss' : ''), onclick: () => { selected = hd; step = 0; renderList(); } },
        h('span', { class: 'hand-title' }, hd.title),
        h('span', { class: 'muted' }, `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${hd.steps.length} decision${hd.steps.length === 1 ? '' : 's'}`),
        h('span', { class: 'grades' }, ...hd.steps.map((s) => h('i', { class: `g g-${s.grade}`, title: GRADE_TEXT[s.grade] }))));
    }));
    renderViewer();
  }

  function renderViewer() {
    const hd = selected!;
    const frames = hd.steps.length + (hd.end ? 1 : 0);
    step = Math.max(0, Math.min(frames - 1, step));
    const isEnd = hd.end && step === hd.steps.length;
    const tw = h('div', { class: 'table-wrap' });
    const go = (d: number) => { step += d; renderViewer(); };
    const nav = h('div', { class: 'replay-nav' },
      h('button', { class: 'ghost', disabled: step === 0, onclick: () => go(-1) }, '‹ Prev'),
      h('span', { class: 'muted' }, `Step ${step + 1} of ${frames}`),
      h('button', { class: 'ghost', disabled: step >= frames - 1, onclick: () => go(1) }, 'Next ›'));
    if (isEnd) {
      tw.append(renderTable(hd.end!.table));
      clear(viewer, h('div', { class: 'q-title' }, 'Hand complete'), h('div', { class: 'q-scenario' }, hd.end!.line), tw, nav);
    } else {
      const s = hd.steps[step];
      tw.append(renderTable(s.table));
      const hasEV = s.options.some((o) => Number.isFinite(o.ev as number));
      clear(viewer, h('div', { class: 'q-title' }, s.title), h('div', { class: 'q-scenario' }, s.scenario), tw, nav,
        h('div', { class: 'verdict-row' }, h('div', { class: `verdict v-${s.grade}` }, GRADE_TEXT[s.grade]), h('span', { class: 'muted' }, s.note)),
        h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'GTO freq'), hasEV ? h('th', null, 'EV (bb)') : null),
          ...s.options.map((o, i) => h('tr', { class: i === s.chosen ? 'chosen' : '' },
            h('td', null, h('i', { class: 'dot', style: `background:${o.color}` }), o.label, i === s.chosen ? h('span', { class: 'you' }, ' ← you') : null),
            h('td', null, pct(o.freq, 0)), hasEV ? h('td', null, fmt(o.ev as number, 2)) : null))),
        s.explain.length ? h('div', null, h('h4', null, 'Why'), h('ul', { class: 'explain' }, ...s.explain.map((l) => h('li', null, l)))) : null);
    }
    setKey((e) => {
      if (e.key === 'ArrowLeft' && step > 0) go(-1);
      else if (e.key === 'ArrowRight' && step < frames - 1) go(1);
    });
  }

  const toolbar = h('div', { class: 'row wrap history-tools' },
    h('label', { class: 'toggle' }, misses, ' Mistakes only'), street, position, count,
    h('span', { class: 'spacer' }),
    h('button', { class: 'ghost sm', onclick: () => textModal('Export hands (copy this JSON)', exportHands(), 'Done') }, 'Export'),
    h('button', { class: 'ghost sm', onclick: async () => {
      const text = await textModal('Import hands (paste an OpenGecko export)', '', 'Import');
      if (!text) return;
      try { toast(`Imported ${importHands(text)} new hands`); renderList(); } catch (e) { toast((e as Error).message, 'error'); }
    } }, 'Import'),
    h('button', { class: 'ghost sm', onclick: async () => { if (await confirmModal('Delete all saved hands from this browser?')) { clearHands(); selected = null; renderList(); } } }, 'Clear'));

  const root = h('div', { class: 'history' }, toolbar, h('div', { class: 'history-body' }, list, viewer));
  renderList();
  return root;
}
