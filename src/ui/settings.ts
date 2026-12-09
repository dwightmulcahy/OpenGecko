// Learning settings dialog (issue #29): simple settings first, every engine parameter under "Advanced".
import { DEFAULTS, SETTINGS, cfg, intensityPreset, type Intensity, type LearningConfig } from '../learning/config';
import { getSettingOverrides, resetSettings, updateSettings } from './learningStore';
import { clear, h } from './dom';

const get = (o: unknown, path: string) => path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o);
function nest(path: string, v: unknown): Record<string, unknown> {
  return path.split('.').reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as Record<string, unknown>;
}
/** Review intensity implied by the current frequency multiplier. */
export const intensityOf = (c: LearningConfig): Intensity => (c.schedule.frequencyMultiplier <= 0.8 ? 'light' : c.schedule.frequencyMultiplier >= 1.25 ? 'intense' : 'normal');

export function openSettings(onClose: () => void) {
  const body = h('div', { class: 'settings' });
  let advancedOpen = false; // keep the disclosure open across re-renders
  const render = () => {
    const c = cfg();
    const row = (label: string, input: HTMLElement, hint?: string) => h('label', { class: 'set-row' }, h('span', null, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
    const check = (value: boolean, set: (v: boolean) => void) => h('input', { type: 'checkbox', checked: value, onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); render(); } });
    const select = <T extends string>(value: T, opts: [T, string][], set: (v: T) => void) =>
      h('select', { onchange: (e: Event) => { set((e.target as HTMLSelectElement).value as T); render(); } }, ...opts.map(([v, l]) => h('option', { value: v, selected: v === value }, l)));
    const overrides = getSettingOverrides();
    const advanced = h('details', { class: 'set-advanced', open: advancedOpen, ontoggle: (e: Event) => { advancedOpen = (e.target as HTMLDetailsElement).open; } }, h('summary', null, 'Advanced'),
      h('p', { class: 'muted' }, 'Every engine parameter, clamped to its documented range. You never need to change these.'),
      ...SETTINGS.map((s) => {
        const v = get(c, s.path) as number;
        const changed = get(overrides, s.path) !== undefined && v !== get(DEFAULTS, s.path);
        return row(`${s.label}${changed ? ' •' : ''}`, h('input', { type: 'number', min: String(s.min), max: String(s.max), step: String(s.step), value: String(+v.toFixed(4)), 'data-path': s.path,
          onchange: (e: Event) => { const x = Number((e.target as HTMLInputElement).value); if (Number.isFinite(x)) updateSettings(nest(s.path, x)); render(); } }), `${s.min}–${s.max} · #${s.issue}`);
      }),
      h('button', { class: 'ghost sm', onclick: () => { resetSettings(); render(); } }, 'Reset to defaults'));
    clear(body,
      row('Adaptive training', check(c.adaptive.enabled, (v) => updateSettings({ adaptive: { enabled: v } })), 'Off: Adaptive mode deals uniform random drills'),
      row('Focus', select(c.focus.format, [['any', 'Cash and tournament'], ['cash', 'Cash'], ['tournament', 'Tournament']], (v) => updateSettings({ focus: { format: v } }))),
      row('Sessions', check(c.session.structured, (v) => updateSettings({ session: { structured: v } })), 'Warm-up, main block, close and a summary'),
      row('Session length', select(String(c.session.length), [['10', '10 hands'], ['20', '20 hands'], ['30', '30 hands'], ['50', '50 hands']], (v) => updateSettings({ session: { length: Number(v) } }))),
      row('Feedback detail', select(c.feedback.detail, [['short', 'Short'], ['standard', 'Standard'], ['full', 'Full']], (v) => updateSettings({ feedback: { detail: v } }))),
      row('Confidence prompt', check(c.feedback.confidencePrompt, (v) => updateSettings({ feedback: { confidencePrompt: v } })), 'Say how sure you are before the answer'),
      row('Why questions', check(c.feedback.predictExplainRate > 0, (v) => updateSettings({ feedback: { predictExplainRate: v ? DEFAULTS.feedback.predictExplainRate : 0 } }))),
      row('Hints', check(c.feedback.hints, (v) => updateSettings({ feedback: { hints: v } })), 'Offer a clue on concepts you are still learning'),
      row('Review intensity', select(intensityOf(c), [['light', 'Light'], ['normal', 'Normal'], ['intense', 'Intense']], (v) => updateSettings(intensityPreset(v))), 'How soon reviews come back, and how much weight weak spots get'),
      advanced);
  };
  render();
  const overlay = h('div', { class: 'modal-overlay', onclick: (e: Event) => { if (e.target === overlay) close(); } },
    h('div', { class: 'modal settings-modal' }, h('h3', null, 'Learning settings'), body,
      h('p', { class: 'muted' }, 'Saved with your progress. Assessments always use fixed conditions.'),
      h('div', { class: 'modal-actions' }, h('button', { class: 'primary', onclick: () => close() }, 'Done'))));
  const close = () => { overlay.remove(); onClose(); };
  document.body.append(overlay);
}
