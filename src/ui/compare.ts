// "Compare with others" (issue #6): your bucket stats vs the solver or an imported pool, all in
// the browser. Nothing is sent anywhere; sharing is an explicit file export.
import { aggregate, compare, mergeAggregates, parseAggregate, solverReference, type PoolAggregate } from '../learning/pool';
import type { DecisionRecord } from '../learning/types';
import { clear, h, toast } from './dom';

const KEY = 'opengecko.pool.v1';
const pct = (x: number | null) => (x === null || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(0)}%`);
const signed = (x: number | null, d = 0) => (x === null || !Number.isFinite(x) ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(d)}`);

export function loadPool(): PoolAggregate[] {
  try { const a = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.map((x) => parseAggregate(JSON.stringify(x))) : []; } catch { return []; }
}
function savePool(list: PoolAggregate[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { toast('Could not save the imported stats (storage full)', 'error'); } }

export function comparePanel(decisions: DecisionRecord[]): HTMLElement {
  const root = h('div', { class: 'compare' });
  let refKind: 'solver' | 'pool' = loadPool().length ? 'pool' : 'solver';
  const render = () => {
    const mine = aggregate(decisions);
    const pool = loadPool();
    if (refKind === 'pool' && !pool.length) refKind = 'solver';
    const ref = refKind === 'pool' ? mergeAggregates(pool, `Imported pool`) : solverReference(mine);
    const cmp = compare(mine, ref, { flagBuckets: refKind === 'pool' });
    const fileInput = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none', onchange: async (e: Event) => {
      const files = [...((e.target as HTMLInputElement).files ?? [])];
      const list = loadPool();
      for (const f of files) {
        try { list.push(parseAggregate(await f.text())); } catch (err) { toast(`${f.name}: ${(err as Error).message}`, 'error'); }
      }
      savePool(list); refKind = list.length ? 'pool' : refKind; render();
    } }) as HTMLInputElement;
    const exportBtn = h('button', { class: 'ghost sm', onclick: () => {
      const label = (root.querySelector('.cmp-label') as HTMLInputElement)?.value.trim() || 'Anonymous';
      const data = JSON.stringify(aggregate(decisions, label.slice(0, 60)), null, 1);
      const a = h('a', { href: `data:application/json;charset=utf-8,${encodeURIComponent(data)}`, download: 'opengecko-stats.json' });
      document.body.append(a); a.click(); a.remove();
    } }, 'Export my stats');
    clear(root,
      h('p', { class: 'muted' }, 'Compare your stats per spot bucket (position · pot type · street · node). Share by exporting a stats file (counts only: no hands, dates or names); nothing leaves this browser otherwise.'),
      h('div', { class: 'row wrap' },
        h('select', { 'aria-label': 'Compare against', onchange: (e: Event) => { refKind = (e.target as HTMLSelectElement).value as typeof refKind; render(); } },
          h('option', { value: 'solver', selected: refKind === 'solver' }, 'GTO (solver frequencies)'),
          h('option', { value: 'pool', selected: refKind === 'pool', disabled: !pool.length }, pool.length ? `Imported pool (${pool.reduce((s, p) => s + p.players, 0)} players, ${pool.reduce((s, p) => s + p.decisions, 0)} decisions)` : 'Imported pool (none yet)')),
        h('input', { class: 'cmp-label', type: 'text', placeholder: 'Label for your export (optional)', maxlength: '60', 'aria-label': 'Export label' }),
        exportBtn,
        h('button', { class: 'ghost sm', onclick: () => fileInput.click() }, 'Import stats files'), fileInput,
        pool.length ? h('button', { class: 'ghost sm', onclick: () => { savePool([]); render(); } }, 'Remove imported') : null),
      pool.length ? h('p', { class: 'muted' }, `Imported: ${pool.map((p) => `${p.label} (${p.decisions})`).join(', ')}`) : null,
      cmp.gaps.length ? h('p', { class: 'warn' }, `Biggest gaps: ${cmp.gaps.slice(0, 5).join('; ')}`) : null,
      h('h4', null, 'Action frequencies'),
      cmp.stats.length ? h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table cmp' },
        h('tr', null, h('th', null, 'Stat'), h('th', null, 'You'), h('th', null, ref.label), h('th', null, 'Δ pts'), h('th', null, 'GTO on your hands')),
        ...cmp.stats.map((r) => h('tr', { class: r.flagged ? 'flag' : '' }, h('td', null, r.label), h('td', null, `${pct(r.rate)} (n=${r.n})`), h('td', null, `${pct(r.refRate)} (n=${r.refN})`),
          h('td', null, signed(r.delta)), h('td', null, pct(r.solverRate)))))) : h('p', { class: 'muted' }, 'Not enough matching spots yet.'),
      h('h4', null, 'By spot bucket'),
      cmp.buckets.length ? h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table cmp' },
        h('tr', null, h('th', null, 'Bucket'), h('th', null, 'Accuracy'), h('th', null, ref.label), h('th', null, 'Δ pts'), h('th', null, 'EV loss'), h('th', null, 'Ref loss')),
        ...cmp.buckets.map((r) => h('tr', { class: r.flagged ? 'flag' : '' }, h('td', null, r.label), h('td', null, `${pct(r.accuracy)} (n=${r.n})`), h('td', null, `${pct(r.refAccuracy)} (n=${r.refN})`),
          h('td', null, signed(r.dAccuracy)), h('td', null, r.loss === null ? '–' : `${(r.loss * 100).toFixed(1)}%`), h('td', null, r.refLoss === null ? '–' : `${(r.refLoss * 100).toFixed(1)}%`))))) : h('p', { class: 'muted' }, 'Not enough matching spots yet.'));
  };
  render();
  return root;
}
