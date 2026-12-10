// Trainer "Progress" view (issue #25): renders the learning dashboard model. Plain SVG charts, no library.
import { buildDashboard, drilldown, type ConceptRow, type DashboardModel, type MistakeRow, type Rate } from '../learning/dashboard';
import { GRADE_LABEL } from '../learning/grading';
import { LEVEL_LABEL } from '../learning/mastery';
import { familyText } from '../learning/patterns';
import { CONCEPT_BY_ID } from '../learning/concepts';
import type { LearningProfile } from '../learning/types';
import { cardsToString } from '../engine/cards';
import { calibration } from '../learning/metacognition';
import { comparePanel } from './compare';
import { clear, h } from './dom';

const SVGNS = 'http://www.w3.org/2000/svg';
const pc = (x: number | null | undefined, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? '–' : `${(x * 100).toFixed(d)}%`);
const LEVEL_COLOR: Record<string, string> = { weakness: '#e5484d', developing: '#f76b15', intermediate: '#ffc53d', proficient: '#46a758', advanced: '#30a46c', mastered: '#0090ff' };
const rateText = (r: Rate | null, d = 0) => (r ? `${pc(r.value, d)} (n=${r.n})` : '–');

function svg(tag: string, attrs: Record<string, string | number>, ...kids: (SVGElement | string)[]) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const c of kids) el.append(c);
  return el;
}

export interface ProgressActions { practise: (familyKey: string, concept: string) => void; replay: (decisionId: string) => void }

export function progressView(profile: LearningProfile, actions: ProgressActions, now = Date.now()): HTMLElement {
  const t0 = performance.now();
  const m = buildDashboard(profile, now, Math.random);
  const root = h('div', { class: 'progress-view' });
  const detail = h('div', { class: 'drill-down' });
  root.append(
    overview(m),
    panel('Mastery by concept', conceptList(m.concepts, (c) => showDrill(c))),
    detail,
    panel('Position × street (training quality)', heatmap(m)),
    h('div', { class: 'panel-row' },
      panel('Accuracy by street', breakdown(m.byStreet.map((x) => [x.street, x.accuracy]))),
      panel('Accuracy by format', breakdown(m.byFormat.map((x) => [x.format, x.accuracy])))),
    panel('EV loss per decision, by week', lossChart(m)),
    h('div', { class: 'panel-row' },
      panel('Most frequent mistakes', mistakes(m.frequentMistakes, actions, 'count')),
      panel('Most expensive mistakes', mistakes(m.expensiveMistakes, actions, 'ev'))),
    h('div', { class: 'panel-row' },
      panel('Improving (14 days)', trendList(m.improving, showDrill)),
      panel('Declining (14 days)', trendList(m.declining, showDrill))),
    h('div', { class: 'panel-row' },
      panel('Retention', h('p', null, m.retention ? `${pc(m.retention.value)} of day-step reviews answered acceptable or better (n=${m.retention.n})` : h('span', { class: 'muted' }, 'No day-step reviews yet.'))),
      panel('Upcoming reviews (14 days)', upcomingChart(m))),
    panel('Confidence calibration', calibrationPanel(profile)),
    panel('Compare with others', comparePanel(profile.decisions)),
    panel('Sessions', sessions(m)),
    panel('Assessments (unseen spots)', assessments(m)),
  );
  root.dataset.renderMs = String(Math.round(performance.now() - t0));

  function showDrill(concept: string) {
    const dd = drilldown(concept, profile, now);
    const e = dd.explanation;
    let grade = '', family = '';
    const list = h('div', { class: 'scroll-box' });
    const render = () => {
      const ds = dd.decisions.filter((d) => (!grade || d.grade === grade) && (!family || d.scenario.familyKey === family));
      clear(list, h('table', { class: 'combo-table' },
        h('tr', null, h('th', null, 'Date'), h('th', null, 'Spot'), h('th', null, 'Grade'), h('th', null, 'Evidence'), h('th', null, '')),
        ...ds.slice(0, 300).map((d) => h('tr', { class: 'dd-row' },
          h('td', null, new Date(d.t).toLocaleDateString()),
          h('td', null, `${d.spot.heroPos} ${d.spot.handClass}${d.spot.board.length ? ' · ' + cardsToString(d.spot.board) : ''}${d.source === 'assessment' ? ' (unseen)' : ''}`),
          h('td', null, d.grade ? GRADE_LABEL[d.grade] : ''),
          h('td', null, d.concepts.find((t) => t.id === concept)?.evidence ?? ''),
          h('td', null, d.source === 'training' ? h('button', { class: 'ghost sm', onclick: () => actions.replay(d.id) }, 'Replay') : null)))));
    };
    const gradeSel = h('select', { 'aria-label': 'Filter by grade', onchange: (ev: Event) => { grade = (ev.target as HTMLSelectElement).value; render(); } },
      h('option', { value: '' }, 'All grades'), ...Object.entries(GRADE_LABEL).map(([k, v]) => h('option', { value: k }, v)));
    const famSel = h('select', { 'aria-label': 'Filter by spot family', onchange: (ev: Event) => { family = (ev.target as HTMLSelectElement).value; render(); } },
      h('option', { value: '' }, 'All spot families'), ...dd.families.map((f) => h('option', { value: f }, familyText(f))));
    render();
    clear(detail, h('div', { class: 'panel dd' },
      h('div', { class: 'row' }, h('h4', null, `${CONCEPT_BY_ID.get(concept)?.name ?? concept}: ${e.score} (${LEVEL_LABEL[e.level]})`), h('span', { class: 'spacer' }),
        h('button', { class: 'ghost sm', onclick: () => clear(detail) }, 'Close')),
      h('ul', { class: 'explain' }, ...e.lines.map((l) => h('li', null, l))),
      h('p', { class: 'muted' }, `${dd.decisions.length} decisions behind this score.`),
      h('div', { class: 'row wrap' }, gradeSel, famSel), list));
    detail.scrollIntoView({ block: 'nearest' });
  }
  return root;
}

