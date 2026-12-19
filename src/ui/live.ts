// Live advisor panel (research study, consenting private club only): manual hand entry beside the
// ClubGG window, solver advice on the hero's turn, opponent tracking and the research log.
import InlineWorker from '../advisor/worker?worker&inline';
import FileWorker from '../advisor/worker?worker';
import type { AdviseReply, AdviseRequest } from '../advisor/worker';
import type { Advice } from '../advisor/preflop';
import { HandFlow, nextButton, type Setup } from '../advisor/handflow';
import { ConsentRegistry, ResearchLog, type ConsentRecord, type DecisionLog, type HandLog } from '../advisor/research';
import { positions, totalPot } from '../advisor/state';
import { emptyStats, estimate, updateStats, type PlayerStats, type StatKey } from '../advisor/tracker';
import { cardsToString, parseCards } from '../engine/cards';
import { evaluate } from '../engine/evaluator';
import { cardChip, clear, fmt, h, pct, toast } from './dom';

const AdvisorWorker = import.meta.env.MODE === 'offline' ? InlineWorker : FileWorker;
const KEY = 'opengecko.live.v1';

interface Saved {
  setup: Setup & { button: number };
  consent: ConsentRecord[];
  stats: [string, PlayerStats][];
  salt: string;
  decisions: DecisionLog[];
  hands: HandLog[];
  handNo: number;
}

const freshSetup = (): Saved['setup'] => ({
  seats: Array.from({ length: 6 }, (_, i) => ({ seat: i + 1, name: i === 0 ? 'Me' : `Player ${i + 1}`, stack: 1500 })),
  hero: 1, sb: 10, bb: 20, ante: 0, payouts: [50, 30, 20], button: 6,
});
function load(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    if (s?.setup) return s;
  } catch { /* fresh */ }
  const salt = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  return { setup: freshSetup(), consent: [], stats: [], salt, decisions: [], hands: [], handNo: 0 };
}

