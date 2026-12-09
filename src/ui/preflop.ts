import { CLASS_COMBOS, NUM_COMBOS, className } from '../engine/cards';
import { rangeToString, type Range } from '../engine/range';
import { ACTION_COLORS, resolveSpot, type ChartSpot } from '../data/charts';
import { clear, confirmModal, h, pct, textModal, toast } from './dom';
import { RangeGrid } from './grid';
import { getCharts, onChartsChange, resetCharts, setCharts } from './store';

const FOLD_COLOR = ACTION_COLORS.fold;

export function preflopView(): HTMLElement {
  let spotIdx = 0;
  let editing = false;
  let editAction = 0; // index into actions; actions.length = fold
  let brush = 1;
  let work: { actions: Range[]; fold: Range } = resolveSpot(getCharts()[0]);

  const list = h('div', { class: 'spot-list' });
  const title = h('h2');
  const legend = h('div', { class: 'legend' });
  const detail = h('div', { class: 'cell-detail muted' }, 'Hover a hand to see its frequencies.');
  const editBar = h('div', { class: 'edit-bar' });

  const cellFreqs = (r: number, c: number) => {
    const ks = CLASS_COMBOS[r * 13 + c];
    const avg = (arr: Range) => ks.reduce((s, k) => s + arr[k], 0) / ks.length;
    return { actions: work.actions.map(avg), fold: avg(work.fold) };
  };

  const grid = new RangeGrid({
    onPaint: (r, c) => {
      if (!editing) return;
      const ks = CLASS_COMBOS[r * 13 + c];
      for (const k of ks) {
        const all = [...work.actions.map((a) => a[k]), work.fold[k]];
        const target = brush;
        const others = all.reduce((s, v, i) => (i === editAction ? s : s + v), 0);
        const scale = others > 0 ? (1 - target) / others : 0;
        all.forEach((v, i) => { all[i] = i === editAction ? target : v * scale; });
        if (others === 0 && target < 1) all[editAction === all.length - 1 ? 0 : all.length - 1] += 1 - target;
        work.actions.forEach((a, i) => { a[k] = all[i]; });
        work.fold[k] = all[all.length - 1];
      }
      render();
    },
    onHover: (r, c) => {
      const f = cellFreqs(r, c), spot = getCharts()[spotIdx];
      clear(detail, h('strong', null, className(r, c)),
        ...spot.actions.map((a, i) => h('div', { class: 'freq-row' }, h('i', { style: `background:${a.color}` }), a.label, h('span', null, pct(f.actions[i], 0)))),
        h('div', { class: 'freq-row' }, h('i', { style: `background:${FOLD_COLOR}` }), 'Fold', h('span', null, pct(f.fold, 0))));
    },
  });

  function render() {
    const spot = getCharts()[spotIdx];
    clear(list, ...groupBy(getCharts()).map(([g, spots]) => h('div', null, h('div', { class: 'group-title' }, g),
      ...spots.map(({ s, i }) => h('button', { class: 'spot' + (i === spotIdx ? ' active' : ''), onclick: () => select(i) }, s.name)))));
    title.textContent = spot.name + (spot.villain ? '' : ' — folded to hero');
    grid.render((r, c) => {
      const f = cellFreqs(r, c);
      return { bars: [...spot.actions.map((a, i) => ({ color: a.color, frac: f.actions[i] })), { color: FOLD_COLOR, frac: f.fold }], fill: 1 };
    });
    // legend with overall frequencies (by combos)
    const tot = (r: Range) => r.reduce((s, v) => s + v, 0) / NUM_COMBOS;
    clear(legend, ...spot.actions.map((a, i) => legendItem(a.color, a.label, tot(work.actions[i]), editing, editAction === i, () => { editAction = i; render(); })),
      legendItem(FOLD_COLOR, 'Fold', tot(work.fold), editing, editAction === spot.actions.length, () => { editAction = spot.actions.length; render(); }));
    renderEditBar();
  }

  function renderEditBar() {
    if (!editing) {
      clear(editBar,
        h('button', { onclick: () => { editing = true; editAction = 0; render(); } }, 'Edit chart'),
        h('button', { class: 'ghost', onclick: exportCharts }, 'Export all'),
        h('button', { class: 'ghost', onclick: importCharts }, 'Import'),
        h('button', { class: 'ghost', onclick: async () => { if (await confirmModal('Replace all charts with the built-in defaults? Your edits will be lost.')) { resetCharts(); select(0); } } }, 'Reset to defaults'));
      return;
    }
    const slider = h('input', { type: 'range', min: 0, max: 100, step: 5, value: String(brush * 100) });
    const lbl = h('span', { class: 'mono' }, Math.round(brush * 100) + '%');
    slider.addEventListener('input', () => { brush = Number(slider.value) / 100; lbl.textContent = slider.value + '%'; });
    clear(editBar, h('span', { class: 'muted' }, 'Pick an action in the legend, then paint cells. Frequency:'), slider, lbl,
      h('button', { class: 'primary', onclick: saveEdit }, 'Save'),
      h('button', { class: 'ghost', onclick: () => { editing = false; work = resolveSpot(getCharts()[spotIdx]); render(); } }, 'Cancel'));
  }

  function saveEdit() {
    const charts = structuredClone(getCharts());
    const spot = charts[spotIdx];
    spot.actions.forEach((a, i) => { a.range = rangeToString(work.actions[i]); });
    setCharts(charts);
    editing = false;
    toast('Chart saved in this browser');
    render();
  }

  function select(i: number) { spotIdx = i; editing = false; work = resolveSpot(getCharts()[i]); render(); }

  function exportCharts() {
    textModal('Export charts (copy this JSON)', JSON.stringify(getCharts(), null, 1), 'Done');
  }
  async function importCharts() {
    const text = await textModal('Import charts (paste JSON)', '', 'Import');
    if (!text) return;
    try {
      const parsed = JSON.parse(text) as ChartSpot[];
      if (!Array.isArray(parsed) || !parsed.every((s) => s.id && s.name && Array.isArray(s.actions))) throw new Error('Not a chart list');
      parsed.forEach((s) => resolveSpot(s));
      setCharts(parsed); select(0); toast('Charts imported');
    } catch (e) { toast('Import failed: ' + (e as Error).message, 'error'); }
  }

  onChartsChange(() => { if (spotIdx >= getCharts().length) spotIdx = 0; });
  select(0);

  return h('section', { class: 'view preflop' },
    h('aside', { class: 'side' }, list,
      h('p', { class: 'note' }, 'Starter charts are hand-made approximations for 6-max 100bb cash, not solver output. Edit them or import your own.')),
    h('div', { class: 'main' }, title, h('div', { class: 'grid-wrap' }, grid.el), editBar),
    h('aside', { class: 'side right' }, legend, detail));
}

function legendItem(color: string, label: string, freq: number, editing: boolean, active: boolean, onPick: () => void) {
  return h('button', { class: 'legend-item' + (editing && active ? ' active' : ''), disabled: !editing, onclick: onPick },
    h('i', { style: `background:${color}` }), h('span', null, label), h('b', null, pct(freq)));
}

function groupBy(spots: ChartSpot[]) {
  const m = new Map<string, { s: ChartSpot; i: number }[]>();
  spots.forEach((s, i) => { if (!m.has(s.group)) m.set(s.group, []); m.get(s.group)!.push({ s, i }); });
  return [...m.entries()];
}
