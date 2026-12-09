/**
 * Independent Chip Model (Malmuth–Harville): turns stacks into shares of the prize pool.
 * Players with a zero stack are treated as busted and share the lowest remaining places.
 */
export function icm(stacks: number[], payouts: number[]): number[] {
  const n = stacks.length;
  const eq = new Array<number>(n).fill(0);
  const alive = stacks.map((s, i) => (s > 1e-9 ? i : -1)).filter((i) => i >= 0);
  const busted = stacks.map((s, i) => (s > 1e-9 ? -1 : i)).filter((i) => i >= 0);
  const pay = (k: number) => payouts[k] ?? 0;
  // Busted players split the places just below the survivors.
  if (busted.length) {
    let share = 0;
    for (let k = alive.length; k < alive.length + busted.length; k++) share += pay(k);
    for (const i of busted) eq[i] = share / busted.length;
  }
  const places = Math.min(alive.length, payouts.length);
  const rec = (mask: number, place: number, prob: number) => {
    if (place >= places) return;
    let total = 0;
    for (const i of alive) if (mask & (1 << i)) total += stacks[i];
    for (const i of alive) {
      if (!(mask & (1 << i))) continue;
      const p = (prob * stacks[i]) / total;
      eq[i] += p * pay(place);
      rec(mask & ~(1 << i), place + 1, p);
    }
  };
  let mask = 0;
  for (const i of alive) mask |= 1 << i;
  rec(mask, 0, 1);
  return eq;
}
