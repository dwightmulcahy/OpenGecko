import { describe, expect, it } from 'vitest';
import { parseCards } from '../../src/engine/cards';
import { ReviewQueue, explainPostflop, explainPreflop } from '../../src/ui/coach';

describe('review queue', () => {
  it('re-serves a missed spot only after the delay', () => {
    const q = new ReviewQueue<string>();
    q.add('spot', 2);
    expect(q.take()).toBeNull();
    q.tick();
    expect(q.take()).toBeNull();
    q.tick();
    expect(q.take()).toBe('spot');
    expect(q.count()).toBe(0);
  });
});

describe('explanations', () => {
  const base = {
    heroCards: parseCards('AsAd'), board: parseCards('Ah7d2c9s3h'), villain: 'BTN', chosen: 1, facing: 0, pot: 10,
    options: [{ label: 'Check', kind: 'check', freq: 0.1, ev: 8 }, { label: 'Bet 7.5', kind: 'bet', freq: 0.9, ev: 9 }],
  };
  it('calls a strong bet value and names the hand', () => {
    const lines = explainPostflop({ ...base, equity: 0.95 });
    expect(lines[0]).toContain('trips');
    expect(lines.join(' ')).toContain('Value');
  });
  it('explains a fold against the price', () => {
    const lines = explainPostflop({
      ...base, equity: 0.1, facing: 10, pot: 20, chosen: 0,
      options: [{ label: 'Fold', kind: 'fold', freq: 1, ev: 0 }, { label: 'Call', kind: 'call', freq: 0, ev: -6 }],
    });
    expect(lines.join(' ')).toContain('needs 33% equity');
    expect(lines.join(' ')).toContain('Fold:');
  });
  it('describes preflop mixes', () => {
    const lines = explainPreflop('A5s', 'BB', 'BTN', [{ label: '3bet', freq: 0.6 }, { label: 'Call', freq: 0.4 }, { label: 'Fold', freq: 0 }], [0.1, 0.4, 0.5], 0.42);
    expect(lines.join(' ')).toContain('42% equity');
    expect(lines.join(' ')).toContain('mixed');
  });
});