function panel(title: string, body: Node) { return h('div', { class: 'panel pv-panel' }, h('h4', null, title), body); }

function overview(m: DashboardModel) {
  const o = m.overview;
  const tile = (label: string, value: string, sub = '') => h('div', { class: 'tile' }, h('span', null, label), h('b', null, value), sub ? h('small', { class: 'muted' }, sub) : null);
  return h('div', { class: 'stat-tiles pv-overview' },
    tile('Mastery (training)', o.mastery ? String(Math.round(o.mastery.value)) : '–', o.mastery ? `${Math.round(o.mastery.lo)}–${Math.round(o.mastery.hi)} · n=${o.mastery.n}` : 'not enough data'),
    tile('EV loss, last 100', o.recentLoss ? pc(o.recentLoss.value, 1) : '–', o.recentLoss ? `per decision · n=${o.recentLoss.n}` : ''),
    tile('Unseen score', o.assessment ? pc(o.assessment.mean) : '–', o.assessment ? `${pc(o.assessment.lo)}–${pc(o.assessment.hi)} · n=${o.assessment.n}` : 'take an assessment'),
    tile('Transfer gap', o.transferGap ? pc(o.transferGap.value) : '–', o.transferGap?.warning ? 'likely memorising' : 'training − unseen'),
    tile('Reviews due', String(o.reviewsDue)));
}

function conceptList(rows: ConceptRow[], open: (c: string) => void) {
  if (!rows.length) return h('p', { class: 'muted' }, 'Play some hands to see per-concept mastery.');
  return h('div', { class: 'mastery-list' }, ...rows.map((r) => {
    const band = (1 - r.confidence) * 25;
    const bar = h('div', { class: 'm-bar' },
      h('i', { style: `width:${r.score}%;background:${LEVEL_COLOR[r.level]}` }),
      h('span', { class: 'whisker', style: `left:${Math.max(0, r.score - band)}%;width:${Math.min(100, r.score + band) - Math.max(0, r.score - band)}%` }));
    return h('button', { class: 'm-row' + (r.enoughData ? '' : ' low'), title: r.enoughData ? LEVEL_LABEL[r.level] : 'not enough data', onclick: () => open(r.concept) },
      h('span', { class: 'm-name' }, r.name), bar,
      h('b', null, String(Math.round(r.score))),
      h('span', { class: 'm-trend' }, r.trend === null ? '' : r.trend > 0.5 ? `▲${r.trend}` : r.trend < -0.5 ? `▼${-r.trend}` : '–'),
      h('small', { class: 'muted' }, r.enoughData ? `n=${r.decisions}` : `n=${r.decisions} · not enough data`));
  }));
}

