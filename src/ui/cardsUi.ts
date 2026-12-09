import { RANKS, SUITS, cardsToString, parseCards } from '../engine/cards';
import { cardChip, clear, h } from './dom';

/** Text input for a set of cards, with live chips and validation. */
export class CardsInput {
  readonly el: HTMLElement;
  private input: HTMLInputElement;
  private chips: HTMLSpanElement;
  private err: HTMLSpanElement;
  cards: number[] = [];

  constructor(initial: string, private min: number, private max: number, placeholder = 'e.g. Ks9d5c', private onChange?: () => void, randomCount = 0) {
    this.input = h('input', { type: 'text', value: initial, placeholder, class: 'cards-input', oninput: () => this.parse() });
    this.chips = h('span', { class: 'chips' });
    this.err = h('span', { class: 'err' });
    this.el = h('div', { class: 'cards-field' }, this.input,
      randomCount ? h('button', { class: 'ghost sm', type: 'button', onclick: () => this.random(randomCount), title: 'Random cards' }, '🎲') : null,
      this.chips, this.err);
    this.parse();
  }

  private parse() {
    try {
      const cs = this.input.value.trim() ? parseCards(this.input.value) : [];
      if (cs.length < this.min || cs.length > this.max) throw new Error(this.min === this.max ? `Need ${this.min} cards` : `Need ${this.min}–${this.max} cards`);
      this.cards = cs; this.err.textContent = '';
      clear(this.chips, ...cs.map((c) => cardChip(c, 'sm')));
    } catch (e) {
      this.cards = []; this.err.textContent = (e as Error).message;
      clear(this.chips);
    }
    this.onChange?.();
  }

  random(n: number, exclude: number[] = []) {
    const deck = [...Array(52).keys()].filter((c) => !exclude.includes(c));
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    this.set(cardsToString(deck.slice(0, n)));
  }

  set(s: string) { this.input.value = s; this.parse(); }
  get valid() { return !this.err.textContent; }
}

/** 4x13 picker; only `allowed` cards are clickable. */
export function cardPicker(allowed: number[], onPick: (c: number) => void): HTMLElement {
  const grid = h('div', { class: 'card-picker' });
  for (let s = 3; s >= 0; s--) {
    for (let r = 12; r >= 0; r--) {
      const c = r * 4 + s;
      const ok = allowed.includes(c);
      const btn = h('button', { class: `pick suit-${s}`, disabled: !ok, onclick: () => onPick(c), title: RANKS[r] + SUITS[s] }, cardChip(c, 'sm'));
      grid.append(btn);
    }
  }
  return grid;
}
