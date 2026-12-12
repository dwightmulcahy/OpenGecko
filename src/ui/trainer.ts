import { CLASS_COMBOS, COMBO_C1, COMBO_C2, NUM_COMBOS, cardToString, cardsToString, classOfCombo, className } from '../engine/cards';
import { categoryOf, evaluate } from '../engine/evaluator';
import { emptyRange } from '../engine/range';
import type { MultiNodeView, NodeView } from '../engine/worker';
import type { EquityResult } from '../engine/equity';
import { ACTION_COLORS, resolveSpot, type ChartSpot } from '../data/charts';
import { MULTIWAY_PRESETS, SPOT_PRESETS, isIcmPreset, multiwayConfig, presetConfig, type MultiwayPreset } from '../data/spots';
import { sidePots, stacksOf, type MultiwayConfig } from '../engine/multiway';
import { cardChip, clear, fmt, h, pct, toast } from './dom';
import { RangeGrid, heat } from './grid';
import { equityClient, solverClient } from './client';
import { PLAYER, STREET, actionColor, session } from './session';
import { addStat, clearStats, getCharts, getStats, onProgressChange, type DrillRecord, type Grade } from './store';
import { progressNote } from './account';
import { preflopFrames, preflopTable, renderTable, SEATS, type Seat, type TableState } from './table';
import { explainPostflop, explainPreflop, getRating, rate, resetRating } from './coach';
import { newHandId, saveHand, type HandRecord, type ReplayStep } from './history';
import { historyView } from './replayView';
import { PF_NODE_INFO, type PFNode, type PFResult } from '../engine/pushfold';
import { GRADE_LABEL, toLegacy } from '../learning/grading';
import { buildFeedback, type DetailLevel, type StackFlipInput } from '../learning/feedback';
import { CONFIDENCE_LABEL, whyNote, whyQuestion, type WhyQuestion } from '../learning/metacognition';
import { detectPatterns, nextPattern } from '../learning/patterns';
import { computeAllMastery, type Mastery } from '../learning/mastery';
import { dueItems } from '../learning/scheduler';
import { WARMUP_WEIGHTS, hintFor, phaseOf, sessionSummary, stageOf, unseenConcept, type HintInput, type Phase, type Stage } from '../learning/sessions';
import { allowedFor, assessmentDue, assessmentResults, isHeldOut, pickFamily, planAssessment, seenFamilies, trainingVsUnseen, transferGaps } from '../learning/assessment';
import { stackBand } from '../learning/features';
import { boardForTexture, generateValidated, holds, preflopScenario, preflopVariation, pushfoldClass, pushfoldParams, sampleKind } from '../learning/variation';
import { DEFAULTS, cfg as lcfg, type LearningConfigInput, type VariationKind } from '../learning/config';
import { challengeLevel, conceptViews, historyOf, pick, reviewTargets, type CatalogEntry, type Pick } from '../learning/select';
import { detectLeaks } from '../learning/leaks';
import { learningLog } from '../learning/log';
import { CONCEPTS, CONCEPT_BY_ID } from '../learning/concepts';
import { openSettings } from './settings';
import { startBackgroundSolver } from './bgSolver';
import type { SolverConfig } from '../engine/solver';
import { variationStore } from './varStore';
import { chooseCached, isThreeWayFamily, type CachedDecision } from '../learning/varcache';
import { postflopEntries, preflopEntries, pushfoldEntries, rangeDrillEntries } from './catalog';
import { classTruth, frequencyTruth, gradeFrequency, groupBreakdown, scorePaint } from '../learning/rangedrills';
import { progressView } from './progress';
import { buildDecision, comboVsClass, configHash, familyKey, nutShare, postflopFamily, pushfoldFamily } from '../learning/capture';
import type { ActionRecord, DecisionRecord, Grade as Grade6, ReviewItem, ScenarioKind, Street, TrainingMode } from '../learning/types';
import { riskPremium } from '../learning/features';
import { updateSettings } from './learningStore';
import { clearSchedule, combosOfClass, dueReviews, encountersOf, getLearningProfile, patchRecordedDecision, recordDecision, scheduledCount, selectionWeights, sessionId } from './learningStore';
import { PF_PRESETS, PF_SEATS, explainPushFold, pfFrames, pickClass, randomScenario, scenarioForFamily } from './pushfold';

const GRADE_TEXT: Record<Grade, string> = { perfect: 'Perfect', good: 'Good', inaccuracy: 'Inaccuracy', mistake: 'Mistake' };
const STREETS = ['Preflop', 'Flop', 'Turn', 'River'] as const;
/** Training modes (issue #21): all use the one selector with different presets. */
const MODES: [TrainingMode | 'history' | 'progress', string, string][] = [
  ['adaptive', 'Adaptive', 'Practice weighted toward your weak, new and due concepts'],
  ['weakness', 'Weaknesses', 'Mostly your lowest-mastery concepts'],
  ['review', 'Review mistakes', 'New hands testing the spots you missed'],
  ['concept', 'Concept', 'Stay on one concept'],
  ['challenge', 'Challenge', 'The hardest spots at your level; steps up after 3 good answers'],
  ['random', 'Random', 'Uniform random drills, no adaptivity'],
  ['assessment', 'Assessment', '30 spots you have never trained, feedback at the end'],
  ['history', 'History', 'Replay your past hands'],
  ['progress', 'Progress', 'Mastery by concept, trends, reviews and unseen-spot results'],
];

function gradeOf(freq: number, maxFreq: number, evLossPct: number | null): Grade {
  if (freq >= 0.5 || freq >= maxFreq - 1e-6) return 'perfect';
  if (evLossPct === null) return freq >= 0.15 ? 'good' : freq > 0.001 ? 'inaccuracy' : 'mistake';
  if (evLossPct <= 1 || freq >= 0.15) return 'good';
  return evLossPct <= 5 ? 'inaccuracy' : 'mistake';
}
/** Shover and caller seats for the two-way push/fold calling nodes. */
const CALL_PAIRS: Partial<Record<string, [number, number]>> = { sbCallVsBtn: [0, 1], bbCallVsBtn: [0, 2], bbCallVsSb: [1, 2] };

const weightedPick = (weights: ArrayLike<number>) => {
  let tot = 0;
  for (let i = 0; i < weights.length; i++) tot += weights[i];
  let x = Math.random() * tot;
  for (let i = 0; i < weights.length; i++) { x -= weights[i]; if (x <= 0 && weights[i] > 0) return i; }
  return -1;
};

const comboCards = (k: number) => [COMBO_C1[k], COMBO_C2[k]];
const streetOf = (board: number[]) => STREET(board.length) as DrillRecord['street'];

interface Option { label: string; kind: string; color: string; freq: number; ev: number }
interface ResultArgs {
  grade: Grade; options: Option[]; chosen: number; note: string;
  /** Six-level grade label from the learning engine; falls back to the four-level text. */
  label?: string;
  /** Learning-engine decision this result belongs to (data-backed feedback and patterns). */
  decisionId?: string;
  /** Re-solved alternatives for "what would change it" (push/fold stack depths). */
  stackAlternatives?: Promise<StackFlipInput[]>;
  explain: Promise<string[]>; extra?: HTMLElement | null; review: boolean;
  next: { label: string; run: () => void };
  street: string; position: string;
  /** Header for the EV column (default "EV (bb)"). */
  evLabel?: string;
}
interface HandState {
  path: number[]; hero: number; hi: number; vi: number; heroCards: number[]; villCards: number[];
  /** 3-way hands: each player's dealt hand index and cards (hero included). */
  three?: { idx: number[]; cards: number[][] };
  line: string[]; decisions: { grade: Grade; loss: number }[]; lastActor: number;
  record: HandRecord;
}