export function liveView(): HTMLElement {
  const saved = load();
  const consent = new ConsentRegistry(saved.consent);
  const stats = new Map<string, PlayerStats>(saved.stats);
  const log = new ResearchLog(saved.salt);
  log.decisions = saved.decisions; log.hands = saved.hands;
  const save = () => {
    saved.consent = consent.list(); saved.stats = [...stats]; saved.decisions = log.decisions; saved.hands = log.hands;
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch { toast('Could not save (storage full?)', 'error'); }
  };

  let hand: HandFlow | null = null, lastResult: HTMLElement | null = null;
  let advice: Advice | null = null, adviceFor = '', adviceMs = 0, solving = false;
  let worker: Worker | null = null, reqId = 0;
  const askAdvice = () => {
    if (!hand || hand.toAct !== saved.setup.hero || hand.heroCards.length !== 2) return;
    const key = `${hand.handId}:${hand.actions.length}:${hand.board.length}`;
    if (adviceFor === key) return;
    adviceFor = key; advice = null; solving = true;
    worker ??= new AdvisorWorker();
    const id = ++reqId;
    worker.onmessage = (e: MessageEvent<AdviseReply>) => {
      if (e.data.id !== reqId) return;
      solving = false; adviceMs = e.data.ms;
      advice = e.data.advice ?? { source: 'none', actions: [], best: '', notes: [`Advisor error: ${e.data.error}`], exploit: [] };
      if (hand) log.logAdvice(hand.state(), advice);
      save();
      render();
    };
    const tracked: [string, PlayerStats][] = [...stats].filter(([n]) => consent.has(n));
    worker.postMessage({ id, state: hand.state(), stats: tracked } satisfies AdviseRequest);
  };

  // ------------------------------------------------------------------ setup
  const setupBox = h('details', { class: 'panel live-setup', open: saved.handNo === 0 });
  function renderSetup() {
    const s = saved.setup;
    const count = h('select', { onchange: () => {
      const n = Number(count.value);
      s.seats = Array.from({ length: n }, (_, i) => s.seats[i] ?? { seat: i + 1, name: `Player ${i + 1}`, stack: s.seats[0]?.stack ?? 1500 });
      if (s.hero > n) s.hero = 1; if (s.button > n) s.button = n;
      save(); renderSetup();
    } }, ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => h('option', { value: String(n), selected: n === s.seats.length }, `${n} seats`))) as HTMLSelectElement;
    const num = (v: number, on: (x: number) => void, label: string) => h('input', { type: 'number', min: 0, step: 'any', value: v, 'aria-label': label, class: 'num', onchange: (e: Event) => { on(Number((e.target as HTMLInputElement).value)); save(); } });
    const rows = s.seats.map((seat) => h('tr', null,
      h('td', null, String(seat.seat)),
      h('td', null, h('input', { type: 'text', value: seat.name, 'aria-label': `Seat ${seat.seat} name`, onchange: (e: Event) => { seat.name = (e.target as HTMLInputElement).value.trim() || `Player ${seat.seat}`; save(); renderSetup(); } })),
      h('td', null, num(seat.stack, (x) => { seat.stack = x; }, `Seat ${seat.seat} stack`)),
      h('td', null, h('input', { type: 'radio', name: 'live-hero', checked: s.hero === seat.seat, 'aria-label': `Seat ${seat.seat} is me`, onchange: () => { s.hero = seat.seat; save(); } })),
      h('td', null, h('input', { type: 'radio', name: 'live-btn', checked: s.button === seat.seat, 'aria-label': `Seat ${seat.seat} has the button`, onchange: () => { s.button = seat.seat; save(); } })),
      h('td', null, seat.seat === s.hero ? h('span', { class: 'muted' }, 'you') : h('input', { type: 'checkbox', checked: consent.has(seat.name), 'aria-label': `${seat.name} consented`,
        onchange: (e: Event) => { consent.set(seat.name, (e.target as HTMLInputElement).checked); save(); renderPlayers(); } }))));
    clear(setupBox, h('summary', null, 'Table setup (chips)'),
      h('div', { class: 'row wrap' }, count, h('label', null, 'SB ', num(s.sb, (x) => { s.sb = x; }, 'Small blind')), h('label', null, 'BB ', num(s.bb, (x) => { s.bb = x; }, 'Big blind')),
        h('label', null, 'Ante ', num(s.ante, (x) => { s.ante = x; }, 'Ante')),
        h('label', null, 'Payouts ', h('input', { type: 'text', class: 'size-in', value: s.payouts.join(','), 'aria-label': 'Payouts', onchange: (e: Event) => {
          const p = (e.target as HTMLInputElement).value.split(/[\s,/]+/).map(Number).filter((x) => x > 0);
          if (p.length) { s.payouts = p; save(); } else toast('Payouts must be positive numbers', 'error');
        } }))),
      h('table', { class: 'live-seats' }, h('tr', null, ...['Seat', 'Name (as on ClubGG)', 'Stack', 'Me', 'Button', 'Consented'].map((x) => h('th', null, x))), ...rows),
      h('p', { class: 'note' }, 'Only players marked as consented are tracked. Exports use pseudonyms, never these names.'));
  }

  // ------------------------------------------------------------------ hand
  const handBox = h('div', { class: 'panel live-hand' });
  const startHand = () => {
    const s = saved.setup;
    if (saved.handNo > 0) s.button = nextButton(s.button, s.seats.filter((x) => x.stack > 0).map((x) => x.seat));
    try {
      hand = new HandFlow(s, s.button, `${saved.salt.slice(0, 4)}-${++saved.handNo}`);
    } catch (e) { toast((e as Error).message, 'error'); return; }
    advice = null; adviceFor = ''; lastResult = null;
    save();
    setupBox.open = false;
    render();
  };

  const cardsInput = (label: string, n: number, current: number[], used: number[], onSet: (c: number[]) => void) => {
    const inp = h('input', { type: 'text', class: 'cards-in', placeholder: n === 2 ? 'e.g. AsKd' : n === 3 ? 'e.g. Ks9d5c' : 'one card, e.g. 3h', value: current.length ? cardsToString(current) : '', 'aria-label': label }) as HTMLInputElement;
    const go = () => {
      try {
        const c = parseCards(inp.value);
        if (c.length !== n) throw new Error(`Enter ${n} card${n > 1 ? 's' : ''}`);
        if (c.some((x) => used.includes(x)) || new Set(c).size !== c.length) throw new Error('A card is already in use');
        onSet(c);
      } catch (e) { toast((e as Error).message, 'error'); }
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    return h('div', { class: 'row' }, h('label', null, label + ' ', inp), h('button', { class: 'ghost', onclick: go }, 'Set'));
  };

  function actionBar(): HTMLElement {
    const hd = hand!, seat = hd.get(hd.toAct!), L = hd.legal(), bb = saved.setup.bb;
    const isHero = seat.seat === saved.setup.hero, pot = hd.pot + hd.seats.reduce((a, s) => a + s.bet, 0);
    const act = (kind: Parameters<HandFlow['act']>[0], to = 0) => {
      const label = kind === 'fold' ? 'Fold' : kind === 'check' ? 'Check' : kind === 'call' ? (L.canCheck ? 'Check' : 'Call') : kind === 'allin' ? 'All-in' : `Raise to ${fmt(to / bb, 1)} bb`;
      try { hd.act(kind, to); } catch (e) { toast((e as Error).message, 'error'); return; }
      if (isHero) log.logTaken(hd.handId, label);
      save();
      if (hd.over && hd.inHand.length === 1) settle(); else render();
    };
    const sizes = hd.street === 'preflop'
      ? (hd.maxBet <= bb ? [2, 2.5, 3].map((m) => ({ label: `${m}x`, to: m * bb })) : [2.5, 3].map((m) => ({ label: `${m}x`, to: m * hd.maxBet })))
      : (hd.maxBet === 0 ? [0.33, 0.5, 0.75, 1].map((f) => ({ label: f === 1 ? 'Pot' : `${Math.round(f * 100)}%`, to: Math.round(f * pot) })) : [2.5, 3].map((m) => ({ label: `${m}x`, to: m * hd.maxBet })));
    const custom = h('input', { type: 'number', min: 0, step: 'any', class: 'num', placeholder: 'to (bb)', 'aria-label': 'Raise to (bb)' }) as HTMLInputElement;
    const canRaise = L.maxTo > hd.maxBet;
    return h('div', { class: `live-act${isHero ? ' hero' : ''}` },
      h('div', { class: 'to-act' }, `${seat.name}${isHero ? ' (you)' : ''} to act`, L.toCall > 0 ? ` · to call ${fmt(L.toCall / bb, 1)} bb` : ''),
      h('div', { class: 'row wrap' },
        h('button', { onclick: () => act('fold') }, 'Fold'),
        h('button', { onclick: () => act('call') }, L.canCheck ? 'Check' : `Call ${fmt(L.toCall / bb, 1)}`),
        ...(canRaise ? sizes.filter((x) => x.to > hd.maxBet && x.to < L.maxTo).map((x) => h('button', { class: 'ghost', title: `to ${fmt(x.to / bb, 2)} bb`, onclick: () => act('raise', x.to) }, x.label)) : []),
        ...(canRaise ? [custom, h('button', { class: 'ghost', onclick: () => { const v = Number(custom.value); if (v > 0) act('raise', v * bb); } }, hd.maxBet ? 'Raise' : 'Bet'),
          h('button', { class: 'ghost', onclick: () => act('allin') }, `All-in ${fmt(L.maxTo / bb, 1)}`)] : [])));
  }

  function adviceBox(): HTMLElement | null {
    if (!hand || hand.toAct !== saved.setup.hero) return null;
    if (hand.heroCards.length !== 2) return h('div', { class: 'live-advice muted' }, 'Enter your cards to get advice.');
    if (solving || !advice) return h('div', { class: 'live-advice muted' }, 'Solving…');
    const a = advice;
    if (!a.actions.length) return h('div', { class: 'live-advice' }, h('div', { class: 'muted' }, 'No advice'), ...a.notes.map((n) => h('p', { class: 'note' }, n)));
    const maxF = Math.max(...a.actions.map((x) => x.freq));
    return h('div', { class: 'live-advice' },
      h('div', { class: 'best' }, a.best),
      h('table', { class: 'combo-table' }, h('tr', null, h('th', null, 'Action'), h('th', null, 'Freq'), h('th', null, a.unit ? `EV (${a.unit})` : 'EV')),
        ...a.actions.map((x) => h('tr', { class: x.freq === maxF ? 'top' : '' }, h('td', null, x.label), h('td', null, pct(x.freq, 0)), h('td', null, x.ev === undefined ? '' : fmt(x.ev, 2))))),
      ...(a.exploit.length ? [h('div', { class: 'exploit' }, h('strong', null, 'Tracking used: '), a.exploit.join('; '))] : []),
      ...a.notes.map((n) => h('p', { class: 'note' }, n)),
      h('p', { class: 'note' }, `${a.source} · ${fmt(adviceMs / 1000, 1)} s`));
  }

  function showdownBox(): HTMLElement {
    const hd = hand!, live = hd.inHand, bb = saved.setup.bb;
    const shown = new Map<number, number[]>(), ranks = new Map<number, HTMLInputElement>();
    if (hd.heroCards.length === 2) shown.set(saved.setup.hero, hd.heroCards);
    const rows = live.map((s) => {
      const r = h('input', { type: 'number', min: 1, step: 1, class: 'num', value: 1, 'aria-label': `${s.name} rank` }) as HTMLInputElement;
      ranks.set(s.seat, r);
      const cards = s.seat === saved.setup.hero ? h('span', null, cardsToString(hd.heroCards)) : h('input', { type: 'text', class: 'cards-in', placeholder: 'shown cards', 'aria-label': `${s.name} shown cards`,
        onchange: (e: Event) => { try { const c = parseCards((e.target as HTMLInputElement).value); if (c.length === 2) { shown.set(s.seat, c); autoRank(); } } catch { /* ignore */ } } });
      return h('tr', null, h('td', null, s.name), h('td', null, cards), h('td', null, r));
    });
    function autoRank() {
      if (hd.board.length !== 5 || live.some((s) => !shown.has(s.seat))) return;
      const str = live.map((s) => ({ s, v: evaluate([...shown.get(s.seat)!, ...hd.board]) })).sort((a, b) => b.v - a.v);
      let rank = 0, prev = Infinity;
      str.forEach((x, i) => { if (x.v !== prev) rank = i + 1; prev = x.v; ranks.get(x.s.seat)!.value = String(rank); });
    }
    autoRank();
    return h('div', { class: 'live-showdown' }, h('div', { class: 'to-act' }, `Showdown · pot ${fmt(totalPot(hd.state()), 1)} bb`),
      h('table', { class: 'live-seats' }, h('tr', null, h('th', null, 'Player'), h('th', null, 'Cards'), h('th', null, 'Rank (1 = best)')), ...rows),
      h('button', { class: 'primary', onclick: () => settle((seat) => -Number(ranks.get(seat)!.value || 99), shown) }, 'Pay the pot'),
      h('p', { class: 'note' }, `Ranks decide main and side pots; equal ranks split. ${fmt(bb, 0)} chips = 1 bb.`));
  }

  function settle(rank?: (seat: number) => number, shown?: Map<number, number[]>) {
    const hd = hand!;
    const r = hd.settle(rank);
    const final = hd.state();
    for (const s of final.seats) if (shown?.has(s.seat)) s.cards = shown.get(s.seat);
    updateStats(stats, final, (n) => consent.has(n));
    const net = (r.net.get(saved.setup.hero) ?? 0) / saved.setup.bb;
    log.logHand({ t: new Date().toISOString(), handId: hd.handId, heroNet: Math.round(net * 100) / 100, showdown: !!shown, players: hd.seats.length });
    for (const seat of saved.setup.seats) if (r.stacks.has(seat.seat)) seat.stack = Math.round(r.stacks.get(seat.seat)! * 100) / 100;
    save();
    const winners = [...r.net].filter(([, v]) => v > 0).map(([s]) => hd.get(s).name);
    lastResult = h('div', { class: 'live-done' }, h('div', { class: 'to-act' }, `Hand over · ${winners.join(' and ') || 'no winner'} ${winners.length > 1 ? 'split' : 'wins'} · you ${net >= 0 ? '+' : ''}${fmt(net, 1)} bb`),
      h('button', { class: 'primary', onclick: startHand }, 'Next hand ⏎'));
    hand = null; // stacks are in the setup now; the next hand starts from them
    renderPlayers();
    render();
  }

  function render() {
    if (!hand) {
      clear(handBox, lastResult ?? h('div', { class: 'row' }, h('button', { class: 'primary', onclick: startHand }, saved.handNo ? 'Next hand' : 'Start first hand'),
        h('span', { class: 'muted' }, `Button: seat ${saved.setup.button}`)));
      return;
    }
    lastResult = null;
    askAdvice(); // before drawing, so a new decision never shows the previous one's advice
    const hd = hand, st = hd.state(), pos = positions(st), bb = saved.setup.bb;
    const used = [...hd.heroCards, ...hd.board];
    const seatsTable = h('table', { class: 'live-seats' }, h('tr', null, ...['Seat', 'Pos', 'Player', 'Stack', 'Bet', ''].map((x) => h('th', null, x))),
      ...hd.seats.map((s) => h('tr', { class: [s.seat === hd.toAct ? 'acting' : '', s.folded ? 'folded' : '', s.seat === saved.setup.hero ? 'me' : ''].join(' ') },
        h('td', null, String(s.seat)), h('td', null, pos.get(s.seat) ?? ''), h('td', null, s.name), h('td', null, fmt(s.stack / bb, 1)), h('td', null, s.bet ? fmt(s.bet / bb, 1) : ''),
        h('td', null, s.folded ? 'folded' : s.allIn ? 'all-in' : ''))));
    const need = hd.needsBoard();
    const boardEntry = need > 0 ? cardsInput(need === 3 ? 'Flop' : hd.board.length === 3 ? 'Turn' : 'River', need, [], used, (c) => { hd.setBoard([...hd.board, ...c]); save(); render(); }) : null;
    clear(handBox,
      h('div', { class: 'row wrap live-head' }, h('strong', null, `Hand ${saved.handNo}`), h('span', { class: 'muted' }, `${hd.street} · pot ${fmt(totalPot(st), 1)} bb`),
        h('span', { class: 'board' }, ...hd.board.map((c) => cardChip(c, 'sm'))), h('button', { class: 'ghost', onclick: () => { if (confirm('Discard this hand?')) { hand = null; render(); } } }, 'Discard')),
      cardsInput('Your cards', 2, hd.heroCards, hd.board, (c) => { hd.heroCards = c; save(); render(); }),
      seatsTable,
      boardEntry ?? (hd.over ? showdownBox() : hd.toAct !== null ? actionBar() : h('span')),
      adviceBox() ?? h('span'));
  }

  // ------------------------------------------------------------------ players and research
  const playersBox = h('details', { class: 'panel' });
  function renderPlayers() {
    const keys: [StatKey, string][] = [['vpip', 'VPIP'], ['pfr', 'PFR'], ['threeBet', '3B'], ['shove', 'Shove'], ['callShove', 'Call shove'], ['cbet', 'C-bet'], ['foldToCbet', 'Fold to c-bet']];
    const rows = [...stats].filter(([n]) => consent.has(n)).sort((a, b) => b[1].hands - a[1].hands).map(([n, s]) => h('tr', null, h('td', null, n), h('td', null, String(s.hands)),
      ...keys.map(([k]) => { const e = estimate(s, k); return h('td', { title: `${s[k].did}/${s[k].opp}` }, s[k].opp ? pct(s[k].did / s[k].opp, 0) : '–', h('span', { class: 'muted' }, ` (${pct(e.value, 0)})`)); })));
    clear(playersBox, h('summary', null, `Tracked players (${rows.length})`),
      rows.length ? h('table', { class: 'live-seats stats' }, h('tr', null, h('th', null, 'Player'), h('th', null, 'Hands'), ...keys.map(([, l]) => h('th', null, l))), ...rows) : h('p', { class: 'muted' }, 'No consenting players tracked yet.'),
      h('p', { class: 'note' }, 'Raw frequency, then (in brackets) the smoothed estimate the advisor uses.'));
  }

  const researchBox = h('details', { class: 'panel' });
  const download = (name: string, text: string) => { const a = h('a', { href: 'data:text/csv;charset=utf-8,' + encodeURIComponent(text), download: name }); document.body.append(a); a.click(); a.remove(); };
  function renderResearch() {
    clear(researchBox, h('summary', null, 'Research log'),
      h('p', null, `${log.decisions.length} decisions, ${log.hands.length} hands logged.`),
      h('div', { class: 'row wrap' },
        h('button', { class: 'ghost', onclick: () => download('decisions.csv', log.decisionsCsv()) }, 'Export decisions (CSV)'),
        h('button', { class: 'ghost', onclick: () => download('hands.csv', log.handsCsv()) }, 'Export hands (CSV)'),
        h('button', { class: 'ghost', onclick: () => download('consent.csv', 'name,consented,at\n' + consent.list().map((c) => `"${c.name.replace(/"/g, '""')}",${c.consented},${c.at}`).join('\n') + '\n') }, 'Export consent list (names!)'),
        h('button', { class: 'ghost', onclick: () => { if (confirm('Delete all logged decisions, hands and player stats?')) { log.decisions = []; log.hands = []; stats.clear(); save(); renderResearch(); renderPlayers(); } } }, 'Reset study data')),
      h('p', { class: 'note' }, `Decision and hand exports name opponents by pseudonym (salted with ${saved.salt}); the consent list contains real names, so keep it private.`));
  }
  researchBox.addEventListener('toggle', () => researchBox.open && renderResearch());

  renderSetup(); renderPlayers(); renderResearch(); render();
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !hand && (e.target as HTMLElement).tagName !== 'INPUT' && root.isConnected && root.offsetParent) startHand();
  });
  const root = h('section', { class: 'view live' },
    h('div', { class: 'live-banner note' }, 'Live advisor for the research study: use only in the private club whose players agreed to take part.'),
    setupBox, handBox, playersBox, researchBox);
  return root;
}
