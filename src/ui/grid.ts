import { className } from '../engine/cards';
import { h } from './dom';

export interface CellData {
  bars?: { color: string; frac: number }[];
  /** 0..1 height of the bar stack (e.g. share of combos still in range). */
  fill?: number;
  bg?: string;
  sub?: string;
  dim?: boolean;
}

export interface GridOptions {
  onPaint?: (row: number, col: number, first: boolean) => void;
  onHover?: (row: number, col: number) => void;
  onLeave?: () => void;
  onClick?: (row: number, col: number) => void;
}

/** 13x13 hand-class grid. Row/col 0 = Ace; upper-right = suited, lower-left = offsuit. */
export class RangeGrid {
  readonly el: HTMLDivElement;
  private cells: HTMLDivElement[] = [];
  private painting = false;
  private lastPainted = -1;
  private selected = -1;

  constructor(private opts: GridOptions = {}) {
    this.el = h('div', { class: 'grid13' + (opts.onPaint ? ' paintable' : '') });
    for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) {
      const cell = h('div', { class: 'cell' + (r === c ? ' pair' : r < c ? ' suited' : ' offsuit') });
      cell.dataset.idx = String(r * 13 + c);
      cell.append(h('div', { class: 'bars' }), h('span', { class: 'lbl' }, className(r, c)), h('span', { class: 'sub' }));
      this.cells.push(cell);
      this.el.append(cell);
    }
    const idxFromEvent = (e: PointerEvent) => {
      const t = document.elementFromPoint(e.clientX, e.clientY)?.closest('.cell') as HTMLElement | null;
      return t && this.el.contains(t) ? Number(t.dataset.idx) : -1;
    };
    this.el.addEventListener('pointerdown', (e) => {
      const i = idxFromEvent(e);
      if (i < 0) return;
      if (this.opts.onPaint) {
        e.preventDefault();
        this.painting = true; this.lastPainted = i;
        this.el.setPointerCapture(e.pointerId);
        this.opts.onPaint(Math.floor(i / 13), i % 13, true);
      }
      this.opts.onClick?.(Math.floor(i / 13), i % 13);
    });
    this.el.addEventListener('pointermove', (e) => {
      const i = idxFromEvent(e);
      if (i < 0) return;
      if (this.painting && i !== this.lastPainted) {
        this.lastPainted = i;
        this.opts.onPaint!(Math.floor(i / 13), i % 13, false);
      }
      this.opts.onHover?.(Math.floor(i / 13), i % 13);
    });
    const stop = () => { this.painting = false; this.lastPainted = -1; };
    this.el.addEventListener('pointerup', stop);
    this.el.addEventListener('pointercancel', stop);
    this.el.addEventListener('pointerleave', () => this.opts.onLeave?.());
  }

  render(fn: (row: number, col: number) => CellData) {
    for (let r = 0; r < 13; r++) for (let c = 0; c < 13; c++) {
      const d = fn(r, c), cell = this.cells[r * 13 + c];
      const bars = cell.firstChild as HTMLDivElement;
      const fill = Math.max(0, Math.min(1, d.fill ?? 1));
      bars.style.height = `${fill * 100}%`;
      bars.replaceChildren(...(d.bars ?? []).filter((b) => b.frac > 0.001).map((b) =>
        h('i', { style: `flex:${b.frac};background:${b.color}` })));
      cell.style.background = d.bg ?? '';
      (cell.lastChild as HTMLElement).textContent = d.sub ?? '';
      cell.classList.toggle('dim', !!d.dim);
    }
  }

  select(row: number, col: number) {
    if (this.selected >= 0) this.cells[this.selected].classList.remove('selected');
    this.selected = row < 0 ? -1 : row * 13 + col;
    if (this.selected >= 0) this.cells[this.selected].classList.add('selected');
  }
}

/** Red→yellow→green scale for 0..1. */
export function heat(x: number, alpha = 0.85): string {
  if (!Number.isFinite(x)) return 'transparent';
  const t = Math.max(0, Math.min(1, x));
  const hue = t * 130;
  return `hsla(${hue}, 70%, 42%, ${alpha})`;
}