function heatmap(m: DashboardModel) {
  const streets = ['preflop', 'flop', 'turn', 'river'];
  const positions = [...new Set(m.heatmap.map((c) => c.position))];
  const cell = (q: Rate | null) => h('td', { class: 'hm', style: q ? `background:hsl(${Math.round(q.value * 120)} 55% 32%)` : '' }, q ? `${pc(q.value)}` : '–', q ? h('small', null, ` n=${q.n}`) : null);
  return h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table heat' },
    h('tr', null, h('th', null, ''), ...streets.map((s) => h('th', null, s))),
    ...positions.map((p) => h('tr', null, h('th', null, p), ...streets.map((s) => cell(m.heatmap.find((c) => c.position === p && c.street === s)!.quality))))));
}

function breakdown(rows: [string, Rate | null][]) {
  return h('div', null, ...rows.map(([k, r]) => h('div', { class: 'acc-row' }, h('span', null, k), h('div', { class: 'eq-bar' }, h('i', { style: `width:${r ? r.value * 100 : 0}%` })), h('b', null, rateText(r)))));
}

/** Two separate, labelled lines: training (solid) and unseen spots (dashed). */
function lossChart(m: DashboardModel) {
  const pts = m.lossOverTime;
  if (!pts.some((p) => p.training || p.unseen)) return h('p', { class: 'muted' }, 'No EV data yet.');
  const W = 600, H = 180, pad = 32;
  const maxY = Math.max(0.02, ...pts.flatMap((p) => [p.training?.value ?? 0, p.unseen?.value ?? 0])) * 1.15;
  const x = (i: number) => pad + (pts.length === 1 ? (W - 2 * pad) / 2 : (i * (W - 2 * pad)) / (pts.length - 1));
  const y = (v: number) => H - pad - (v / maxY) * (H - 2 * pad);
  const line = (key: 'training' | 'unseen', cls: string) => {
    const seg = pts.map((p, i) => (p[key] ? `${x(i)},${y(p[key]!.value)}` : null)).filter(Boolean) as string[];
    return seg.length ? [svg('polyline', { points: seg.join(' '), class: cls, fill: 'none' }),
      ...pts.flatMap((p, i) => (p[key] ? [svg('circle', { cx: x(i), cy: y(p[key]!.value), r: 3, class: cls }, svg('title', {}, `${new Date(p.week).toLocaleDateString()}: ${pc(p[key]!.value, 1)} (n=${p[key]!.n})`))] : []))] : [];
  };
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'pv-chart', role: 'img', 'aria-label': 'EV loss per decision by week, training and unseen spots' },
    svg('line', { x1: pad, y1: H - pad, x2: W - pad, y2: H - pad, class: 'axis' }),
    svg('text', { x: 4, y: y(maxY / 1.15) + 4, class: 'tick' }, pc(maxY / 1.15, 1)),
    svg('text', { x: 4, y: H - pad + 4, class: 'tick' }, '0%'),
    ...line('training', 's-train'), ...line('unseen', 's-unseen'));
  return h('div', null, chart, h('div', { class: 'legend' }, h('span', { class: 'lg-train' }, '— Training'), h('span', { class: 'lg-unseen' }, '- - Unseen spots (assessment)')));
}

function upcomingChart(m: DashboardModel) {
  const W = 300, H = 100, max = Math.max(1, ...m.upcomingReviews.map((d) => d.count)), bw = W / 14;
  return svg('svg', { viewBox: `0 0 ${W} ${H + 14}`, class: 'pv-chart', role: 'img', 'aria-label': 'Reviews due per day for the next 14 days' },
    ...m.upcomingReviews.flatMap((d, i) => [
      svg('rect', { x: i * bw + 2, y: H - (d.count / max) * H, width: bw - 4, height: (d.count / max) * H, class: 'bar' }, svg('title', {}, `${new Date(d.day).toLocaleDateString()}: ${d.count}`)),
      svg('text', { x: i * bw + bw / 2, y: H + 12, class: 'tick', 'text-anchor': 'middle' }, i === 0 ? 'today' : i % 3 === 0 ? `+${i}` : ''),
    ])) as unknown as Node;
}