export function trainerView(): HTMLElement {
  // Mode (how scenarios are chosen) and filters, remembered per browser
  const PREF_KEY = 'opengecko.trainer.v1';
  const prefs = (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY) || '{}') as Record<string, string>; } catch { return {}; } })();
  let mode: TrainingMode | 'history' | 'progress' = (MODES.some(([m]) => m === prefs.mode) ? prefs.mode : 'adaptive') as TrainingMode | 'history' | 'progress';
  let drill = (['any', 'preflop', 'postflop', 'pushfold', 'range'].includes(prefs.drill) ? prefs.drill : 'any') as 'any' | ScenarioKind;
  // learning settings live in the profile (they follow the player); older per-browser prefs migrate once
  {
    const legacy: LearningConfigInput = {};
    if (['any', 'cash', 'tournament'].includes(prefs.format)) legacy.focus = { format: prefs.format as 'any' };
    if (['short', 'standard', 'full'].includes(prefs.feedback)) legacy.feedback = { ...legacy.feedback, detail: prefs.feedback as 'short' };
    if (prefs.confidence) legacy.feedback = { ...legacy.feedback, confidencePrompt: prefs.confidence !== 'off' };
    if (prefs.why) legacy.feedback = { ...legacy.feedback, predictExplainRate: prefs.why === 'off' ? 0 : DEFAULTS.feedback.predictExplainRate };
    if (prefs.sessions) legacy.session = { structured: prefs.sessions !== 'off' };
    if (prefs.sessionSize) legacy.session = { ...legacy.session, length: Number(prefs.sessionSize) };
    if (Object.keys(legacy).length) updateSettings(legacy);
  }
  let format = lcfg().focus.format;
  let focus = prefs.focus || 'post.pot_odds';
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify({ mode, drill, focus })); } catch { /* ignore */ } };
  /** The selector's current pick; drill generators aim at it. */
  let currentPick: Pick | null = null;
  /** Structured session (issue #28): adaptive mode only. */
  let sess: { id: string; size: number; count: number; before: Map<string, Mastery> } | null = null;
  /** Learning stage of the current pick's concept, and the hint data for the question being shown. */
  let stageNow: Stage = 'independent';
  let hintInput: HintInput | null = null;
  let hintUsed = false;
  let pendingQ: { title: string; scenario: string; table: TableState } | null = null;
  let questionSeq = 0;
  const ANIM_KEY = 'opengecko.animate.v1';
  const animateOn = () => { try { return localStorage.getItem(ANIM_KEY) !== '0'; } catch { return true; } };
  const animToggle = h('label', { class: 'toggle', title: 'Replay the folds and bets before each decision' },
    h('input', { type: 'checkbox', checked: animateOn(), onchange: (e: Event) => { try { localStorage.setItem(ANIM_KEY, (e.target as HTMLInputElement).checked ? '1' : '0'); } catch { /* ignore */ } } }),
    ' Animate action');
  let fullHand = false;
  let hand: HandState | null = null;
  let lastDelta = 0;
  let readyAt = 0; // when the current question's buttons unlocked (decision time excludes animation)
  const decisionMs = () => (readyAt ? Math.round((clickAt || performance.now()) - readyAt) : null); // the confidence prompt is excluded
  let clickAt = 0;
  let pendingConfidence: 1 | 2 | 3 | undefined;
  let pendingWhy: DecisionRecord['why'];
  let lastWhyQ: WhyQuestion | null = null;
  const actionsOf = (opts: Option[]): ActionRecord[] => opts.map((o) => ({ label: o.label, kind: o.kind, freq: Number.isFinite(o.freq) ? o.freq : null, ev: Number.isFinite(o.ev) ? o.ev : null }));
  /** Records a learning-engine decision; never lets a capture bug break the drill. */
  const capture = (build: () => Parameters<typeof buildDecision>[0]) => {
    try {
      const input = build();
      if (sess && mode === 'adaptive' && input.source !== 'assessment') { input.sessionId = sess.id; sess.count++; }
      if (hintUsed) input.hint = true;
      if (stageNow === 'worked' && input.source !== 'assessment') {
        input.worked = true;
        const st = getLearningProfile().settings as { workedShown?: Record<string, boolean> };
        if (currentPick) st.workedShown = { ...st.workedShown, [currentPick.concept]: true };
        learningLog.emit('stage.worked_shown', { concept: currentPick?.concept });
      }
      const d = buildDecision(input); recordDecision(d); return d;
    } catch (e) { console.warn('learning capture failed', e); return null; }
  };
  const stage = h('div', { class: 'drill' });
  const statsEl = h('div', { class: 'panel stats' });
  const modeSeg = h('div', { class: 'seg' });
  const spotFilter = h('select', { 'aria-label': 'Preflop spot', onchange: () => next() });
  const pfPresetSel = h('select', { 'aria-label': 'Tournament spot', onchange: () => next() }, h('option', { value: '' }, 'All tournament spots'),
    ...PF_PRESETS.map((p) => h('option', { value: p.id }, p.name)));
  const newSpotBtn = h('button', { class: 'ghost sm', onclick: () => loadSpot('river') }, 'New random river');
  const fullToggle = h('label', { class: 'toggle' }, h('input', { type: 'checkbox', onchange: (e: Event) => { fullHand = (e.target as HTMLInputElement).checked; nextPostflop(); } }), ' Play full hands');
  let keyHandler: ((e: KeyboardEvent) => void) | null = null;

  const treeKey = () => (session.config ? `${cardsToString(session.config.board)}|${session.config.startingPot}|${session.config.effectiveStack}` : '');

  const drillSel = h('select', { 'aria-label': 'Drill', onchange: (e: Event) => { drill = (e.target as HTMLSelectElement).value as typeof drill; savePrefs(); renderMode(); next(); } },
    ...([['any', 'All drills'], ['preflop', 'Preflop'], ['postflop', 'Postflop'], ['pushfold', 'Push/fold (ICM)'], ['range', 'Range drills']] as const).map(([v, l]) => h('option', { value: v, selected: drill === v }, l)));
  const formatSel = h('select', { 'aria-label': 'Format', onchange: (e: Event) => { format = (e.target as HTMLSelectElement).value as typeof format; updateSettings({ focus: { format } }); next(); } },
    ...([['any', 'Any format'], ['cash', 'Cash'], ['tournament', 'Tournament']] as const).map(([v, l]) => h('option', { value: v, selected: format === v }, l)));
  const conceptSel = h('select', { 'aria-label': 'Concept', onchange: (e: Event) => { focus = (e.target as HTMLSelectElement).value; savePrefs(); next(); } },
    ...CONCEPTS.filter((c) => c.id !== 'pf.4bet').map((c) => h('option', { value: c.id, selected: focus === c.id }, c.name)));

  const settingsBtn = h('button', { class: 'ghost sm', title: 'Learning settings', onclick: () => openSettings(() => { format = lcfg().focus.format; formatSel.value = format; sess = null; next(); }) }, '⚙ Settings');

  function renderMode() {
    clear(modeSeg, ...MODES.map(([m, label, title]) => h('button', { class: mode === m ? 'on' : '', title, onclick: () => { mode = m; savePrefs(); renderMode(); next(); } }, label)));
    const filters = mode !== 'history' && mode !== 'progress';
    drillSel.style.display = formatSel.style.display = filters ? '' : 'none';
    conceptSel.style.display = mode === 'concept' ? '' : 'none';
    pfPresetSel.style.display = filters && drill === 'pushfold' ? '' : 'none';
    spotFilter.style.display = filters && drill === 'preflop' ? '' : 'none';
    newSpotBtn.style.display = fullToggle.style.display = filters && drill === 'postflop' ? '' : 'none';
    clear(spotFilter, h('option', { value: '' }, 'All spots'), ...getCharts().map((s, i) => h('option', { value: String(i) }, s.name)));
  }
  const next = () => (mode === 'history' ? showHistory() : mode === 'progress' ? showProgress() : mode === 'assessment' ? assessmentNext() : fullHand && drill === 'postflop' ? nextPostflop() : nextSelected());

  /** End of a structured session: summary, then the next session. */
  function showSessionSummary() {
    const s = sess!;
    const prof = getLearningProfile(), now = Date.now();
    const mine = prof.decisions.filter((d) => d.sessionId === s.id);
    const sum = sessionSummary(mine, s.before, computeAllMastery(prof.decisions, { now }), prof, now);
    learningLog.emit('session.done', { id: s.id, decisions: sum.decisions, accuracy: sum.accuracy });
    keyHandler = (e) => { if (e.key === 'Enter') { e.preventDefault(); sess = null; next(); } };
    clear(stage, h('div', { class: 'session-summary' },
      h('h3', null, 'Session complete'),
      h('div', { class: 'stat-tiles four' },
        tile('Hands', String(sum.decisions)), tile('Accuracy', pct(sum.accuracy, 0)),
        tile('EV loss / hand', sum.loss === null ? '–' : `${(sum.loss * 100).toFixed(1)}%`), tile('Next reviews', sum.nextReview.replace(/^next review /, ''))),
      sum.moved.length ? h('div', null, h('h4', null, 'Concepts that moved'), ...sum.moved.map((m) => h('div', { class: 'acc-row' }, h('span', null, m.name),
        h('b', null, `${Math.round(m.before)} → ${Math.round(m.after)}`), h('span', { class: 'muted' }, `confidence ${pct(m.confidence, 0)}`)))) : null,
      sum.mistakes.length ? h('div', null, h('h4', null, 'Worth reviewing'), h('ul', { class: 'explain' }, ...sum.mistakes.map((x) => h('li', null, `${x.text} (${GRADE_LABEL[x.grade as Grade6]})`)))) : null,
      sum.focus ? h('p', { class: 'pattern' }, h('b', null, 'Focus next: '), sum.focus) : null,
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { sess = null; next(); } }, 'Next session ⏎'))));
    renderStats();
  }

  // ------------------------------------------------------------ assessment (issue #23)
  /** The running assessment: 30 held-out, never-seen spots, stratified by concept importance. */
  let assess: { id: string; plan: CatalogEntry[]; i: number; skipped: number } | null = null;
  function startAssessment() {
    const cat = catalog().filter((e) => (e.kind !== 'postflop' || session.solved) && e.kind !== 'range' && e.kind !== 'frequency');
    assess = { id: `a${Date.now().toString(36)}`, plan: planAssessment(cat, Math.random), i: 0, skipped: 0 };
    learningLog.emit('assessment.start', { id: assess.id, planned: assess.plan.length });
  }
  function assessmentNext(): unknown {
    if (!assess || assess.i >= assess.plan.length) {
      if (assess && assess.i >= assess.plan.length) return assessmentSummary();
      startAssessment();
    }
    const a = assess!;
    if (!a.plan.length) { clear(stage, h('p', { class: 'muted' }, 'No assessment spots match these filters.')); return; }
    const entry = a.plan[a.i++];
    currentPick = { concept: entry.concepts[0], entry, bucket: 'mode', reason: 'assessment', avoidKeys: [], avoidFamilies: [], debug: { weights: {}, candidates: [] } };
    served = null;
    if (entry.kind === 'preflop') return nextPreflop();
    if (entry.kind === 'pushfold') return nextPushFold();
    return session.solved ? nextPostflop() : assessmentSkip();
  }
  /** No fresh held-out family for this entry: swap in another preflop / push-fold entry. */
  function assessmentSkip(): unknown {
    if (!assess) return;
    assess.skipped++;
    const pool = catalog().filter((e) => e.kind === 'preflop' || e.kind === 'pushfold');
    if (assess.skipped <= 40 && pool.length) assess.plan.push(pool[Math.floor(Math.random() * pool.length)]);
    return assessmentNext();
  }
  function assessmentSummary() {
    const a = assess!;
    const all = getLearningProfile().decisions;
    const mine = all.filter((d) => d.assessmentId === a.id);
    const [r] = assessmentResults(mine, Math.random);
    const tvu = trainingVsUnseen(all);
    const gaps = transferGaps(all).filter((g) => g.warning);
    const pc = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
    learningLog.emit('assessment.done', { id: a.id, decisions: mine.length, quality: r?.quality.mean, loss: r?.loss.mean });
    keyHandler = null;
    clear(stage, h('div', { class: 'assess-summary' },
      h('h3', null, 'Assessment complete'),
      r ? h('div', { class: 'stat-tiles four' },
        tile('Unseen score', pc(r.quality.mean)),
        tile('EV loss / hand', `${(r.loss.mean * 100).toFixed(1)}%`),
        tile('95% range', `${(r.loss.lo * 100).toFixed(1)}–${(r.loss.hi * 100).toFixed(1)}%`),
        tile('Avg time', r.meanDecisionMs ? `${(r.meanDecisionMs / 1000).toFixed(1)} s` : '–')) : h('p', { class: 'muted' }, 'No graded answers.'),
      h('p', { class: 'note' }, `Training ${pc(tvu.training.quality)} vs unseen spots ${pc(tvu.unseen.quality)}. These spots are held out from training, so this measures how well your play transfers.`),
      tvu.warning || gaps.length ? h('p', { class: 'warn' }, `You score much better on trained spots than on new ones${gaps.length ? ` (${gaps.slice(0, 3).map((g) => CONCEPT_BY_ID.get(g.concept)?.name ?? g.concept).join(', ')})` : ''}: you may be memorising answers rather than the ideas behind them.`) : null,
      h('table', { class: 'combo-table' }, h('tr', null, h('th', null, '#'), h('th', null, 'Spot'), h('th', null, 'Concept'), h('th', null, 'Your play'), h('th', null, 'Grade')),
        ...mine.map((d, i) => h('tr', null, h('td', null, String(i + 1)), h('td', null, `${d.spot.heroPos} ${d.spot.handClass}${d.spot.board.length ? ' · ' + cardsToString(d.spot.board) : ''}`),
          h('td', null, CONCEPT_BY_ID.get(d.concepts.find((t) => t.primary)?.id ?? '')?.name ?? '–'), h('td', null, d.actions[d.chosen]?.label ?? ''), h('td', null, d.grade ? GRADE_LABEL[d.grade] : '')))),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => { assess = null; mode = 'adaptive'; savePrefs(); renderMode(); next(); } }, 'Back to training'))));
    assess = null;
    renderStats();
  }

  /** Builds the catalog for the current filters. */
  function catalog(): CatalogEntry[] {
    const charts = getCharts();
    const spot = drill === 'preflop' && spotFilter.value ? charts[Number(spotFilter.value)] : null;
    return [
      ...preflopEntries(spot ? [spot] : charts),
      // postflop needs a solve: offered once a tree is loaded, when asked for, or after a first few hands (then a random river is solved)
      ...(session.solved || drill === 'postflop' || getLearningProfile().decisions.length >= 10
        ? postflopEntries(session.solved && session.config ? session.config.board.length : null, session.solved && session.config ? (session.config.icm ? 'tournament' : 'cash') : format === 'tournament' ? 'tournament' : 'cash') : []),
      // turn reviews can be served from the background cache even when no turn tree is loaded
      ...((getLearningProfile().schedule ?? []).some((it) => it.familyKey.startsWith('postflop:turn:') && !isThreeWayFamily(it.familyKey)) && !(session.solved && session.config && session.config.board.length <= 4)
        ? postflopEntries(4).filter((e) => e.street === 'turn') : []),
      // 3-way reviews too (issues #50, #62): entries for the earliest street with a scheduled 3-way family
      ...((): CatalogEntry[] => {
        if (session.solved || threeWay || drill === 'postflop' || getLearningProfile().decisions.length >= 10) return [];
        const sts = (getLearningProfile().schedule ?? []).filter((it) => isThreeWayFamily(it.familyKey)).map((it) => it.familyKey.split(':')[1]);
        return sts.length ? postflopEntries(sts.includes('flop') ? 3 : sts.includes('turn') ? 4 : 5) : [];
      })(),
      ...pushfoldEntries(drill === 'pushfold' ? pfPresetSel.value : ''),
      ...rangeDrillEntries(spot ? [spot] : charts, session.solved && session.config ? { street: streetOf(session.config.board)!.toLowerCase() as Street } : null),
    ];
  }

  /** Asks the selector what to practise next and hands it to the matching drill generator. */
  function nextSelected(): unknown {
    served = null; cachedCtx = null;
    const prof = getLearningProfile(), now = Date.now();
    let m = mode as TrainingMode;
    const leaks = detectLeaks(prof.decisions);
    const views = conceptViews(prof, now, undefined, leaks);
    const cat = catalog().filter((e) => drill !== 'range' || e.kind === 'range' || e.kind === 'frequency');
    const worked = ((prof.settings as { workedShown?: Record<string, boolean> }).workedShown ??= {});
    // structured sessions: warm-up → main → close (due reviews, then one new concept as a worked example) → summary
    let phase: Phase = 'main', weights = selectionWeights(leaks), focusConcept = focus, targets: ReturnType<typeof reviewTargets> | undefined;
    if (m === 'adaptive' && !lcfg().adaptive.enabled) m = 'random'; // adaptive off: uniform drills
    if (m === 'adaptive' && lcfg().session.structured) {
      if (!sess) sess = { id: `${sessionId}-${Date.now().toString(36)}`, size: lcfg().session.length, count: 0, before: computeAllMastery(prof.decisions, { now, leaks }) };
      if (sess.count >= sess.size) return showSessionSummary();
      phase = phaseOf(sess.count, sess.size);
      if (phase === 'warmup') weights = WARMUP_WEIGHTS;
      if (phase === 'close-review') {
        const due = new Set(dueItems(prof, now).map((it) => it.key));
        targets = reviewTargets(prof, now).filter((t) => due.has(`${t.concept}|${t.familyKey}`));
        if (targets.length) m = 'review';
      }
      if (phase === 'close-new') {
        const usable = cat.filter((e) => (drill === 'any' || drill === 'range' || e.kind === drill) && (format === 'any' || e.format === format));
        const c = unseenConcept([...new Set(usable.flatMap((e) => e.concepts))].filter((x) => x !== 'pf.4bet'), views, worked);
        if (c) { m = 'concept'; focusConcept = c; }
      }
    }
    const p = pick({
      mode: m, format, kind: drill === 'range' ? 'any' : drill, focusConcept,
      concepts: views, history: historyOf(prof.decisions), weights,
      challengeLevel: m === 'challenge' ? challengeLevel(prof.decisions) : undefined,
      reviewTargets: m === 'review' ? targets ?? reviewTargets(prof, now) : undefined,
    }, cat, undefined, Math.random);
    currentPick = p;
    // worked example → hints → independent (not in Random, Review, Challenge or Assessment)
    stageNow = p && (m === 'adaptive' || m === 'concept' || m === 'weakness') ? stageOf(views.get(p.concept), !!worked[p.concept]) : 'independent';
    if (p && stageNow === 'worked' && p.entry.kind !== 'preflop' && p.entry.kind !== 'postflop' && p.entry.kind !== 'pushfold') stageNow = 'help';
    if (p) learningLog.emit('stage', { concept: p.concept, stage: stageNow, phase });
    if (!p) {
      clear(stage, h('div', { class: 'empty' }, h('h3', null, 'Nothing to practise with these filters'),
        h('p', { class: 'muted' }, mode === 'concept' ? 'That concept has no drill for this format. Try another concept or format.' : 'Try another drill type or format.')));
      return;
    }
    learningLog.emit('select.pick', { mode: m, concept: p.concept, classId: p.entry.id, bucket: p.bucket, reason: p.reason, targetFamily: p.targetFamily,
      weights: p.debug.weights, top: p.debug.candidates.map((c) => ({ concept: c.concept, priority: +c.priority.toFixed(3), terms: c.terms })) });
    if (p.entry.kind === 'preflop') return nextPreflop();
    if (p.entry.kind === 'pushfold') return nextPushFold();
    if (p.entry.kind === 'range' || p.entry.kind === 'frequency') return nextRangeDrill(p.entry);
    // a due turn review: served from the background cache once a variation is solved (never blocks)
    if (p.targetFamily && isThreeWayFamily(p.targetFamily)) return serveCached3(p).then((ok) => (ok ? undefined : postflopFallback(p)));
    if (p.targetFamily?.startsWith('postflop:turn:')) {
      return serveCachedTurn(p).then((ok) => (ok ? undefined : postflopFallback(p)));
    }
    return postflopFallback(p);
  }

  function postflopFallback(p: Pick): unknown {
    if (threeWay) return fullHand ? startFullHand3() : nextMultiway();
    if (!session.solved) {
      if (mode === 'random' && drill === 'postflop') return nextPostflop(); // explicit postflop drills keep the spot picker
      return loadSpot('river');
    }
    // a due river review on a trainer-made river: re-solve a new board (about 1 s) so the hand isn't a repeat
    const fam = p.targetFamily?.split(':');
    if (fam && fam[1] === 'river' && session.source === 'trainer' && session.config?.board.length === 5) {
      const { kind, item } = variationKindFor(p);
      if (kind !== 'exact') {
        const board = kind === 'concept' ? null : boardForTexture(fam[4], 5, Math.random, session.config.board);
        noteVariation(item, board || kind === 'concept' ? kind : 'fallback', board ? `new ${fam[4]} board` : kind === 'concept' ? 'new random board' : 'no board with that texture');
        return loadSpot('river', board ? cardsToString(board) : undefined);
      }
      noteVariation(item, 'exact', 'same tree');
    }
    return nextPostflop();
  }
  /** A cached background-solved decision being shown (issue #22): replaces the loaded tree's context. */
  let cachedCtx: { config: SolverConfig; positions: [Seat, Seat]; expl: number; key: string; evs: Float32Array[] } | null = null;
  /** Serves a due turn review from the background cache. False when nothing is cached for the family yet. */
  async function serveCachedTurn(pk: Pick): Promise<boolean> {
    if (!pk.targetFamily) return false;
    let entries: CachedDecision[] = [];
    try { entries = await variationStore().byFamily(pk.targetFamily); } catch { return false; }
    const e = chooseCached(entries, new Set(pk.avoidKeys));
    if (!e) return false;
    const v = e.view as NodeView, hero = v.player, hi = weightedPick(v.reach[hero]);
    if (hi < 0) return false;
    cachedCtx = { config: e.config as SolverConfig, positions: e.positions as [Seat, Seat], expl: e.exploitabilityPct, key: e.configHash, evs: e.evs };
    const item = getLearningProfile().schedule?.find((it) => it.familyKey === pk.targetFamily && it.concept === pk.concept);
    noteVariation(item, 'near', `cached turn variation on ${cardsToString(e.board)}`);
    void variationStore().touch(e.key, Date.now());
    await presentDecision(v, e.path, e.line, hero, hi, mode === 'review');
    return true;
  }
  /** Variation served for the current review (stored on the decision). */
  let served: { kind: VariationKind | 'fallback'; of?: string } | null = null;
  /** Picks a variation kind for a due review item and remembers it for contrast pairing. */
  function variationKindFor(pk: Pick): { kind: VariationKind; item: ReviewItem | undefined } {
    const item = getLearningProfile().schedule?.find((it) => it.familyKey === pk.targetFamily && it.concept === pk.concept);
    const kind = sampleKind(Math.random, { allowExact: mode === 'review' || item?.lastQuality === 0, lastKind: item?.lastVariation ?? null });
    return { kind, item };
  }
  function noteVariation(item: ReviewItem | undefined, kind: VariationKind | 'fallback', evidence: string, of?: string) {
    served = { kind, of };
    if (item && kind !== 'fallback') item.lastVariation = kind;
    learningLog.emit(kind === 'fallback' ? 'variation.fallback' : 'variation.served', { kind, family: item?.familyKey, evidence, of });
  }
  /** Selection metadata stored on the decision record. */
  const selection = () => (currentPick ? { concept: currentPick.concept, classId: currentPick.entry.id, bucket: currentPick.bucket, reason: currentPick.reason } : undefined);
  const variationFields = () => ({
    ...(pendingConfidence ? { confidence: pendingConfidence } : {}),
    ...(pendingWhy ? { why: pendingWhy } : {}),
    ...(served ? { variation: served.kind, ...(served.of ? { variationOf: served.of } : {}) } : {}),
    ...(mode === 'assessment' && assess ? { source: 'assessment' as const, assessmentId: assess.id } : {}),
  });
  const trainingMode = (): TrainingMode => (mode === 'history' || mode === 'progress' ? 'random' : mode);
  function showHistory(openDecisionId?: string) {
    hand = null;
    keyHandler = null;
    clear(stage, historyView((f) => { keyHandler = f; }, openDecisionId));
  }
  function showProgress() {
    hand = null;
    keyHandler = null;
    clear(stage, progressView(getLearningProfile(), {
      practise: (familyKey, concept) => {
        if (getLearningProfile().schedule?.some((it) => it.familyKey === familyKey)) mode = 'review'; else { mode = 'concept'; focus = concept; }
        savePrefs(); renderMode(); next();
      },
      replay: (id) => { mode = 'history'; renderMode(); showHistory(id); },
    }));
  }

  // ------------------------------------------------------------ preflop
  function nextPreflop(): unknown {
    const charts = getCharts();
    const pk = currentPick?.entry.kind === 'preflop' ? currentPick : null;
    const spotId = pk?.entry.id.slice(4);
    // target family (a due review): same spot and hand class, fresh suits
    const target = pk?.targetFamily?.split(':');
    const due = !!target && target[1] === spotId;
    let spot: ChartSpot = charts.find((s) => s.id === spotId) ?? charts[Math.floor(Math.random() * charts.length)];
    let combo = -1;
    served = null;
    const classCombos = due ? combosOfClass(target![2]) : [];
    if (classCombos.length) {
      // a due review: serve a solver-checked variation (near / concept / contrast / exact) of the missed family
      combo = classCombos[Math.floor(Math.random() * classCombos.length)];
      const { kind, item } = variationKindFor(pk!);
      const orig = preflopScenario(spot, combo);
      const r = preflopVariation(orig, kind, pk!.concept, charts, Math.random);
      if (r?.value) { spot = charts.find((s) => s.id === r.value.spotId)!; combo = r.value.combo; noteVariation(item, kind, r.evidence, orig.key); }
      else noteVariation(item, 'fallback', r ? r.rejected.join('; ') : 'unknown spot', orig.key);
    } else if (mode === 'assessment') {
      // a held-out hand class the player has never seen in this spot
      const fam = pickFamily(Array.from({ length: 169 }, (_, i) => `preflop:${spot.id}:${className(Math.floor(i / 13), i % 13)}`), 'assessment', seenFamilies(getLearningProfile().decisions), Math.random);
      if (!fam) return assessmentSkip();
      const cs = combosOfClass(fam.split(':')[2]);
      combo = cs[Math.floor(Math.random() * cs.length)];
    } else {
      const res0 = resolveSpot(spot);
      const playable = new Float32Array(NUM_COMBOS).map((_, k) => (res0.fold[k] < 0.999 ? 1 : 0));
      const famOf = (k: number) => { const [rr, cc] = classOfCombo(k); return `preflop:${spot.id}:${className(rr, cc)}`; };
      // honour the selector's no-repeat lists (exact combo within 50, same hand class within 8) and never touch the assessment pool
      for (let tries = 0; tries < 12; tries++) {
        combo = Math.random() < 0.75 ? weightedPick(playable) : Math.floor(Math.random() * NUM_COMBOS);
        if (isHeldOut(famOf(combo))) continue;
        if (!pk || (!pk.avoidKeys.includes(`${spot.id}:${combo}`) && !pk.avoidFamilies.includes(famOf(combo)))) break;
      }
      if (combo < 0 || isHeldOut(famOf(combo))) {
        const cs = combosOfClass(pickFamily(Array.from({ length: 169 }, (_, i) => `preflop:${spot.id}:${className(Math.floor(i / 13), i % 13)}`), 'training', new Set(), Math.random)!.split(':')[2]);
        combo = cs[Math.floor(Math.random() * cs.length)];
      }
    }
    const res = resolveSpot(spot);
    const options: Option[] = [...spot.actions.map((a, i) => ({ label: a.label, kind: i === 0 ? 'raise' : 'call', color: a.color, freq: res.actions[i][combo], ev: NaN })),
      { label: 'Fold', kind: 'fold', color: ACTION_COLORS.fold, freq: res.fold[combo], ev: NaN }];
    const scenario = spot.villain ? `${spot.villain} opens. Action is on you in the ${spot.hero}.` : `Folded to you in the ${spot.hero}.`;
    const heroCards = comboCards(combo);
    const [r, c] = classOfCombo(combo);

    const answer = (i: number) => {
      const cls = className(r, c), fam = [spot.id, cls];
      const clsIdx = new Int16Array(NUM_COMBOS).map((_, k) => { const [a, b] = classOfCombo(k); return a * 13 + b; });
      const d = capture(() => ({
        kind: 'preflop', sessionId, mode: trainingMode(), selection: selection(), ...variationFields(), key: `${spot.id}:${combo}`, family: fam, actions: actionsOf(options), chosen: i,
        spot: { street: 'preflop', heroPos: spot.hero, villainPos: spot.villain ?? null, players: spot.villain ? 2 : 6, effStackBb: 100,
          potBb: spot.villain ? 1.5 + open : 1.5, facingBb: spot.villain ? open - (spot.hero === 'BB' ? 1 : spot.hero === 'SB' ? 0.5 : 0) : 0,
          line: spot.villain ? [`${spot.villain} Raise ${open}`] : [], heroCards, handClass: cls, spotId: spot.id, spotGroup: spot.group,
          comboVsClass: comboVsClass([...res.actions, res.fold], new Float32Array(NUM_COMBOS).fill(1), clsIdx, combo) },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`preflop:${fam.join(':')}`),
        solver: { engine: 'chart', version: '1', configHash: configHash(spot.id) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), null);
      record({ t: Date.now(), mode: 'preflop', category: spot.name, grade, evLoss: NaN, street: 'Preflop', position: spot.hero, potType: spot.group, review: due }, d?.grade === 'unscorable');
      const g = new RangeGrid();
      g.render((rr, cc) => {
        const ks = CLASS_COMBOS[rr * 13 + cc];
        const avg = (arr: Float32Array) => ks.reduce((s, k) => s + arr[k], 0) / ks.length;
        return { bars: [...spot.actions.map((a, ai) => ({ color: a.color, frac: avg(res.actions[ai]) })), { color: ACTION_COLORS.fold, frac: avg(res.fold) }] };
      });
      g.select(r, c);
      const share = [...res.actions, res.fold].map((a) => a.reduce((s, v) => s + v, 0) / NUM_COMBOS);
      const explain = (async () => {
        let eq: number | null = null;
        const opener = spot.villain ? charts.find((s) => s.id === `rfi-${spot.villain!.toLowerCase()}`) : undefined;
        if (opener) {
          const heroR = emptyRange(); heroR[combo] = 1;
          try {
            const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, resolveSpot(opener).actions[0]], board: [], dead: [], samples: 30_000 });
            eq = e.equity[0];
          } catch { /* explanation works without equity */ }
        }
        return explainPreflop(className(r, c), spot.hero, spot.villain, options, share, eq);
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, decisionId: d?.id, options, chosen: i, note: `${className(r, c)} in ${spot.name}`, explain, review: due, street: 'Preflop', position: spot.hero,
        extra: h('div', null, h('h4', null, 'Whole range'), h('div', { class: 'grid-wrap small' }, g.el)),
        next: { label: 'Next hand', run: next } });
    };
    const open = spot.villain === 'SB' ? 3 : 2.5;
    const table = preflopTable(spot.hero as Seat, heroCards, spot.villain as Seat | undefined, open);
    const prompt = spot.villain
      ? [seatTag(spot.villain, 'villain'), ` opens ${open} bb `, h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(spot.hero, 'hero')]
      : ['Folded to you ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(spot.hero, 'hero')];
    hintInput = { kind: 'preflop', heroPos: spot.hero, verb: spot.villain ? 'continues with' : 'opens', rangeShare: 1 - res.fold.reduce((a, b) => a + b, 0) / NUM_COMBOS };
    renderQuestion('6-max · 100bb · ' + spot.name, scenario, table, options, answer, mode === 'review', prompt,
      preflopFrames(spot.hero as Seat, heroCards, spot.villain as Seat | undefined, open));
  }

  // ---------------------------------------------------------- push/fold
  async function nextPushFold() {
    hand = null;
    clear(stage, h('p', { class: 'muted' }, 'Solving the push/fold equilibrium…'));
    const pk = currentPick?.entry.kind === 'pushfold' ? currentPick : null;
    const [, presetId, nodeId] = pk ? pk.entry.id.split(':') : [];
    let sc = (pk?.targetFamily && scenarioForFamily(pk.targetFamily)) || randomScenario(presetId ?? pfPresetSel.value);
    if (pk && !pk.targetFamily && nodeId) sc = { ...sc, node: nodeId as PFNode };
    served = null;
    // training never uses held-out preset/node/stack-band families; an assessment uses only fresh held-out ones
    {
      const heroSeat = PF_NODE_INFO[sc.node].hero;
      const bands = ['s', 'm', 'l', 'x'].map((b) => `pushfold:${sc.preset.id}:${sc.node}:${b}`);
      const src = mode === 'assessment' ? 'assessment' : 'training';
      const cur = `pushfold:${sc.preset.id}:${sc.node}:${stackBand(sc.stacks[heroSeat])}`;
      if (!allowedFor(src, cur) || (src === 'assessment' && seenFamilies(getLearningProfile().decisions).has(cur))) {
        const fam = pickFamily(bands, src, seenFamilies(getLearningProfile().decisions), Math.random);
        if (!fam) { if (src === 'assessment') return assessmentSkip(); }
        else sc = scenarioForFamily(fam) ?? sc;
      }
    }
    let pfVar: { kind: VariationKind; item: ReviewItem | undefined } | null = null;
    if (pk?.targetFamily) {
      pfVar = variationKindFor(pk);
      if (pfVar.kind === 'concept') { // same node, the hero's stack in another band
        const heroSeat = PF_NODE_INFO[sc.node].hero;
        sc = { ...sc, stacks: pushfoldParams({ presetId: sc.preset.id, node: sc.node, stacks: sc.stacks, heroSeat }, 'concept', Math.random).stacks };
      }
    }
    const cfg = { stacks: sc.stacks, payouts: sc.preset.payouts };
    let icmR: PFResult, chipR: PFResult;
    try {
      [icmR, chipR] = await Promise.all([
        equityClient.request<PFResult>({ type: 'pushfold', config: { ...cfg, mode: 'icm' } }),
        solverClient.request<PFResult>({ type: 'pushfold', config: { ...cfg, mode: 'chip' } }),
      ]);
    } catch (e) { clear(stage, h('p', { class: 'err' }, (e as Error).message)); return; }
    const info = PF_NODE_INFO[sc.node], heroSeat = PF_SEATS[info.hero];
    // deal a class that still tests the picked concept (e.g. ICM and chip EV disagree for icm.risk_premium)
    let ci = pickClass(icmR.strategy[sc.node], chipR.strategy[sc.node]);
    if (pk) {
      const g = generateValidated((t) => (t === 0 ? ci : pickClass(icmR.strategy[sc.node], chipR.strategy[sc.node])),
        (k) => holds(pk.concept, { kind: 'pushfold', actions: [], icm: { icmFreq: icmR.strategy[sc.node][k], chipFreq: chipR.strategy[sc.node][k] } }));
      if (g.value !== null) ci = g.value;
      if (pfVar) {
        if (pfVar.kind === 'contrast') { // flip the action of the class first dealt
          const flip = pushfoldClass(icmR.strategy[sc.node], ci, icmR.strategy[sc.node][ci] >= 0.5 ? 'act' : 'fold', 'contrast', Math.random);
          if (flip !== null) ci = flip;
          noteVariation(pfVar.item, flip !== null ? 'contrast' : 'fallback', flip !== null ? 'neighbouring class with the other action' : 'no neighbouring class flips the action');
        } else noteVariation(pfVar.item, g.value !== null ? pfVar.kind : 'fallback', g.value !== null ? g.evidence : g.rejected.join('; '));
      }
    }
    const combos = CLASS_COMBOS[ci], combo = combos[Math.floor(Math.random() * combos.length)];
    const heroCards = comboCards(combo);
    const [r, c] = [Math.floor(ci / 13), ci % 13];
    const name = className(r, c);
    const pushFreq = icmR.strategy[sc.node][ci];
    const [evFold, evAct] = [icmR.ev[sc.node][0][ci], icmR.ev[sc.node][1][ci]];
    const options: Option[] = [
      { label: 'Fold', kind: 'fold', color: ACTION_COLORS.fold, freq: 1 - pushFreq, ev: evFold * 100 },
      { label: info.act === 'Push' ? 'All-in' : 'Call', kind: info.act === 'Push' ? 'allin' : 'call', color: info.act === 'Push' ? ACTION_COLORS.allin : ACTION_COLORS.call, freq: pushFreq, ev: evAct * 100 },
    ];
    const answer = (i: number) => {
      const lossPool = Math.max(0, Math.max(options[0].ev, options[1].ev) - options[i].ev); // % of the prize pool
      // 0.2% of the pool ≈ "good", 1% ≈ "inaccuracy" (scaled onto the shared grading thresholds)
      const eff = Math.min(...sc.stacks), fam = pushfoldFamily(sc.preset.id, sc.node, sc.stacks[info.hero]);
      const d = capture(() => ({
        kind: 'pushfold', sessionId, mode: trainingMode(), selection: selection(), ...variationFields(), key: `${sc.preset.id}:${sc.node}:${sc.stacks.join('-')}:${name}`, family: fam, actions: actionsOf(options), chosen: i,
        spot: { street: 'preflop', heroPos: heroSeat, players: 3, effStackBb: eff, potBb: 1.5, heroCards, handClass: name, spotGroup: sc.preset.id,
          icm: { payouts: [...sc.preset.payouts], stacks: [...sc.stacks], node: sc.node, chipFreq: chipR.strategy[sc.node][ci], icmFreq: pushFreq,
            riskPremium: CALL_PAIRS[sc.node] ? riskPremium(sc.stacks, sc.preset.payouts, ...CALL_PAIRS[sc.node]!) : null } },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`pushfold:${fam.join(':')}`),
        solver: { engine: 'pushfold-fp', version: '1', configHash: configHash(cfg) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(options[0].freq, options[1].freq), lossPool * 5);
      record({ t: Date.now(), mode: 'preflop', category: `Push/fold · ${info.label}`, grade, evLoss: NaN, street: 'Preflop', position: heroSeat, potType: `Push/fold · ${sc.preset.short}`, review: false }, d?.grade === 'unscorable');
      const villainIdx = sc.node === 'sbCallVsBtn' || sc.node === 'bbCallVsBtn' || sc.node === 'bbOvercall' ? 'btnPush' : sc.node === 'bbCallVsSb' ? 'sbPush' : null;
      const explain = (async () => {
        let eq: number | null = null;
        if (villainIdx) {
          const s = icmR.strategy[villainIdx];
          const vill = emptyRange();
          for (let k = 0; k < 169; k++) for (const kk of CLASS_COMBOS[k]) vill[kk] = s[k];
          const heroR = emptyRange(); heroR[combo] = 1;
          try { eq = (await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, vill], board: [], dead: [], samples: 30_000 })).equity[0]; } catch { /* optional */ }
        }
        return explainPushFold(sc, name, icmR, chipR, ci, eq);
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, decisionId: d?.id, options, chosen: i, review: false, explain, street: 'Preflop', position: heroSeat,
        note: `Prize-pool equity lost: ${fmt(lossPool, 2)}% of the pool`, evLabel: 'Equity (% of pool)',
        stackAlternatives: (async () => {
          // re-solve with the hero's stack shallower / deeper to see whether the answer flips
          const seat = info.hero, alts = [sc.stacks[seat] - 5, sc.stacks[seat] + 6].filter((x) => x >= 5 && x <= 25);
          const out: StackFlipInput[] = [];
          for (const st of alts) {
            const stacks = [...sc.stacks] as [number, number, number]; stacks[seat] = st;
            try { const r = await equityClient.request<PFResult>({ type: 'pushfold', config: { stacks, payouts: sc.preset.payouts, mode: 'icm' } }); out.push({ stack: st, freq: r.strategy[sc.node][ci] }); } catch { /* skip */ }
          }
          return out;
        })(),
        extra: compareGrids(icmR.strategy[sc.node], chipR.strategy[sc.node], ci, info.act),
        next: { label: 'Next hand', run: next } });
    };
    const { frames, final } = pfFrames(sc, heroCards);
    const prior = sc.node === 'sbCallVsBtn' || sc.node === 'bbCallVsBtn' ? ['BTN', sc.stacks[0]] as const : sc.node === 'bbCallVsSb' ? ['SB', sc.stacks[1]] as const : null;
    const prompt = sc.node === 'bbOvercall'
      ? [seatTag('BTN', 'villain'), ` shoves ${sc.stacks[0]} bb, `, seatTag('SB', 'villain'), ' calls ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')]
      : prior
      ? [seatTag(prior[0], 'villain'), ` shoves ${prior[1]} bb `, h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')]
      : [sc.node === 'sbPush' ? 'BTN folds ' : 'First to act ', h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(heroSeat, 'hero')];
    hintInput = { kind: 'pushfold', effStackBb: Math.min(...sc.stacks), riskPremium: CALL_PAIRS[sc.node] ? riskPremium(sc.stacks, sc.preset.payouts, ...CALL_PAIRS[sc.node]!) : null };
    renderQuestion(`${sc.preset.name} · stacks ${sc.stacks.join(' / ')} bb`, `${info.label}, ${sc.preset.short}`, final, options, answer, mode === 'review', prompt, frames);
  }

  function compareGrids(icmS: Float32Array, chipS: Float32Array, ci: number, act: string): HTMLElement {
    const make = (s: Float32Array, title: string) => {
      const g = new RangeGrid();
      g.render((r, c) => ({ bars: [{ color: act === 'Push' ? ACTION_COLORS.allin : ACTION_COLORS.call, frac: s[r * 13 + c] }, { color: ACTION_COLORS.fold, frac: 1 - s[r * 13 + c] }] }));
      g.select(Math.floor(ci / 13), ci % 13);
      return h('div', null, h('h4', null, title), h('div', { class: 'grid-wrap small' }, g.el));
    };
    return h('div', { class: 'pf-compare' }, make(icmS, `ICM ${act.toLowerCase()} range`), make(chipS, `Chip EV ${act.toLowerCase()} range`));
  }

  // ----------------------------------------------------------- postflop
  async function nextPostflop() {
    cachedCtx = null;
    hand = null;
    if (threeWay) return fullHand ? startFullHand3() : nextMultiway();
    if (!session.solved) {
      clear(stage, h('div', { class: 'empty' }, h('h3', null, 'Pick a postflop spot'),
        h('p', { class: 'muted' }, 'Drills deal you random hands from a solved spot and grade you on GTO frequency and EV loss. A random river solves in about a second.'),
        h('div', { class: 'row center' },
          h('button', { class: 'primary', onclick: () => loadSpot('river') }, 'Random river · BTN vs BB'),
          ...SPOT_PRESETS().slice(1).map((p, i) => h('button', { class: 'ghost', onclick: () => loadSpot(i + 1) }, p.name)),
          ...MULTIWAY_PRESETS().map((p, i) => h('button', { class: 'ghost', onclick: () => loadMultiway(i) }, p.name))),
        h('p', { class: 'note' }, 'Or set up any spot in the Solver tab; the trainer uses whatever is loaded there.')));
      return;
    }
    if (fullHand) return startFullHand();
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    // aim at the selector's pick: its target family first, then its street and facing / first-in class
    const pk = currentPick?.entry.kind === 'postflop' ? currentPick : null;
    const [, wantStreet, wantFacing] = pk ? pk.entry.id.split(':') : [];
    const dueFams = new Set(pk?.targetFamily ? [pk.targetFamily] : dueReviews((it) => it.kind === 'postflop').map((it) => it.familyKey));
    let fallback: Parameters<typeof presentDecision> | null = null, classMatch: Parameters<typeof presentDecision> | null = null, relaxed: Parameters<typeof presentDecision> | null = null;
    for (let tries = 0, found = 0; tries < 40; tries++) {
      const hero = Math.random() < 0.5 ? 0 : 1;
      const path: number[] = [], line: string[] = [];
      let v: NodeView | null = null;
      for (let step = 0; step < 30; step++) {
        v = await node(path);
        if (v.kind === 'action') {
          if (v.player === hero && Math.random() < 0.5) break;
          const a = weightedPick(rangeFreqs(v));
          if (a < 0) { v = null; break; }
          line.push(`${seatOf(v.player)} ${v.actions[a].label}`);
          path.push(a);
        } else if (v.kind === 'chance') {
          const c = v.cards[Math.floor(Math.random() * v.cards.length)];
          line.push(`${STREET(v.board.length + 1)} ${cardToString(c)}`);
          path.push(c);
        } else { v = null; break; }
      }
      if (!v || v.kind !== 'action' || v.player !== hero) continue;
      const hi = weightedPick(v.reach[hero]);
      if (hi < 0) continue;
      const st = streetOf(v.board)!.toLowerCase();
      const fam = familyKey('postflop', postflopFamily(st, seatOf(hero), line, v.board));
      if (mode === 'assessment' ? !isHeldOut(fam) || seenFamilies(getLearningProfile().decisions).has(fam) : isHeldOut(fam)) continue;
      // a small tree can have every reachable family on the selector's avoid list: keep one anyway
      relaxed ??= [v, path, line, hero, hi, mode === 'review'];
      if (pk && (pk.avoidKeys.includes(`${treeKey()}:${path.join('.')}:${hero}:${v.hands[hero][hi]}`) || pk.avoidFamilies.includes(fam))) continue;
      if (dueFams.has(fam)) return presentDecision(v, path, line, hero, hi, mode === 'review');
      const facingBet = v.invested[1 - hero] > v.invested[hero];
      const fits = !pk || (st === wantStreet && (wantFacing === 'facing') === facingBet && nodeHolds(pk.concept, v, hero, hi, facingBet));
      fallback ??= [v, path, line, hero, hi, mode === 'review'];
      if (fits) classMatch ??= [v, path, line, hero, hi, mode === 'review'];
      if ((classMatch && !dueFams.size) || ++found >= 12) break;
    }
    if (classMatch || fallback || relaxed) return presentDecision(...(classMatch ?? fallback ?? relaxed)!);
    if (mode === 'assessment') return assessmentSkip();
    clear(stage, h('p', { class: 'err' }, 'Could not find a decision for you in this tree. Try a tree with more betting.'));
  }

  // ------------------------------------------------------------ 3-way rivers (issue #4)
  /** The 3-way tree loaded in the solver worker by the trainer, if any. */
  let threeWay: { preset: MultiwayPreset; config: MultiwayConfig; expl: number } | null = null;
  const node3 = (path: number[]) => solverClient.request<MultiNodeView>({ type: 'node', path });

  async function loadMultiway(i: number) {
    const preset = MULTIWAY_PRESETS()[i];
    const cfg = multiwayConfig(preset);
    clear(stage, h('div', { class: 'empty' }, h('h3', null, `Solving the 3-way ${STREET3[cfg.board.length].toLowerCase()}…`), h('p', { class: 'muted solve-progress' }, 'Building tree')));
    session.set(false, null, NaN, undefined, 'trainer3');
    session.setBusy(true);
    try {
      await solverClient.request({ type: 'build3', config: cfg, maxBytes: 1e9 });
      const res = await solverClient.request<{ exploitabilityPct: number }>({ type: 'solve', maxIter: 200, targetPct: preset.target ?? 0.3 }, (pr) => {
        const el = stage.querySelector('.solve-progress');
        if (el) el.textContent = `Iteration ${pr.iteration} · worst player's exploitability ${pr.exploitabilityPct.toFixed(2)}% of pot`;
      });
      threeWay = { preset, config: cfg, expl: res.exploitabilityPct };
    } catch (e) {
      toast((e as Error).message, 'error');
      threeWay = null;
    } finally { session.setBusy(false); }
    nextPostflop();
  }

  /** Deals a decision from the 3-way tree: walk by the solver's strategies, stop at a random hero decision. */
  async function nextMultiway(): Promise<unknown> {
    const tw = threeWay!;
    const seats = tw.preset.positions;
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    for (let tries = 0; tries < 40; tries++) {
      const path: number[] = [], line: string[] = [];
      // turn trees: half the decisions come from the river
      // decisions spread evenly over the streets the tree covers
      const wantLen = tw.config.board.length + Math.floor(Math.random() * (6 - tw.config.board.length));
      let v: MultiNodeView | null = null;
      for (let step = 0; step < 20; step++) {
        v = await node3(path);
        if (v.kind === 'chance') {
          const c = v.cards[Math.floor(Math.random() * v.cards.length)];
          line.push(`${STREET3[v.board.length + 1]} ${cardToString(c)}`);
          path.push(c);
          continue;
        }
        if (v.kind !== 'action') { v = null; break; }
        if (v.board.length === wantLen && Math.random() < 0.45) break;
        const n = v.hands[v.player].length, freqs = v.actions.map((_, a) => { let t = 0; for (let h2 = 0; h2 < n; h2++) t += v!.reach[v!.player][h2] * v!.strategy![a * n + h2]; return t; });
        const a = weightedPick(freqs);
        if (a < 0) { v = null; break; }
        line.push(`${seats[v.player]} ${v.actions[a].label}`);
        path.push(a);
      }
      if (!v || v.kind !== 'action') continue;
      const hero = v.player, hi = weightedPick(v.reach[hero]);
      if (hi < 0) continue;
      return presentMultiway(v, path, line, hero, hi);
    }
    clear(stage, h('p', { class: 'err' }, 'Could not deal a 3-way decision.'));
  }

  /** Where a 3-way decision comes from: the tree loaded in the worker, or a cached snapshot (EVs included). */
  interface ThreeCtx { seats: readonly string[]; config: MultiwayConfig; expl: number; potType?: string; evs?: Float32Array[]; onDone?: (chosen: number) => void }
  const liveThreeCtx = (): ThreeCtx => ({ seats: threeWay!.preset.positions, config: threeWay!.config, expl: threeWay!.expl, potType: threeWay!.preset.potType });

  /** A due 3-way review served from the background cache (issue #50): no solve, a new board of the same texture. */
  async function serveCached3(pk: Pick): Promise<boolean> {
    if (!pk.targetFamily) return false;
    let entries: CachedDecision[] = [];
    try { entries = (await variationStore().byFamily(pk.targetFamily)).filter((e) => e.players === 3); } catch { return false; }
    const e = chooseCached(entries, new Set(pk.avoidKeys));
    if (!e) return false;
    const v = e.view as MultiNodeView, hero = v.player, hi = weightedPick(v.reach[hero]);
    if (hi < 0) return false;
    const item = getLearningProfile().schedule?.find((it) => it.familyKey === pk.targetFamily && it.concept === pk.concept);
    noteVariation(item, 'near', `cached 3-way river on ${cardsToString(e.board)}`);
    void variationStore().touch(e.key, Date.now());
    const preset = e.preset !== undefined ? MULTIWAY_PRESETS()[e.preset] : undefined;
    await presentMultiway(v, e.path, e.line, hero, hi, { seats: e.positions, config: e.config as MultiwayConfig, expl: e.exploitabilityPct, potType: preset?.potType, evs: e.evs });
    return true;
  }

  async function presentMultiway(v: MultiNodeView, path: number[], line: string[], hero: number, hi: number, ctx: ThreeCtx = liveThreeCtx()) {
    const seats = ctx.seats as Seat[], cfg = ctx.config;
    const n = v.hands[hero].length, k = v.hands[hero][hi], heroCards = comboCards(k);
    const evs = ctx.evs ?? await solverClient.request<Float32Array[]>({ type: 'actionEVs', path });
    const options: Option[] = v.actions.map((a, ai) => ({ label: a.label, kind: a.kind, color: actionColor(a.kind, ai, v.actions), freq: v.strategy![ai * n + hi], ev: evs[ai][hi] }));
    const st = STREET3[v.board.length];
    const liveInv = v.invested.filter((_, q) => v.live & (1 << q));
    // this street's bets sit in front of the players; earlier streets are in the pot
    const base = cfg.startingPot / 3, streetStart = Math.min(...liveInv), maxInv = Math.max(...liveInv);
    const facing = Math.max(0, maxInv - v.invested[hero]);
    const villains = [0, 1, 2].filter((q) => q !== hero && v.live & (1 << q));
    // table: both villains live with their bets, folded players greyed out
    const dealtAt = line.map((l) => /^(Turn|River) /.test(l)).lastIndexOf(true), thisStreet = line.slice(dealtAt + 1);
    const lastBy = (seat: string) => [...thisStreet].reverse().find((l) => l.startsWith(seat + ' '))?.slice(seat.length + 1);
    const tseats: TableState['seats'] = {};
    for (const st of SEATS) tseats[st] = { status: 'folded', stack: 100 };
    [0, 1, 2].forEach((q) => {
      const live = !!(v.live & (1 << q));
      const bet = Math.max(0, v.invested[q] - streetStart);
      tseats[seats[q]] = { status: q === hero ? 'hero' : live ? 'villain' : 'folded', stack: stacksOf(cfg)[q] - (v.invested[q] - base), bet: live ? bet || undefined : undefined, action: q === hero ? undefined : lastBy(seats[q]) };
    });
    const middle = v.pot - [0, 1, 2].reduce((t, q) => t + (v.live & (1 << q) ? Math.max(0, v.invested[q] - streetStart) : 0), 0);
    const table: TableState = { hero: seats[hero], seats: tseats, pot: middle, board: v.board, heroCards, toAct: seats[hero] };
    const [hr, hc] = classOfCombo(k);
    const heroClass = className(hr, hc);
    const answer = (i: number) => {
      const valid = options.filter((o) => Number.isFinite(o.ev));
      const maxEV = valid.length ? Math.max(...valid.map((o) => o.ev)) : NaN;
      const loss = Number.isFinite(maxEV) && Number.isFinite(options[i].ev) ? Math.max(0, maxEV - options[i].ev) : 0;
      const lossPct = (100 * loss) / v.pot;
      const fam = [...postflopFamily(st.toLowerCase(), seats[hero], line, v.board), '3way'];
      const icmText = cfg.icm ? icm3Summary(cfg) : '';
      const d = capture(() => ({
        kind: 'postflop', sessionId, mode: trainingMode(), selection: selection(), ...variationFields(), key: `3w:${cardsToString(cfg.board)}:${path.join('.')}:${hero}:${k}`, family: fam,
        actions: actionsOf(options), chosen: i, normPot: v.pot,
        spot: { format: cfg.icm ? 'tournament' : 'cash', heroPos: seats[hero], villainPos: villains.map((q) => seats[q]).join('+'), players: popcount3(v.live), effStackBb: Math.min(...stacksOf(cfg)), potBb: v.pot, board: [...v.board], line: [...line],
          facingBb: facing, heroCards, handClass: heroClass, spotGroup: '3-way' },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`postflop:${fam.join(':')}`),
        solver: { engine: 'dcfr-3way', version: '1', configHash: configHash({ board: cfg.board, pot: cfg.startingPot }), exploitabilityPct: ctx.expl },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), lossPct);
      record({ t: Date.now(), mode: 'postflop', category: `${cfg.icm ? 'ICM · ' : ''}3-way · ${st} · ${seats[hero]} · ${facing ? 'facing a bet' : 'checked to / first in'}`, grade, evLoss: lossPct, street: st, position: seats[hero], potType: ctx.potType === '3-bet pot' ? '3-bet pot' : 'Single-raised pot' }, d?.grade === 'unscorable');
      const explain = (async () => {
        const lines: string[] = [];
        try {
          const heroR = emptyRange(); heroR[k] = 1;
          const ranges = villains.map((q) => { const r = emptyRange(); v.hands[q].forEach((kk, j) => { r[kk] = v.reach[q][j]; }); return r; });
          const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, ...ranges], board: v.board, dead: [], samples: 40_000 });
          lines.push(`Your equity against ${villains.length === 2 ? 'both ranges' : 'the remaining range'}: ${pct(e.equity[0], 0)}.`);
          if (facing) lines.push(`Calling ${fmt(facing, 2)} bb into ${fmt(v.pot, 2)} bb needs ${pct(facing / (v.pot + facing), 0)} equity${villains.length === 2 ? ', and a player still behind can raise' : ''}.`);
        } catch { /* no equity line */ }
        const best = options.reduce((b, o) => (o.freq > b.freq ? o : b), options[0]);
        lines.push(`3-way: the solver plays ${best.label} ${pct(best.freq, 0)} of the time with this hand.`);
        return lines;
      })();
      if (hand) hand.decisions.push({ grade, loss });
      const done = ctx.onDone;
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, decisionId: d?.id, options, chosen: i, review: false, explain, street: st, position: seats[hero],
        note: cfg.icm ? `$EV loss: ${fmt(loss, 2)} chip-equivalents (${fmt(lossPct, 2)}% of pot) · 3-way · ${icmText}` : `EV loss: ${fmt(loss, 2)} bb (${fmt(lossPct, 2)}% of pot) · 3-way`,
        ...(cfg.icm ? { evLabel: '$EV Δ (chip-equiv.)' } : {}), next: done ? { label: 'Continue hand', run: () => done(i) } : { label: 'Next hand', run: next } });
    };
    renderQuestion(`${st} · 3-way${cfg.icm ? ` · ICM, ${icm3Summary(cfg)}` : ''} · you are ${seats[hero]} · pot ${fmt(v.pot, 2)} bb`, line.length ? line.join(' → ') : `Start of the ${st.toLowerCase()}.`, table, options, answer, false, undefined, [], null);
  }
  /** "payouts 50/30/20 · others 30 bb" for a 3-way tournament tree. */
  function icm3Summary(cfg: MultiwayConfig): string {
    const t = cfg.icm!, total = t.payouts.reduce((a, b) => a + b, 0), others = t.stacks.filter((_, i) => !t.players.includes(i));
    return `payouts ${t.payouts.map((x) => Math.round((100 * x) / total)).join('/')}${others.length ? ` · others ${others.join('/')} bb` : ''}`;
  }
  const STREET3: Record<number, 'Flop' | 'Turn' | 'River'> = { 3: 'Flop', 4: 'Turn', 5: 'River' };
  const popcount3 = (m: number) => (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1);

  /** "Payouts 40/27/19/14 · others 12/35/8 bb" for a tournament tree. */
  function icmSummary(cfg: SolverConfig): string {
    const t = cfg.icm!, total = t.payouts.reduce((a, b) => a + b, 0);
    const others = t.stacks.filter((_, i) => !t.players.includes(i));
    return `payouts ${t.payouts.map((x) => Math.round((100 * x) / total)).join('/')}${others.length ? ` · others ${others.join('/')} bb` : ''}`;
  }

  /** One graded decision. In full-hand mode `full.onDone` continues the hand with the chosen action. */
  /** Concept predicate on a solved node for the hero's hand (blockers, overcall, SPR guard …). */
  function nodeHolds(concept: string, v: NodeView, hero: number, hi: number, facing: boolean) {
    const n = v.hands[hero].length;
    const strat = v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n));
    const clsOf = v.hands[hero].map((kk) => { const [a, b] = classOfCombo(kk); return a * 13 + b; });
    const cfg = (cachedCtx?.config ?? session.config)!;
    const stack = cfg.effectiveStack - Math.max(v.invested[0], v.invested[1]) + cfg.startingPot / 2;
    return holds(concept, {
      kind: 'postflop', facing, spr: v.pot > 0 ? stack / v.pot : null,
      actions: v.actions.map((a, ai) => ({ kind: a.kind, freq: strat[ai][hi] })),
      comboVsClass: comboVsClass(strat, v.reach[hero], clsOf, hi),
    }).ok;
  }

  async function presentDecision(v: NodeView, path: number[], line: string[], hero: number, hi: number, review: boolean,
    full?: { onDone: (chosen: number) => void }) {
    const n = v.hands[hero].length, k = v.hands[hero][hi], heroCards = comboCards(k);
    const evs = cachedCtx ? cachedCtx.evs : await solverClient.request<Float32Array[]>({ type: 'actionEVs', path });
    const options: Option[] = v.actions.map((a, ai) => ({ label: a.label, kind: a.kind, color: actionColor(a.kind, ai, v.actions), freq: v.strategy![ai * n + hi], ev: evs[ai][hi] }));
    const facing = Math.max(0, v.invested[1 - hero] - v.invested[hero]);
    const street = streetOf(v.board)!;
    const cfg = (cachedCtx?.config ?? session.config)!;
    // tournament (ICM) trees grade on prize equity, reported in chip-equivalents
    const icmText = cfg.icm ? icmSummary(cfg) : '';
    const category = `${cfg.icm ? 'ICM · ' : ''}${street} · ${PLAYER(hero)} · ${facing ? 'facing a bet' : 'checked to / first in'}`;
    const spr = cfg.effectiveStack / cfg.startingPot;
    const potType = spr > 8 ? 'Single-raised pot' : spr > 2.5 ? '3-bet pot' : '4-bet+ pot';

    const answer = (i: number) => {
      const valid = options.filter((o) => Number.isFinite(o.ev));
      const maxEV = valid.length ? Math.max(...valid.map((o) => o.ev)) : NaN;
      const loss = Number.isFinite(maxEV) && Number.isFinite(options[i].ev) ? Math.max(0, maxEV - options[i].ev) : 0;
      const lossPct = (100 * loss) / v.pot;
      const posH = seatOf(hero), fam = postflopFamily(street.toLowerCase(), posH, line, v.board);
      const heroClass = (() => { const [a, b] = classOfCombo(k); return className(a, b); })();
      const clsOf = v.hands[hero].map((kk) => { const [a, b] = classOfCombo(kk); return a * 13 + b; });
      const d = capture(() => ({
        kind: 'postflop', sessionId, mode: trainingMode(), selection: selection(), ...variationFields(), key: `${cachedCtx?.key ?? treeKey()}:${path.join('.')}:${hero}:${k}`, family: fam, actions: actionsOf(options), chosen: i,
        normPot: v.pot,
        spot: { format: cfg.icm ? 'tournament' : 'cash', heroPos: posH, villainPos: seatOf(1 - hero), effStackBb: cfg.effectiveStack, potBb: v.pot, spr: spr, board: [...v.board], line: [...line],
          facingBb: facing, heroCards, handClass: heroClass, spotGroup: potType,
          comboVsClass: comboVsClass(v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n)), v.reach[hero], clsOf, hi) },
        decisionMs: decisionMs(), priorEncounters: encountersOf(`postflop:${fam.join(':')}`),
        solver: { engine: 'dcfr', version: '1', configHash: configHash(cfg), ...(Number.isFinite(cachedCtx?.expl ?? session.exploitabilityPct) ? { exploitabilityPct: cachedCtx?.expl ?? session.exploitabilityPct } : {}) },
      }));
      const grade = d?.legacyGrade ?? gradeOf(options[i].freq, Math.max(...options.map((o) => o.freq)), lossPct);
      record({ t: Date.now(), mode: 'postflop', category, grade, evLoss: lossPct, street, position: seatOf(hero), potType, review }, d?.grade === 'unscorable');
      if (hand) hand.decisions.push({ grade, loss });
      if (d) void (async () => { // range-vs-range features, filled in after the answer
        try {
          const heroRange = emptyRange(), villRange = emptyRange();
          v.hands[hero].forEach((kk, j) => { heroRange[kk] = v.reach[hero][j]; });
          v.hands[1 - hero].forEach((kk, j) => { villRange[kk] = v.reach[1 - hero][j]; });
          const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroRange, villRange], board: v.board, dead: [] });
          const nh = e.perHand ? nutShare(e.perHand[0], heroRange) : null, nv = e.perHand ? nutShare(e.perHand[1], villRange) : null;
          patchRecordedDecision(d.id, { spot: { rangeEquity: [e.equity[0], e.equity[1]], nutShare: nh !== null && nv !== null ? [nh, nv] : null } });
        } catch { /* features stay null */ }
      })();
      const freqs = rangeFreqs(v), tot = freqs.reduce((a, b) => a + b, 0);
      const explain = (async () => {
        let equity: number | null = null;
        try {
          const heroR = emptyRange(); heroR[k] = 1;
          const vill = emptyRange();
          v.hands[1 - hero].forEach((kk, j) => { vill[kk] = v.reach[1 - hero][j]; });
          const e = await equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, vill], board: v.board, dead: [] });
          equity = Number.isFinite(e.equity[0]) ? e.equity[0] : null;
          if (d && equity !== null) patchRecordedDecision(d.id, { spot: { heroEquity: equity } });
        } catch { /* no equity line */ }
        return explainPostflop({ heroCards, board: v.board, villain: seatOf(1 - hero), options, chosen: i, equity, facing, pot: v.pot,
          rangeFreqs: tot ? v.actions.map((a, ai) => ({ label: a.label, freq: freqs[ai] / tot })) : undefined });
      })();
      showResult({ grade, label: d?.grade ? GRADE_LABEL[d.grade] : undefined, decisionId: d?.id, options, chosen: i, review, explain, street, position: seatOf(hero),
        note: cfg.icm ? `$EV loss: ${fmt(loss, 2)} chip-equivalents (${fmt(lossPct, 2)}% of pot) · ${icmText}` : `EV loss: ${fmt(loss, 2)} bb (${fmt(lossPct, 2)}% of pot)`,
        ...(cfg.icm ? { evLabel: '$EV Δ (chip-equiv.)' } : {}),
        extra: rangeGrid(v, hero, k),
        next: full ? { label: 'Continue hand', run: () => full.onDone(i) } : { label: 'Next hand', run: next } });
    };
    // Actions on the current street (line and path entries line up one to one)
    let streetStart = 0;
    line.forEach((l, j) => { if (/^(Flop|Turn|River) /.test(l)) streetStart = j + 1; });
    const villSeat = seatOf(1 - hero);
    const lastVill = line.slice(streetStart).reverse().find((l) => l.startsWith(villSeat + ' '));
    const prompt = [
      ...(lastVill ? [seatTag(villSeat, 'villain'), ' ' + verb(lastVill.slice(villSeat.length + 1)) + ' ']
        : [`${street === 'Flop' ? 'Flop' : street} dealt `]),
      h('span', { class: 'arrow' }, '→'), ' your action in the ', seatTag(seatOf(hero), 'hero'),
    ];
    const frames: TableState[] = [];
    if (animateOn() && path.length > streetStart) {
      const first = await node(path.slice(0, streetStart));
      frames.push(postflopTable(first, hero, heroCards, line.slice(0, streetStart), { toAct: seatOf(first.player) }));
      for (let j = streetStart; j < path.length; j++) {
        const after = await node(path.slice(0, j + 1));
        const actor = line[j].split(' ')[0] as Seat;
        frames.push(postflopTable(after, hero, heroCards, line.slice(0, j + 1), { justActed: actor, toAct: after.kind === 'action' ? seatOf(after.player) : undefined }));
      }
    }
    // predict, then explain: about 1 in 6 adaptive / concept decisions, only when the truth is unambiguous
    let why: WhyQuestion | null = null;
    if (!full && (mode === 'adaptive' || mode === 'concept') && Math.random() < lcfg().feedback.predictExplainRate) {
      try {
        const heroR = emptyRange(); heroR[k] = 1;
        const heroRange = emptyRange(), villRange = emptyRange();
        v.hands[hero].forEach((kk, j) => { heroRange[kk] = v.reach[hero][j]; });
        v.hands[1 - hero].forEach((kk, j) => { villRange[kk] = v.reach[1 - hero][j]; });
        const [he, re] = await Promise.all([
          equityClient.request<EquityResult>({ type: 'equity', ranges: [heroR, villRange], board: v.board, dead: [] }),
          equityClient.request<EquityResult>({ type: 'equity', ranges: [heroRange, villRange], board: v.board, dead: [] }),
        ]);
        const strat = v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n));
        const clsOf = v.hands[hero].map((kk) => { const [a, b] = classOfCombo(kk); return a * 13 + b; });
        why = whyQuestion({
          spot: { facingBb: facing, potOdds: facing > 0 ? facing / (v.pot + facing) : null, heroEquity: Number.isFinite(he.equity[0]) ? he.equity[0] : null,
            rangeEquity: [re.equity[0], re.equity[1]], comboVsClass: comboVsClass(strat, v.reach[hero], clsOf, hi) },
          actions: options.map((o) => ({ label: o.label, kind: o.kind, freq: o.freq })),
        }, currentPick?.concept);
      } catch { why = null; }
    }
    {
      const strat = v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n));
      const clsOf = v.hands[hero].map((kk) => { const [a, b] = classOfCombo(kk); return a * 13 + b; });
      const [hr, hc] = classOfCombo(k);
      hintInput = { kind: 'postflop', facingBb: facing, potBb: v.pot, comboVsClass: comboVsClass(strat, v.reach[hero], clsOf, hi), handClass: className(hr, hc) };
    }
    renderQuestion(`${street} · you are ${seatOf(hero)} (${PLAYER(hero)}) · pot ${fmt(v.pot, 2)} bb${cfg.icm ? ` · ICM, ${icmText}` : ''}`,
      (line.length ? line.join(' → ') : `Start of the ${street.toLowerCase()}.`) + (icmText ? ` · ${icmText}` : ''),
      postflopTable(v, hero, heroCards, line, {}), options, answer, review, prompt, frames, why);
  }

  // ------------------------------------------------------- full hands
  async function startFullHand() {
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    const root = await node([]);
    const hero = Math.random() < 0.5 ? 0 : 1, vill = 1 - hero;
    const hi = weightedPick(root.reach[hero]);
    if (hi < 0) { clear(stage, h('p', { class: 'err' }, 'Could not deal a hand from this spot.')); return; }
    const heroCards = comboCards(root.hands[hero][hi]);
    const vw = Float32Array.from(root.reach[vill], (w, j) => (comboCards(root.hands[vill][j]).some((c) => heroCards.includes(c)) ? 0 : w));
    const vi = weightedPick(vw);
    if (vi < 0) { clear(stage, h('p', { class: 'err' }, 'Could not deal a hand from this spot.')); return; }
    hand = { path: [], hero, hi, vi, heroCards, villCards: comboCards(root.hands[vill][vi]), line: [], decisions: [], lastActor: -1,
      record: { id: newHandId(), t: Date.now(), kind: 'full', title: `Full hand · ${seatOf(hero)} vs ${seatOf(vill)} · ${cardsToString(heroCards)}`, steps: [] } };
    advance();
  }

  async function advance() {
    const st = hand!;
    for (let guard = 0; guard < 60; guard++) {
      const v = await node(st.path);
      if (v.kind === 'action' && v.player === st.hero) {
        return presentDecision(v, st.path, st.line, st.hero, st.hi, false, {
          onDone: (chosen) => { st.line.push(`${seatOf(st.hero)} ${v.actions[chosen].label}`); st.path.push(chosen); st.lastActor = st.hero; advance(); },
        });
      }
      if (v.kind === 'action') {
        const n = v.hands[v.player].length;
        const a = Math.max(0, weightedPick(v.actions.map((_, ai) => v.strategy![ai * n + st.vi])));
        st.line.push(`${seatOf(v.player)} ${v.actions[a].label}`);
        st.path.push(a); st.lastActor = v.player;
        continue;
      }
      if (v.kind === 'chance') {
        const dead = [...st.heroCards, ...st.villCards];
        const live = v.cards.filter((c) => !dead.includes(c));
        const c = live[Math.floor(Math.random() * live.length)];
        st.line.push(`${STREET(v.board.length + 1)} ${cardToString(c)}`);
        st.path.push(c);
        continue;
      }
      return finishHand(v);
    }
  }

  function finishHand(v: NodeView) {
    const st = hand!;
    const vill = 1 - st.hero;
    let banner: string, reveal = false;
    if (v.kind === 'fold') {
      banner = `${seatOf(1 - st.lastActor)} wins ${fmt(v.invested[0] + v.invested[1], 1)} bb`;
    } else {
      reveal = true;
      const hs = evaluate([...st.heroCards, ...v.board]), vs = evaluate([...st.villCards, ...v.board]);
      banner = hs === vs ? `Split pot ${fmt(v.pot, 1)} bb` : `${seatOf(hs > vs ? st.hero : vill)} wins ${fmt(v.pot, 1)} bb`;
    }
    const table = postflopTable(v, st.hero, st.heroCards, st.line, { villainCards: reveal ? st.villCards : undefined, banner, toAct: undefined });
    const tw = h('div', { class: 'table-wrap' }); tw.append(renderTable(table));
    st.record.end = { table, banner, line: st.line.join(' → ') };
    saveHand(st.record);
    const loss = st.decisions.reduce((a, d) => a + d.loss, 0);
    const count = (g: Grade) => st.decisions.filter((d) => d.grade === g).length;
    clear(stage, h('div', { class: 'q-title' }, 'Hand complete'), h('div', { class: 'q-scenario' }, st.line.join(' → ')), tw,
      h('div', { class: 'hand-summary' },
        h('div', { class: 'stat-tiles' }, tile('Decisions', String(st.decisions.length)), tile('Total EV loss', `${fmt(loss, 2)} bb`),
          tile('Good / misses', `${count('perfect') + count('good')} / ${count('inaccuracy') + count('mistake')}`)),
        h('p', { class: 'muted' }, 'The result comes from one random runout; judge your decisions by EV loss, not by who won the pot.'),
        h('button', { class: 'primary', onclick: next }, 'Next hand ⏎')));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } };
  }

  // ------------------------------------------------- 3-way full hands (issue #50)
  async function startFullHand3(): Promise<unknown> {
    clear(stage, h('p', { class: 'muted' }, 'Dealing…'));
    const tw = threeWay!, seats = tw.preset.positions;
    const root = await node3([]);
    for (let tries = 0; tries < 20; tries++) {
      const hero = Math.floor(Math.random() * 3), idx: number[] = [], cards: number[][] = [], dead: number[] = [];
      for (const q of [hero, ...[0, 1, 2].filter((x) => x !== hero)]) {
        const w = Float32Array.from(root.reach[q], (r, j) => (comboCards(root.hands[q][j]).some((c) => dead.includes(c)) ? 0 : r));
        const i = weightedPick(w);
        if (i < 0) break;
        idx[q] = i; cards[q] = comboCards(root.hands[q][i]); dead.push(...cards[q]);
      }
      if (dead.length < 6) continue;
      hand = { path: [], hero, hi: idx[hero], vi: -1, heroCards: cards[hero], villCards: [], three: { idx, cards }, line: [], decisions: [], lastActor: -1,
        record: { id: newHandId(), t: Date.now(), kind: 'full', title: `Full hand · 3-way · ${seats[hero]} · ${cardsToString(cards[hero])}`, steps: [] } };
      return advance3();
    }
    clear(stage, h('p', { class: 'err' }, 'Could not deal a 3-way hand from this spot.'));
  }

  /** Plays opponents by their solver strategy for the dealt hands until the hero acts or the hand ends. */
  async function advance3(): Promise<unknown> {
    const st = hand!, three = st.three!, seats = threeWay!.preset.positions;
    for (let guard = 0; guard < 60; guard++) {
      const v = await node3(st.path);
      if (v.kind === 'action' && v.player === st.hero) {
        return presentMultiway(v, st.path, st.line, st.hero, st.hi, { ...liveThreeCtx(), onDone: (chosen) => {
          st.line.push(`${seats[st.hero]} ${v.actions[chosen].label}`); st.path.push(chosen); st.lastActor = st.hero; void advance3();
        } });
      }
      if (v.kind === 'action') {
        const n = v.hands[v.player].length, i = three.idx[v.player];
        const a = Math.max(0, weightedPick(v.actions.map((_, ai) => v.strategy![ai * n + i])));
        st.line.push(`${seats[v.player]} ${v.actions[a].label}`);
        st.path.push(a); st.lastActor = v.player;
        continue;
      }
      if (v.kind === 'chance') {
        const dead = three.cards.flat(), live = v.cards.filter((c) => !dead.includes(c));
        if (!live.length) return startFullHand3(); // every sampled card is in someone's hand: deal again
        const c = live[Math.floor(Math.random() * live.length)];
        st.line.push(`${STREET3[v.board.length + 1]} ${cardToString(c)}`);
        st.path.push(c);
        continue;
      }
      return finishHand3(v);
    }
  }

  function finishHand3(v: MultiNodeView) {
    const st = hand!, three = st.three!, tw = threeWay!, seats = tw.preset.positions as Seat[], cfg = tw.config;
    const live = [0, 1, 2].filter((q) => v.live & (1 << q));
    // pay each pot (main and side pots when stacks differ) to the best hand among the players eligible for it
    const str = [0, 1, 2].map((q) => (live.includes(q) ? evaluate([...three.cards[q], ...v.board]) : -1));
    const won = [0, 0, 0], parts: string[] = [];
    const pots = sidePots(v.live, v.invested);
    pots.forEach((pt, k) => {
      const elig = live.filter((q) => pt.mask & (1 << q)), best = Math.max(...elig.map((q) => str[q]));
      const ws = elig.length === 1 ? elig : elig.filter((q) => str[q] === best);
      ws.forEach((q) => { won[q] += pt.amount / ws.length; });
      if (k > 0 && elig.length === 1) { parts.push(`${seats[elig[0]]} gets ${fmt(pt.amount, 1)} bb back (uncalled)`); return; }
      const name = pots.length === 1 ? '' : k === 0 ? ' the main pot' : ' the side pot';
      parts.push(`${ws.map((q) => seats[q]).join(' and ')} ${ws.length > 1 ? 'split' : 'wins'}${name} ${fmt(pt.amount, 1)} bb`);
    });
    const banner = parts.join(' · ');
    const tseats: TableState['seats'] = {};
    for (const s of SEATS) tseats[s] = { status: 'folded', stack: 100 };
    const base = cfg.startingPot / 3, stk = stacksOf(cfg);
    [0, 1, 2].forEach((q) => {
      const isLive = live.includes(q);
      tseats[seats[q]] = { status: q === st.hero ? 'hero' : isLive ? 'villain' : 'folded', stack: stk[q] - (v.invested[q] - base) + won[q],
        cards: q !== st.hero && isLive && live.length > 1 ? three.cards[q] : undefined };
    });
    const table: TableState = { hero: seats[st.hero], seats: tseats, pot: v.pot, board: v.board, heroCards: three.cards[st.hero], banner };
    const wrap = h('div', { class: 'table-wrap' }); wrap.append(renderTable(table));
    st.record.end = { table, banner, line: st.line.join(' → ') };
    saveHand(st.record);
    const loss = st.decisions.reduce((a, d) => a + d.loss, 0), count = (g: Grade) => st.decisions.filter((d) => d.grade === g).length;
    clear(stage, h('div', { class: 'q-title' }, 'Hand complete'), h('div', { class: 'q-scenario' }, st.line.join(' → ') || 'No action'), wrap,
      h('div', { class: 'hand-summary' },
        h('div', { class: 'stat-tiles' }, tile('Decisions', String(st.decisions.length)), tile('Total EV loss', `${fmt(loss, 2)} bb`),
          tile('Good / misses', `${count('perfect') + count('good')} / ${count('inaccuracy') + count('mistake')}`)),
        h('p', { class: 'muted' }, 'The result comes from one random runout; judge your decisions by EV loss, not by who won the pot.'),
        h('button', { class: 'primary', onclick: next }, 'Next hand ⏎')));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); } };
  }

  // --------------------------------------------------------- helpers
  const node = (path: number[]) => solverClient.request<NodeView>({ type: 'node', path });
  const seatOf = (p: number) => (cachedCtx?.positions ?? session.positions)[p];

  /** Reach-weighted action frequencies of the acting player's whole range. */
  function rangeFreqs(v: NodeView): number[] {
    const n = v.hands[v.player].length, reach = v.reach[v.player];
    return v.actions.map((_, a) => { let s = 0; for (let i = 0; i < n; i++) s += reach[i] * v.strategy![a * n + i]; return s; });
  }

  async function describePath(path: number[]): Promise<string[]> {
    const line: string[] = [];
    for (let i = 0; i < path.length; i++) {
      const v = await node(path.slice(0, i));
      line.push(v.kind === 'chance' ? `${STREET(v.board.length + 1)} ${cardToString(path[i])}` : `${seatOf(v.player)} ${v.actions[path[i]].label}`);
    }
    return line;
  }

  function rangeGrid(v: NodeView, hero: number, k: number): HTMLElement {
    const n = v.hands[hero].length;
    const cellOf = Int32Array.from(v.hands[hero], (kk) => { const [r, c] = classOfCombo(kk); return r * 13 + c; });
    const g = new RangeGrid();
    g.render((r, c) => {
      const cell = r * 13 + c;
      let reach = 0;
      const by = v.actions.map(() => 0);
      cellOf.forEach((x, i) => {
        if (x !== cell || v.reach[hero][i] <= 0) return;
        reach += v.reach[hero][i];
        v.actions.forEach((_, a) => { by[a] += v.reach[hero][i] * v.strategy![a * n + i]; });
      });
      if (!reach) return { fill: 0, dim: true };
      return { fill: reach / CLASS_COMBOS[cell].length, bars: v.actions.map((a, ai) => ({ color: actionColor(a.kind, ai, v.actions), frac: by[ai] / reach })) };
    });
    const [r, c] = classOfCombo(k);
    g.select(r, c);
    return h('div', null, h('h4', null, 'Your whole range here'), h('div', { class: 'grid-wrap small' }, g.el));
  }

  async function loadSpot(which: 'river' | number, riverBoard?: string) {
    // a random river: the tournament (ICM) preset when the Format filter is set to tournament
    const preset = which === 'river' ? (format === 'tournament' ? SPOT_PRESETS().find(isIcmPreset)! : SPOT_PRESETS()[0]) : SPOT_PRESETS()[which];
    let board = riverBoard ?? preset.board;
    if (which === 'river' && !riverBoard) {
      const deck = [...Array(52).keys()];
      for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
      board = cardsToString(deck.slice(0, 5));
    }
    const cfg = presetConfig(preset, board);
    clear(stage, h('div', { class: 'empty' }, h('h3', null, `Solving ${preset.name.split(' · ')[0].toLowerCase()} spot…`), h('p', { class: 'muted solve-progress' }, 'Building tree')));
    threeWay = null;
    session.set(false, null, NaN, undefined, 'trainer');
    session.setBusy(true);
    try {
      await solverClient.request({ type: 'build', config: cfg, maxBytes: 1.5e9 });
      const res = await solverClient.request({ type: 'solve', maxIter: 300, targetPct: 0.5 }, (pr) => {
        const el = stage.querySelector('.solve-progress');
        if (el) el.textContent = `Iteration ${pr.iteration} · exploitability ${pr.exploitabilityPct.toFixed(2)}% of pot`;
      });
      session.set(true, cfg, res.exploitabilityPct, preset.positions, 'trainer');
    } catch (e) {
      toast((e as Error).message, 'error');
      session.set(false, null, NaN, undefined, 'trainer');
    } finally { session.setBusy(false); }
    nextPostflop();
  }

  function postflopTable(v: NodeView, hero: number, heroCards: number[], line: string[], extra: Partial<TableState>): TableState {
    const cfg = (cachedCtx?.config ?? session.config)!, [oopSeat, ipSeat] = (cachedCtx?.positions ?? session.positions) as [Seat, Seat];
    const heroSeat = hero === 0 ? oopSeat : ipSeat, villSeat = hero === 0 ? ipSeat : oopSeat;
    const base = Math.min(v.invested[0], v.invested[1]);
    const stackOf = (p: number) => cfg.effectiveStack - (v.invested[p] - cfg.startingPot / 2);
    const lastBy = (seat: Seat) => [...line].reverse().find((l) => l.startsWith(seat + ' '))?.slice(seat.length + 1);
    const seats: TableState['seats'] = {};
    for (const s of SEATS) seats[s] = { status: 'folded', stack: 100 };
    seats[heroSeat] = { status: 'hero', stack: stackOf(hero), bet: v.invested[hero] - base || undefined };
    seats[villSeat] = { status: 'villain', stack: stackOf(1 - hero), bet: v.invested[1 - hero] - base || undefined, action: lastBy(villSeat) };
    return { hero: heroSeat, seats, pot: 2 * base, board: v.board, heroCards, toAct: heroSeat, ...extra };
  }

  // ------------------------------------------------------------- shared
  /** Stats + rating. Unscorable decisions (noisy or missing solver data) don't move the rating. */
  function record(r: DrillRecord, unscored = false) {
    if (mode === 'assessment') return; // unseen-spot answers stay out of training stats and rating
    addStat(r);
    lastDelta = unscored ? 0 : rate(r.grade).delta;
  }

  /**
   * Shows a decision. `prompt` is the highlighted "what happened, your move" line; `frames`
   * (optional) replay the action leading up to it on the table before the buttons unlock.
   */
  function renderQuestion(title: string, scenario: string, table: TableState,
    options: Option[], answer: (i: number) => void, review: boolean,
    prompt?: (string | Node)[], frames: TableState[] = [], why: WhyQuestion | null = null) {
    pendingConfidence = undefined; pendingWhy = undefined; lastWhyQ = why; clickAt = 0; hintUsed = false;
    const isAssess = mode === 'assessment';
    // worked example: show how the solver plays it first, then a one-question check (pick the solver's action)
    const concept = currentPick ? CONCEPT_BY_ID.get(currentPick.concept) : undefined;
    const best = options.reduce((b, o) => (o.freq > b.freq ? o : b), options[0]);
    const worked = !isAssess && stageNow === 'worked' && concept ? h('div', { class: 'worked-example' },
      h('b', null, `Worked example · ${concept.name}: `), concept.description,
      h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'GTO freq'), options.some((o) => Number.isFinite(o.ev)) ? h('th', null, 'EV') : null),
        ...options.map((o) => h('tr', null, h('td', null, o.label), h('td', null, pct(o.freq, 0)), Number.isFinite(o.ev) ? h('td', null, fmt(o.ev, 2)) : null))),
      h('p', null, `The solver mostly plays ${best.label} (${pct(best.freq, 0)}). Check: pick the action the solver prefers.`)) : null;
    // help stage: one solver-backed clue on request (caps the decision's quality at 3 of 5)
    const hintText = !isAssess && lcfg().feedback.hints && stageNow === 'help' && hintInput ? hintFor(hintInput) : null;
    const hintBox = h('div', { class: 'hint' });
    const hintBtn = hintText ? h('button', { class: 'ghost sm', onclick: () => { hintUsed = true; hintBtn!.remove(); clear(hintBox, h('b', null, 'Hint: '), hintText); learningLog.emit('hint.used', { concept: currentPick?.concept }); } }, 'Hint') : null;
    const metaOn = mode !== 'assessment' && mode !== 'random' && !hand; // never in assessment; off in Random and full hands
    // after the click: optional confidence rating (one key press, skippable), then grade
    const choose = (i: number) => {
      if (clickAt) return;
      clickAt = performance.now();
      if (!metaOn || !lcfg().feedback.confidencePrompt) { answer(i); return; }
      buttons.querySelectorAll('button').forEach((b, k) => { b.disabled = true; if (k === i) b.classList.add('chosen'); });
      const done = (c?: 1 | 2 | 3) => { pendingConfidence = c; answer(i); };
      const res = stage.querySelector('.q-result') as HTMLElement;
      clear(res, h('div', { class: 'confidence-prompt' }, h('span', null, 'How sure are you?'),
        ...([1, 2, 3] as const).map((c) => h('button', { class: 'ghost sm', onclick: () => done(c) }, CONFIDENCE_LABEL[c], ' ', h('kbd', null, 'QWE'[c - 1]))),
        h('button', { class: 'ghost sm', onclick: () => done() }, 'Skip ', h('kbd', null, '⏎'))));
      keyHandler = (e) => {
        const k = 'qwe'.indexOf(e.key.toLowerCase());
        if (k >= 0) done((k + 1) as 1 | 2 | 3); else if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); done(); }
      };
    };
    const buttons = h('div', { class: 'actions big' }, ...options.map((o, i) => h('button', { class: 'act', style: `--c:${o.color}`, onclick: () => choose(i) },
      h('span', null, o.label), h('kbd', null, String(i + 1)))));
    const tableWrap = h('div', { class: 'table-wrap' });
    pendingQ = { title, scenario, table };
    const token = ++questionSeq;
    readyAt = 0;
    const unlock = () => {
      buttons.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      promptEl.classList.add('live');
      readyAt = performance.now();
      keyHandler = (e) => { const i = Number(e.key) - 1; if (i >= 0 && i < options.length) choose(i); };
    };
    const ready = () => {
      if (token !== questionSeq) return;
      tableWrap.replaceChildren(renderTable(table));
      tableWrap.onclick = null;
      if (!why) { unlock(); return; }
      // predict, then explain: answer the "why" first; the action buttons unlock afterwards
      buttons.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      const res = stage.querySelector('.q-result') as HTMLElement;
      const pickWhy = (k?: number) => {
        if (k !== undefined) pendingWhy = { template: why.template, concept: why.concept, answer: k, truth: why.truth, correct: k === why.truth };
        clear(res); unlock();
      };
      clear(res, h('div', { class: 'why-question' }, h('b', null, 'First: '), why.text, ' ',
        ...why.options.map((o, k) => h('button', { class: 'ghost sm', onclick: () => pickWhy(k) }, o, ' ', h('kbd', null, 'AB'[k]))),
        h('button', { class: 'ghost sm', onclick: () => pickWhy() }, 'Skip')));
      keyHandler = (e) => { const k = 'ab'.indexOf(e.key.toLowerCase()); if (k >= 0 && k < why.options.length) pickWhy(k); else if (e.key === 'Escape') pickWhy(); };
    };
    const promptEl = h('div', { class: 'q-prompt' }, ...(prompt ?? [scenario]));
    // The review badge always takes its slot (hidden when unused) so the table never shifts.
    clear(stage, h('div', { class: 'q-head' },
      h('div', { class: 'review-badge' + (review ? '' : ' slot-hidden') }, 'Review: you missed this spot earlier'),
      h('div', { class: 'q-title' }, title)),
      promptEl, worked, tableWrap, buttons, hintBtn || hintText ? h('div', { class: 'row' }, hintBtn, hintBox) : null, h('div', { class: 'q-result' }));
    const animate = mode !== 'assessment' && animateOn() && frames.length > 0 && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!animate) { ready(); return; }
    buttons.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    keyHandler = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); skip(); } };
    tableWrap.title = 'Click to skip the animation';
    let i = 0, timer = 0;
    const skip = () => { clearTimeout(timer); ready(); };
    tableWrap.onclick = skip;
    const step = () => {
      if (token !== questionSeq) return;
      if (i >= frames.length) { ready(); return; }
      tableWrap.replaceChildren(renderTable(frames[i++]));
      timer = window.setTimeout(step, i === 1 ? 500 : 650);
    };
    step();
  }

  function showResult(a: ResultArgs) {
    if (mode === 'assessment') { assessmentNext(); return; } // feedback is deferred to the end
    const res = stage.querySelector('.q-result') as HTMLElement;
    stage.querySelectorAll<HTMLButtonElement>('.actions .act').forEach((b, i) => { b.disabled = true; if (i === a.chosen) b.classList.add('chosen'); });
    const hasEV = a.options.some((o) => Number.isFinite(o.ev));
    const why = h('ul', { class: 'explain' }, h('li', { class: 'muted' }, 'Working out why…'));
    // Save the decision for replay; single drills are one-step hands, full hands collect steps.
    const step: ReplayStep | null = pendingQ && {
      ...pendingQ, street: a.street, position: a.position, chosen: a.chosen, grade: a.grade, note: a.note, explain: [], decisionId: a.decisionId,
      options: a.options.map((o) => ({ label: o.label, color: o.color, freq: o.freq, ev: o.ev })),
    };
    const rec: HandRecord | null = !step ? null : hand ? hand.record
      : { id: newHandId(), t: Date.now(), kind: a.street === 'Preflop' ? 'preflop' : 'postflop', title: step.title, steps: [] };
    if (step && rec) { rec.steps.push(step); if (!hand) saveHand(rec); }
    const learn = h('div', { class: 'learn-feedback' });
    a.explain.then(async (lines) => {
      clear(why, ...lines.map((l) => h('li', null, l)));
      if (step && rec) { step.explain = lines; if (!hand || rec.end) saveHand(rec); }
      if (a.decisionId) await renderLearningFeedback(learn, a.decisionId, a.stackAlternatives);
    }, () => clear(why));
    clear(res,
      h('div', { class: 'verdict-row' }, h('div', { class: `verdict v-${a.grade}` }, a.label ?? GRADE_TEXT[a.grade]),
        h('span', { class: `rating-delta ${lastDelta >= 0 ? 'up' : 'down'}` }, `${lastDelta >= 0 ? '+' : ''}${lastDelta} rating`)),
      h('div', { class: 'muted' }, a.note),
      h('div', { class: 'result-grid' },
        h('div', null,
          h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'GTO freq'), hasEV ? h('th', null, a.evLabel ?? 'EV (bb)') : null),
            ...a.options.map((o, i) => h('tr', { class: i === a.chosen ? 'chosen' : '' }, h('td', null, h('i', { class: 'dot', style: `background:${o.color}` }), o.label),
              h('td', null, pct(o.freq, 0)), hasEV ? h('td', null, fmt(o.ev, 2)) : null))),
          h('h4', null, 'Why'), why, learn),
        a.extra ?? null),
      h('button', { class: 'primary', onclick: a.next.run }, `${a.next.label} ⏎`));
    keyHandler = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); a.next.run(); } };
    renderStats();
  }

  function renderStats() {
    const s = getStats();
    const ok = (g: Grade) => g === 'perfect' || g === 'good';
    const acc = (rs: DrillRecord[]) => (rs.length ? rs.filter((r) => ok(r.grade)).length / rs.length : NaN);
    const group = (key: (r: DrillRecord) => string | undefined) => {
      const m = new Map<string, DrillRecord[]>();
      for (const r of s) { const k = key(r); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
      return m;
    };
    const lossOf = (rs: DrillRecord[]) => { const l = rs.filter((r) => Number.isFinite(r.evLoss)); return l.length ? l.reduce((a, r) => a + r.evLoss, 0) / l.length : NaN; };
    const rating = getRating();
    const byStreet = group((r) => r.street), byPos = group((r) => r.position), byPot = group((r) => r.potType), byCat = group((r) => r.category);
    const leaks = [...byCat.entries()].filter(([, rs]) => rs.length >= 3).sort((a, b) => acc(a[1]) - acc(b[1])).slice(0, 6);
    const reviewDue = scheduledCount();
    const bar = (label: string, rs: DrillRecord[] | undefined) => h('div', { class: 'acc-row' }, h('span', null, label),
      h('div', { class: 'eq-bar' }, h('i', { style: `width:${rs?.length ? acc(rs) * 100 : 0}%;background:${heat(rs?.length ? acc(rs) : NaN, 1)}` })),
      h('b', null, rs?.length ? pct(acc(rs), 0) : '–'), h('span', { class: 'muted' }, rs?.length ? String(rs.length) : ''));
    clear(statsEl, h('h3', null, 'Your progress'), h('p', { class: 'note progress-note' }, progressNote()),
      h('div', { class: 'stat-tiles four' },
        tile('Rating', String(rating.value)),
        tile('Hands', String(s.length)),
        tile('Accuracy', s.length ? pct(acc(s), 0) : '–'),
        tile('Avg EV loss', Number.isFinite(lossOf(s)) ? fmt(lossOf(s), 2) + '%' : '–')),
      reviewDue ? h('p', { class: 'note' }, `${reviewDue} concept${reviewDue === 1 ? '' : 's'} on your review schedule: they come back in new hands, a few hands later at first and then days apart as you get them right.`) : null,
      unseenSection(),
      h('h4', null, 'Accuracy by street'), ...STREETS.map((st) => bar(st, byStreet.get(st))),
      h('h4', null, 'Position matrix'),
      h('div', { class: 'pos-matrix' }, ...SEATS.map((seat) => {
        const rs = byPos.get(seat);
        const a = rs?.length ? acc(rs) : NaN;
        return h('div', { class: 'pos-cell', style: `background:${heat(a, 0.55)}` }, h('b', null, seat), h('span', null, rs?.length ? pct(a, 0) : '–'), h('small', null, rs?.length ? `${rs.length} hands` : ''));
      })),
      byPot.size ? h('div', null, h('h4', null, 'By pot type'), ...[...byPot.entries()].map(([k, rs]) => bar(k, rs))) : null,
      h('h4', null, 'Leak finder'),
      leaks.length ? h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Spot'), h('th', null, 'Hands'), h('th', null, 'Accuracy'), h('th', null, 'EV loss')),
        ...leaks.map(([name, rs]) => h('tr', null, h('td', null, name), h('td', null, String(rs.length)), h('td', null, pct(acc(rs), 0)), h('td', null, Number.isFinite(lossOf(rs)) ? fmt(lossOf(rs), 2) + '%' : '–'))))
        : h('p', { class: 'muted' }, 'Play at least 3 hands in a spot to see your weakest areas.'),
      s.length ? h('button', { class: 'ghost sm', onclick: () => { clearStats(); resetRating(); clearSchedule(); renderStats(); } }, 'Reset progress') : null);
  }

  // ---------------------------------------------------- range painting / frequency estimation (issue #27)
  /** The question for a range drill: per-hand strategy, reach and the actions asked about. */
  async function rangeDrillSpec(entry: CatalogEntry) {
    if (entry.id.endsWith(':tree')) {
      const v = await node([]);
      if (v.kind !== 'action' || !v.strategy) return null;
      const n = v.hands[v.player].length;
      const strategy = v.actions.map((_, ai) => v.strategy!.subarray(ai * n, (ai + 1) * n));
      const pick = v.actions.map((a, ai) => (a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin' ? ai : -1)).filter((x) => x >= 0);
      if (!pick.length) return null;
      const board = v.board, hands = v.hands[v.player];
      const groupOf = (j: number) => {
        const cat = categoryOf(evaluate([COMBO_C1[hands[j]], COMBO_C2[hands[j]], ...board]));
        return ['High card'].includes(cat) ? 'Air / draws' : cat === 'Pair' ? 'One pair' : 'Two pair or better';
      };
      const who = seatOf(v.player), st = streetOf(board)!;
      return { strategy, reach: v.reach[v.player], hands, pick, groupOf, family: `tree:${treeKey()}`, key: `tree:${treeKey()}:${entry.kind}`,
        heroPos: who, street: st.toLowerCase() as Street, board,
        paint: `Paint the hands ${who} bets on this ${st.toLowerCase()}`, ask: `How often does ${who} bet the whole range on this ${st.toLowerCase()}?` };
    }
    const spot = getCharts().find((s) => `${entry.kind === 'range' ? 'range' : 'freq'}:${s.id}` === entry.id);
    if (!spot) return null;
    const res = resolveSpot(spot);
    const strategy = [...res.actions, res.fold];
    const rfi = !spot.villain;
    const threebetOnly = !rfi && Math.random() < 0.35;
    const pick = rfi ? [0] : threebetOnly ? [0] : spot.actions.map((_, i) => i);
    const verb = rfi ? 'opens' : threebetOnly ? '3-bets' : 'continues (3-bets or calls)';
    const groupOf = (j: number) => { const [r, c] = classOfCombo(j); return r === c ? 'Pairs' : r < c ? 'Suited' : 'Offsuit'; };
    const vs = spot.villain ? ` vs a ${spot.villain} open` : '';
    return { strategy, reach: new Float32Array(NUM_COMBOS).fill(1), hands: undefined, pick, groupOf, family: `${spot.id}:${pick.join('')}`, key: `${spot.id}:${pick.join('')}:${entry.kind}`,
      heroPos: spot.hero, street: 'preflop' as Street, board: [] as number[],
      paint: `Paint the hands the ${spot.hero} ${verb}${vs}`, ask: `How often does the ${spot.hero} ${verb.replace(' (3-bets or calls)', '')}${vs}?` };
  }

  const boardChips = (board: number[]) => (board.length ? h('div', { class: 'q-board' }, ...board.map((c) => cardChip(c))) : null);

  async function nextRangeDrill(entry: CatalogEntry): Promise<unknown> {
    hand = null;
    const spec = await rangeDrillSpec(entry);
    if (!spec) return nextSelected();
    const token = ++questionSeq;
    readyAt = performance.now();
    const res = h('div', { class: 'q-result' });
    const finish = (grade: Grade6, extra: { truth: number; estimate?: number }, body: (Node | null)[]) => {
      if (token !== questionSeq) return;
      const d = capture(() => ({
        kind: entry.kind, sessionId, mode: trainingMode(), selection: selection(), key: spec.key, family: [spec.family],
        spot: { heroPos: spec.heroPos, heroCards: [], handClass: '', street: spec.street, board: spec.board },
        actions: [], chosen: -1, grade, concepts: entry.concepts.map((id, k) => ({ id, weight: 0.3, evidence: `${entry.kind === 'range' ? 'range painting' : 'frequency estimate'}: truth ${pct(extra.truth, 0)}`, primary: k === 0 })),
        decisionMs: decisionMs(), priorEncounters: encountersOf(familyKey(entry.kind, [spec.family])), solver: { engine: spec.board.length ? 'dcfr' : 'chart', version: '1', configHash: configHash(spec.family) },
      }));
      record({ t: Date.now(), mode: spec.board.length ? 'postflop' : 'preflop', category: entry.label, grade: toLegacy(grade), evLoss: NaN, street: (spec.street[0].toUpperCase() + spec.street.slice(1)) as DrillRecord['street'], position: spec.heroPos });
      clear(res, h('div', { class: 'verdict-row' }, h('div', { class: `verdict v-${toLegacy(grade)}` }, GRADE_LABEL[grade]),
        h('span', { class: `rating-delta ${lastDelta >= 0 ? 'up' : 'down'}` }, `${lastDelta >= 0 ? '+' : ''}${lastDelta} rating`)), ...body,
        h('button', { class: 'primary', onclick: () => next() }, 'Next ⏎'));
      keyHandler = (e) => { if (e.key === 'Enter') { e.preventDefault(); next(); } };
      void d;
      renderStats();
    };
    if (entry.kind === 'frequency') {
      const truth = frequencyTruth(spec.strategy, spec.reach, spec.pick);
      const out = h('b', null, '50%');
      const slider = h('input', { type: 'range', min: '0', max: '100', value: '50', 'aria-label': 'Your estimate (%)', oninput: () => { out.textContent = `${slider.value}%`; },
        onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); if (!slider.disabled) submit(); else next(); } } }) as HTMLInputElement;
      const submit = () => {
        const est = Number(slider.value) / 100, g = gradeFrequency(est, truth);
        slider.disabled = true; submitBtn.disabled = true;
        const groups = groupBreakdown(spec.strategy, spec.reach, spec.pick, spec.groupOf);
        finish(g.grade, { truth, estimate: est }, [
          h('p', null, `Solver: ${pct(truth, 0)}. You said ${pct(est, 0)} (${g.errorPts.toFixed(0)} points off).`),
          h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Hands'), h('th', null, 'Share of range'), h('th', null, 'Frequency')),
            ...groups.map((x) => h('tr', null, h('td', null, x.group), h('td', null, pct(x.share, 0)), h('td', null, pct(x.freq, 0))))),
        ]);
      };
      const submitBtn = h('button', { class: 'primary', onclick: submit }, 'Submit ⏎');
      clear(stage, h('div', { class: 'q-head' }, h('div', { class: 'review-badge slot-hidden' }, ''), h('div', { class: 'q-title' }, entry.label)),
        h('div', { class: 'q-prompt live' }, spec.ask, boardChips(spec.board)), h('div', { class: 'freq-drill row' }, slider, out, submitBtn), res);
      keyHandler = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { slider.value = String(Number(slider.value) + (e.key === 'ArrowLeft' ? -5 : 5)); out.textContent = `${slider.value}%`; }
      };
      return;
    }
    // range painting: click/drag (touch works too) or arrow keys + Space; Enter submits
    const painted = new Uint8Array(169);
    let paintValue = 1, cursor = 0;
    const grid = new RangeGrid({ onPaint: (r, c, first) => { const i = r * 13 + c; if (first) paintValue = painted[i] ? 0 : 1; painted[i] = paintValue; draw(); } });
    const draw = () => grid.render((r, c) => ({ bars: painted[r * 13 + c] ? [{ color: ACTION_COLORS.raise, frac: 1 }] : [] }));
    draw();
    const submit = () => {
      const truth = classTruth(spec.strategy, spec.reach, spec.pick, spec.hands);
      const sc = scorePaint(painted, truth);
      submitBtn.disabled = true;
      const view = new RangeGrid();
      const COLORS: Record<string, string> = { correct: 'rgba(48,164,108,.55)', include: 'rgba(255,197,61,.6)', exclude: 'rgba(229,72,77,.6)', mixed: 'rgba(255,255,255,.18)', none: '' };
      view.render((r, c) => ({ bg: COLORS[sc.diff[r * 13 + c]], bars: Number.isFinite(truth[r * 13 + c]) ? [{ color: 'rgba(255,255,255,.35)', frac: truth[r * 13 + c] }] : [] }));
      finish(sc.grade, { truth: frequencyTruth(spec.strategy, spec.reach, spec.pick) }, [
        h('p', null, `Overlap ${pct(sc.score, 0)} · ${sc.extra} combos included that should be out · ${sc.missing} combos missing.`),
        h('div', { class: 'legend' }, h('span', { style: 'color:#30a46c' }, '■ correct'), h('span', { style: 'color:#ffc53d' }, '■ should include'), h('span', { style: 'color:#e5484d' }, '■ should exclude'), h('span', null, '■ mixed (either is fine)')),
        h('div', { class: 'grid-wrap small' }, view.el),
        sc.worst.length ? h('p', { class: 'muted' }, `Biggest misses: ${sc.worst.map((w) => `${className(Math.floor(w.cls / 13), w.cls % 13)} (${w.kind === 'include' ? 'should include' : 'should exclude'})`).join(', ')}`) : null,
      ]);
    };
    const submitBtn = h('button', { class: 'primary', onclick: submit }, 'Submit ⏎');
    clear(stage, h('div', { class: 'q-head' }, h('div', { class: 'review-badge slot-hidden' }, ''), h('div', { class: 'q-title' }, entry.label)),
      h('div', { class: 'q-prompt live' }, spec.paint, boardChips(spec.board)),
      h('div', { class: 'grid-wrap paint-drill' }, grid.el),
      h('div', { class: 'row' }, h('button', { class: 'ghost sm', onclick: () => { painted.fill(0); draw(); } }, 'Clear'), submitBtn,
        h('span', { class: 'muted' }, 'Drag to paint · arrows + Space with the keyboard')), res);
    grid.select(0, 0);
    keyHandler = (e) => {
      const moves: Record<string, number> = { ArrowUp: -13, ArrowDown: 13, ArrowLeft: -1, ArrowRight: 1 };
      if (e.key in moves) { e.preventDefault(); cursor = Math.min(168, Math.max(0, cursor + moves[e.key])); grid.select(Math.floor(cursor / 13), cursor % 13); }
      else if (e.key === ' ') { e.preventDefault(); painted[cursor] = painted[cursor] ? 0 : 1; draw(); }
      else if (e.key === 'Enter') { e.preventDefault(); submit(); }
    };
  }

  /** Data-backed feedback (concept evidence, what would change it) and at most one recurring pattern. */
  async function renderLearningFeedback(el: HTMLElement, id: string, stackAlts?: Promise<StackFlipInput[]>) {
    const prof = getLearningProfile();
    const d = prof.decisions.find((x) => x.id === id);
    if (!d || !d.grade || d.grade === 'unscorable') return;
    const fb = buildFeedback(d, { stackAlternatives: stackAlts ? await stackAlts.catch(() => []) : [] });
    const level: DetailLevel = lcfg().feedback.detail;
    const parts: Node[] = [];
    if (level !== 'short' || fb.why.length) parts.push(h('h4', null, 'Concepts'), h('ul', { class: 'explain' }, ...(level === 'short' ? fb.why.slice(0, 1) : fb.why).map((l) => h('li', null, l))));
    if (level !== 'short' && fb.flips.length) parts.push(h('h4', null, 'What would change it'), h('ul', { class: 'explain' }, ...fb.flips.map((l) => h('li', null, l))));
    if (level === 'full') parts.push(h('p', { class: 'muted' }, fb.mix));
    if (d.why && lastWhyQ && lastWhyQ.template === d.why.template) {
      const note = whyNote(lastWhyQ, d.why.correct, d.grade === 'optimal' || d.grade === 'acceptable');
      parts.unshift(h('p', { class: d.why.correct ? 'why-ok' : 'warn' }, `Why: ${d.why.correct ? 'right' : 'not quite'}: ${lastWhyQ.explain}`), ...(note ? [h('p', { class: 'muted' }, note)] : []));
    }
    // recurring patterns: after the answer only, at most once per 20 decisions per pattern
    const settings = prof.settings as { patternsShown?: Record<string, number> };
    const count = prof.decisions.filter((x) => x.source === 'training').length;
    const pat = nextPattern(detectPatterns(prof.decisions), d, settings.patternsShown ?? {}, count);
    if (pat) {
      settings.patternsShown = { ...settings.patternsShown, [pat.id]: count };
      learningLog.emit('pattern.shown', { id: pat.id, kind: pat.kind });
      const hasItem = prof.schedule?.some((it) => it.familyKey === pat.familyKey);
      parts.push(h('div', { class: 'pattern' }, h('b', null, 'Pattern: '), pat.message, ' ',
        h('button', { class: 'ghost sm', onclick: () => { if (hasItem) mode = 'review'; else { mode = 'concept'; focus = pat.concept; } savePrefs(); renderMode(); next(); } }, 'Practise this')));
    }
    clear(el, ...parts);
  }

  /** Training vs unseen-spot performance, and the assessment offer. */
  function unseenSection() {
    const all = getLearningProfile().decisions;
    const tvu = trainingVsUnseen(all);
    const due = assessmentDue(all, Date.now());
    const pc = (x: number) => (Number.isFinite(x) ? `${Math.round(x * 100)}%` : '–');
    return h('div', { class: 'unseen' },
      h('h4', null, 'Unseen spots'),
      h('div', { class: 'acc-row' }, h('span', null, 'Training'), h('b', null, pc(tvu.training.quality)), h('span', { class: 'muted' }, String(tvu.training.n))),
      h('div', { class: 'acc-row' }, h('span', null, 'Unseen'), h('b', null, pc(tvu.unseen.quality)), h('span', { class: 'muted' }, String(tvu.unseen.n))),
      tvu.warning ? h('p', { class: 'warn' }, 'Big gap between trained and unseen spots: likely memorising answers.') : null,
      due.due && mode !== 'assessment' ? h('p', { class: 'note' }, `${due.reason}. `,
        h('button', { class: 'ghost sm', onclick: () => { mode = 'assessment'; renderMode(); next(); } }, 'Take assessment (30 hands)')) : null);
  }

  document.addEventListener('keydown', (e) => {
    if (!stage.isConnected || stage.closest('.view')?.classList.contains('hidden')) return;
    if ((e.target as HTMLElement).matches('input,textarea,select')) return;
    keyHandler?.(e);
  });
  session.listeners.add(() => {
    if (session.source !== 'trainer' && session.source !== 'trainer3') threeWay = null; // the solver worker now holds another tree
    if (drill === 'postflop' && mode !== 'history' && session.source !== 'trainer') next();
  });

  onProgressChange(() => renderStats());
  renderMode(); next(); renderStats();
  startBackgroundSolver();
  return h('section', { class: 'view trainer' },
    h('div', { class: 'panel' }, h('div', { class: 'row wrap' }, modeSeg, h('span', { class: 'spacer' }), animToggle),
      h('div', { class: 'row wrap filters' }, drillSel, formatSel, conceptSel, settingsBtn, spotFilter, pfPresetSel, newSpotBtn, fullToggle), stage),
    statsEl);
}

function seatTag(seat: string, kind: 'hero' | 'villain') { return h('span', { class: `seat-tag ${kind}` }, seat); }

/** "Bet 4.13" -> "bets 4.13" for the prompt line. */
function verb(label: string): string {
  const [w, ...rest] = label.split(' ');
  const amt = rest.join(' ');
  switch (w) {
    case 'Check': return 'checks';
    case 'Call': return 'calls';
    case 'Fold': return 'folds';
    case 'Bet': return `bets ${amt}`;
    case 'Raise': return `raises to ${amt}`;
    case 'All-in': return `goes all-in for ${amt}`;
    default: return label.toLowerCase();
  }
}

function tile(label: string, value: string) { return h('div', { class: 'tile' }, h('span', null, label), h('b', null, value)); }
