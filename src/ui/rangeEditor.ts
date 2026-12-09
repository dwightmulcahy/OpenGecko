import { cellWeight, comboCount, emptyRange, parseRange, rangeToString, setCell, type Range } from '../engine/range';
import { h } from './dom';
import { RangeGrid } from './grid';
import { rangePresets } from './store';

/** Range input: text box + paintable 13x13 grid + weight brush + presets from charts. */
export class RangeEditor {
  readonly el: HTMLElement;
  private range: Range = emptyRange();
  private grid: RangeGrid;
  private text: HTMLTextAreaElement;
  private info: HTMLSpanElement;
  private brush = 1;
  private paintValue = 1;
  private error: HTMLDivElement;

  constructor(title: string, initial: string, private onChange?: () => void, private color = 'var(--accent)') {
    this.grid = new RangeGrid({
      onPaint: (r, c, first) => {
        if (first) this.paintValue = Math.abs(cellWeight(this.range, r, c) - this.brush) < 1e-3 ? 0 : this.brush;
        setCell(this.range, r, c, this.paintValue);
        this.sync(true);
      },
    });
    this.text = h('textarea', { class: 'range-text', rows: 3, spellcheck: false, onchange: () => this.fromText() });
    this.info = h('span', { class: 'muted' });
    this.error = h('div', { class: 'err' });
    const presetSel = h('select', {
      onchange: (e: Event) => {
        const sel = e.target as HTMLSelectElement;
        const p = rangePresets()[Number(sel.value)];
        if (p) { this.range = Float32Array.from(p.range); this.sync(true); }
        sel.value = '';
      },
    }, h('option', { value: '' }, 'Load preset…'), ...rangePresets().map((p, i) => h('option', { value: String(i) }, p.name)));
    presetSel.addEventListener('focus', () => {
      // refresh list in case charts changed
      presetSel.replaceChildren(h('option', { value: '' }, 'Load preset…'), ...rangePresets().map((p, i) => h('option', { value: String(i) }, p.name)));
    });
    const brush = h('input', { type: 'range', min: 0, max: 100, step: 5, value: 100, class: 'brush' });
    const brushLbl = h('span', { class: 'mono' }, '100%');
    brush.addEventListener('input', () => { this.brush = Number(brush.value) / 100; brushLbl.textContent = brush.value + '%'; });
    this.el = h('div', { class: 'range-editor' },
      h('div', { class: 're-head' }, h('strong', null, title), this.info),
      this.grid.el,
      h('div', { class: 're-tools' }, h('span', { class: 'muted' }, 'Brush'), brush, brushLbl, presetSel,
        h('button', { class: 'ghost sm', onclick: () => { this.range = emptyRange(); this.sync(true); } }, 'Clear')),
      this.text, this.error);
    this.setText(initial);
  }

  private fromText() {
    try { this.range = parseRange(this.text.value); this.error.textContent = ''; this.sync(true, false); }
    catch (e) { this.error.textContent = (e as Error).message; }
  }

  private sync(changed: boolean, writeText = true) {
    if (writeText) this.text.value = rangeToString(this.range);
    this.grid.render((r, c) => {
      const w = cellWeight(this.range, r, c);
      return { bars: [{ color: this.color, frac: 1 }], fill: w, sub: w > 0 && w < 0.999 ? Math.round(w * 100) + '' : '' };
    });
    const n = comboCount(this.range);
    this.info.textContent = `${n.toFixed(1)} combos · ${(n / 13.26).toFixed(1)}%`;
    if (changed) this.onChange?.();
  }

  setText(s: string) { this.text.value = s; this.fromText(); }
  setRange(r: Range) { this.range = Float32Array.from(r); this.sync(false); }
  get value(): Range { return Float32Array.from(this.range); }
  get valid() { return !this.error.textContent; }
}