function mistakes(rows: MistakeRow[], actions: ProgressActions, by: 'count' | 'ev') {
  if (!rows.length) return h('p', { class: 'muted' }, 'No mistakes recorded.');
  return h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table' },
    h('tr', null, h('th', null, 'Spots'), h('th', null, by === 'count' ? 'Mistakes' : 'EV lost'), h('th', null, '')),
    ...rows.map((r) => h('tr', null, h('td', null, `${familyText(r.familyKey)} · ${CONCEPT_BY_ID.get(r.concept)?.name ?? r.concept}`),
      h('td', null, by === 'count' ? String(r.count) : `${r.evLost} ${r.unit}`),
      h('td', null, h('button', { class: 'ghost sm', onclick: () => actions.practise(r.familyKey, r.concept) }, 'Review'))))));
}

function trendList(rows: ConceptRow[], open: (c: string) => void) {
  if (!rows.length) return h('p', { class: 'muted' }, 'Not enough data yet.');
  return h('div', null, ...rows.map((r) => h('button', { class: 'm-row compact', onclick: () => open(r.concept) }, h('span', { class: 'm-name' }, r.name), h('b', null, `${r.trend! > 0 ? '+' : ''}${r.trend}`))));
}

function sessions(m: DashboardModel) {
  if (!m.sessions.length) return h('p', { class: 'muted' }, 'No sessions yet.');
  return h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table' },
    h('tr', null, h('th', null, 'Date'), h('th', null, 'Mode'), h('th', null, 'Hands'), h('th', null, 'Accuracy'), h('th', null, 'EV loss')),
    ...m.sessions.map((s) => h('tr', null, h('td', null, new Date(s.start).toLocaleString()), h('td', null, s.mode), h('td', null, String(s.decisions)), h('td', null, pc(s.accuracy)), h('td', null, pc(s.loss, 1))))));
}

function assessments(m: DashboardModel) {
  if (!m.assessments.length) return h('p', { class: 'muted' }, 'No assessments yet. They measure play on spots you have never trained.');
  return h('div', { class: 'scroll-box' }, h('table', { class: 'combo-table' },
    h('tr', null, h('th', null, 'Date'), h('th', null, 'Hands'), h('th', null, 'Score'), h('th', null, '95% range'), h('th', null, 'EV loss')),
    ...m.assessments.map((a) => h('tr', null, h('td', null, new Date(a.t).toLocaleDateString()), h('td', null, String(a.decisions)), h('td', null, pc(a.quality.mean)),
      h('td', null, `${pc(a.quality.lo)}–${pc(a.quality.hi)}`), h('td', null, pc(a.loss.mean, 1))))));
}

/** Accuracy within each confidence rating vs what the rating claims, plus the Brier score. */
function calibrationPanel(profile: LearningProfile) {
  const c = calibration(profile.decisions);
  if (!c.n) return h('p', { class: 'muted' }, 'Rate your confidence after choosing an action to see how well calibrated you are.');
  return h('div', null,
    ...c.rows.map((r) => h('div', { class: 'acc-row cal-row' }, h('span', null, r.label),
      h('div', { class: 'eq-bar' }, h('i', { style: `width:${(r.accuracy ?? 0) * 100}%` }), h('span', { class: 'cal-mark', style: `left:${r.expected * 100}%`, title: `claimed ${pc(r.expected)}` })),
      h('b', null, r.accuracy === null ? '–' : `${pc(r.accuracy)} (n=${r.n})`))),
    h('p', { class: 'muted' }, `Brier score ${c.brier!.toFixed(3)} over ${c.n} rated answers (0 is perfect; lower is better).${c.overconfident ? ' "Certain" answers are wrong more often than the rating claims: you may be overconfident.' : ''}`));
}
