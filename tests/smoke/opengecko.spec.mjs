import { test, expect } from '@playwright/test';

// Runs against the hardened container (strict CSP: default-src 'self'), so these also catch
// inline scripts/styles or blob: workers sneaking into the web edition.
let errors = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  // start on preflop drills (adaptive mode, no confidence / why prompts) unless a test picks something else; kept across reloads
  await page.addInitScript(() => {
    if (!localStorage.getItem('opengecko.trainer.v1')) localStorage.setItem('opengecko.trainer.v1', JSON.stringify({ mode: 'adaptive', drill: 'preflop', confidence: 'off', why: 'off' }));
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
});
test.afterEach(() => {
  expect(errors).toEqual([]);
});

test('trainer is the start page and shows the table', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.trainer .poker-table')).toBeVisible();
  await expect(page.locator('.poker-table .s-hero')).toHaveCount(1);
});

test('postflop drill solves a random river and deals a hand', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /Random river/ }).click();
  await expect(page.locator('.trainer .poker-table .tcard')).toHaveCount(7, { timeout: 60_000 });
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.verdict')).toBeVisible();
  await expect(page.locator('.explain li').first()).toContainText('You hold', { timeout: 30_000 });
  await expect(page.locator('.stats')).toContainText('Rating');
  // data-backed feedback: concept evidence for this decision
  await expect(page.locator('.learn-feedback h4').first()).toHaveText('Concepts', { timeout: 30_000 });
  // the learning engine stored a full decision record, with range features patched in afterwards
  await expect.poll(async () => page.evaluate(() => {
    const p = JSON.parse(localStorage.getItem('opengecko.learning.v1') || 'null');
    const d = p?.decisions?.at(-1);
    return d ? [d.scenario.kind, d.spot.street, typeof d.decisionMs, Array.isArray(d.spot.rangeEquity)] : null;
  }), { timeout: 30_000 }).toEqual(['postflop', 'river', 'number', true]);
});

test('full-hand mode plays a hand to the end', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /Random river/ }).click();
  await expect(page.locator('.trainer .poker-table .tcard')).toHaveCount(7, { timeout: 60_000 });
  await page.getByLabel('Play full hands').check();
  const done = page.getByText('Hand complete');
  const live = page.locator('.drill .actions .act:enabled');
  for (let i = 0; i < 12; i++) {
    // Wait for the next decision or the end of the hand before acting
    await expect(live.first().or(done)).toBeVisible({ timeout: 30_000 });
    if (await done.isVisible()) break;
    await live.last().click();
    await page.locator('.q-result button.primary').click();
  }
  await expect(done).toBeVisible();
});

test('ranges tab shows a 13x13 chart', async ({ page }) => {
  await page.goto('/#ranges');
  await expect(page.locator('body')).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.preflop .grid13 .cell')).toHaveCount(169);
  await page.getByRole('button', { name: 'BTN open', exact: true }).click();
  await expect(page.locator('.preflop h2')).toContainText('BTN open');
});

test('solver solves the river example and browses the tree', async ({ page }) => {
  await page.goto('/#solver');
  await page.getByRole('button', { name: 'Solve', exact: true }).click();
  await expect(page.locator('.solve-status')).toContainText('Done', { timeout: 60_000 });
  await expect(page.locator('.browser .actions .act')).not.toHaveCount(0);
  await page.locator('.browser .actions .act').first().click();
  await expect(page.locator('.crumbs .crumb')).toHaveCount(2);
});

test('equity calculator computes an exact flop result', async ({ page }) => {
  await page.goto('/#equity');
  await page.locator('.equity .cards-input').first().fill('Ah7d2c');
  await page.getByRole('button', { name: 'Calculate' }).click();
  await expect(page.locator('.eq-row')).toHaveCount(2, { timeout: 30_000 });
  await expect(page.locator('.eq-results')).toContainText('Exact enumeration');
});

test('preflop drill grades an answer', async ({ page }) => {
  await page.goto('/#trainer');
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.verdict')).toBeVisible();
  await expect(page.locator('.stats')).toContainText('Hands');
  // adaptive mode: the selector's pick is stored on the decision; the review badge stays hidden
  await expect(page.locator('.review-badge')).toHaveClass(/slot-hidden/);
  const sel = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1).selection);
  expect(sel).toMatchObject({ bucket: expect.any(String), classId: expect.stringMatching(/^pre:/) });
});

test('history saves drills and replays them after a reload', async ({ page }) => {
  await page.goto('/');
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.explain li').first()).not.toHaveClass(/muted/, { timeout: 30_000 });
  await page.reload();
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.locator('.hand-item')).toHaveCount(1);
  await expect(page.locator('.replay .poker-table')).toBeVisible();
  await expect(page.locator('.replay .verdict')).toBeVisible();
});

test('push/fold drill grades an ICM decision and compares ranges', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Drill').selectOption('pushfold');
  await expect(page.locator('.q-prompt')).toContainText('your action', { timeout: 30_000 });
  await page.locator('.drill .act').first().click();
  await expect(page.locator('.verdict')).toBeVisible();
  await expect(page.locator('.pf-compare .grid13')).toHaveCount(2);
  await expect(page.locator('.explain li').first()).toContainText('stacks', { timeout: 30_000 });
});

test('assessment defers feedback and records unseen-spot answers', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Assessment', exact: true }).click();
  for (let i = 0; i < 2; i++) {
    const act = page.locator('.drill .act:enabled').first();
    await expect(act).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.q-prompt')).toContainText('your action', { timeout: 30_000 });
    await act.click();
    await expect(page.locator('.verdict')).toHaveCount(0);
  }
  await expect.poll(async () => page.evaluate(() => {
    const ds = JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions;
    return ds.filter((d) => d.source === 'assessment' && d.assessmentId).length;
  }), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
});

test('progress dashboard shows every panel and drills into a concept', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  for (let i = 0; i < 8; i++) { // the first hand of each concept is a worked example, which is not mastery evidence
    await page.locator('.drill .act:enabled').first().click({ timeout: 30_000 });
    await page.locator('.q-result button.primary').click();
  }
  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  const titles = page.locator('.progress-view .pv-panel h4');
  for (const t of ['Mastery by concept', 'Position × street (training quality)', 'Accuracy by street', 'Accuracy by format', 'EV loss per decision, by week',
    'Most frequent mistakes', 'Most expensive mistakes', 'Improving (14 days)', 'Declining (14 days)', 'Retention', 'Upcoming reviews (14 days)', 'Sessions', 'Assessments (unseen spots)']) {
    await expect(titles.filter({ hasText: t }).first()).toBeVisible();
  }
  await expect(page.locator('.pv-overview .tile')).toHaveCount(5);
  await page.locator('.m-row').first().click();
  await expect(page.locator('.drill-down .dd-row').first()).toBeVisible();
});

test('progress dashboard works at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(page.locator('.trainer .poker-table')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  await expect(page.locator('.progress-view')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('confidence rating comes before the verdict and is stored', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('opengecko.trainer.v1', JSON.stringify({ mode: 'adaptive', drill: 'preflop', confidence: 'on', why: 'off' })));
  await page.goto('/');
  await page.locator('.drill .act:enabled').first().click({ timeout: 30_000 });
  await expect(page.locator('.confidence-prompt')).toBeVisible();
  await expect(page.locator('.verdict')).toHaveCount(0);
  await page.keyboard.press('e');
  await expect(page.locator('.verdict')).toBeVisible();
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.confidence).toBe(3);
  expect(typeof d.decisionMs).toBe('number');
});

test('range painting and frequency drills grade and record', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('range');
  for (let i = 0; i < 6; i++) {
    const paint = page.locator('.paint-drill .grid13');
    const slider = page.getByLabel('Your estimate (%)');
    await expect(paint.or(slider)).toBeVisible({ timeout: 30_000 });
    if (await paint.isVisible()) {
      await paint.locator('.cell').first().click();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press(' ');
    } else {
      await slider.fill('40');
    }
    await page.keyboard.press('Enter');
    await expect(page.locator('.verdict')).toBeVisible();
    await page.keyboard.press('Enter');
  }
  const kinds = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.map((d) => d.scenario.kind));
  expect(kinds.every((k) => k === 'range' || k === 'frequency')).toBe(true);
  expect(kinds).toHaveLength(6);
});

test('a structured session starts with a worked example and ends with a summary', async ({ page }) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => localStorage.setItem('opengecko.trainer.v1', JSON.stringify({ mode: 'adaptive', drill: 'preflop', confidence: 'off', why: 'off', sessions: 'on', sessionSize: 10 })));
  await page.goto('/');
  await expect(page.locator('.worked-example')).toBeVisible({ timeout: 30_000 });
  for (let i = 0; i < 10; i++) {
    await page.locator('.drill .act:enabled').first().click({ timeout: 30_000 });
    await page.locator('.q-result button.primary').click();
  }
  await expect(page.getByRole('heading', { name: 'Session complete' })).toBeVisible();
  await expect(page.locator('.session-summary .tile')).toHaveCount(4);
  const ids = await page.evaluate(() => [...new Set(JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.map((d) => d.sessionId))]);
  expect(ids).toHaveLength(1);
});

test('learning settings: simple and advanced, saved with the profile, reset works', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '⚙ Settings' }).click();
  const dlg = page.locator('.settings-modal');
  await expect(dlg).toBeVisible();
  await dlg.locator('label', { hasText: 'Review intensity' }).locator('select').selectOption('intense');
  await dlg.locator('summary', { hasText: 'Advanced' }).click();
  await dlg.locator('input[data-path="selection.temperature"]').fill('9');
  await dlg.locator('input[data-path="selection.temperature"]').dispatchEvent('change');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).settings.config);
  expect(saved.schedule.frequencyMultiplier).toBe(1.4);
  await expect(dlg.locator('input[data-path="selection.temperature"]')).toHaveValue('2'); // clamped to its range
  await dlg.getByRole('button', { name: 'Reset to defaults' }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).settings.config)).toBeUndefined();
  await dlg.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.drill .act').first()).toBeVisible({ timeout: 30_000 });
});

test('turn reviews are solved in the background and served from the cache', async ({ page }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    const fam = 'postflop:turn:BB:start:K-r';
    localStorage.setItem('opengecko.learning.v1', JSON.stringify({ v: 1, createdAt: Date.now(), decisions: [], archivedCount: 0, handClock: 10,
      settings: { config: { variation: { bgPollMs: 1000, bgIterations: 60, bgTargetPct: 2 }, grading: { maxExploitability: 0.05 }, session: { structured: false } } },
      schedule: [{ key: `post.value_bet|${fam}`, concept: 'post.value_bet', familyKey: fam, kind: 'postflop', step: 0, ease: 2.3, dueHand: 0, dueAt: null, interval: 5, createdAt: 0,
        reps: 0, lapses: 0, lastQuality: null, lastReviewAt: null, pending: [], history: [], stability: null, difficulty: null }] }));
  });
  await page.goto('/');
  // the trainer stays usable while the turn solves in the background
  await page.locator('.drill .act:enabled').first().click({ timeout: 15_000 });
  await expect(page.locator('.verdict')).toBeVisible();
  await expect.poll(() => page.evaluate(() => new Promise((res) => {
    const r = indexedDB.open('opengecko-variations');
    r.onupgradeneeded = () => r.transaction.abort(); // don't create the DB before the app does
    r.onsuccess = () => { try { const t = r.result.transaction('meta', 'readonly').objectStore('meta').getAll(); t.onsuccess = () => { res(t.result.some((x) => x.familyKey === 'postflop:turn:BB:start:K-r')); r.result.close(); }; } catch { r.result.close(); res(false); } };
    r.onerror = (e) => { e.preventDefault(); res(false); };
  })), { timeout: 120_000, intervals: [2000] }).toBe(true);
  await page.getByLabel('Drill').selectOption('any');
  await page.getByRole('button', { name: 'Review mistakes', exact: true }).click();
  await expect(page.locator('.q-title').first()).toContainText('Turn', { timeout: 20_000 });
  await page.locator('.drill .act:enabled').first().click();
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.scenario).toMatchObject({ kind: 'postflop', familyKey: 'postflop:turn:BB:start:K-r', variation: 'near' });
});

test('3-way river reviews are solved in the background and served from the cache', async ({ page }) => {
  test.setTimeout(180_000);
  const fam = 'postflop:river:SB:start:K-2c:3way';
  await page.addInitScript((fam) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('opengecko.learning.v1', JSON.stringify({ v: 1, createdAt: Date.now(), decisions: [], archivedCount: 0, handClock: 10,
      settings: { config: { variation: { bgPollMs: 1000, bgIterations: 60, bgTargetPct: 1 }, grading: { maxExploitability: 0.05 }, session: { structured: false } } },
      schedule: [{ key: `post.value_bet|${fam}`, concept: 'post.value_bet', familyKey: fam, kind: 'postflop', step: 0, ease: 2.3, dueHand: 0, dueAt: null, interval: 5, createdAt: 0,
        reps: 0, lapses: 0, lastQuality: null, lastReviewAt: null, pending: [], history: [], stability: null, difficulty: null }] }));
  }, fam);
  await page.goto('/');
  await expect.poll(() => page.evaluate((fam) => new Promise((res) => {
    const r = indexedDB.open('opengecko-variations');
    r.onupgradeneeded = () => r.transaction.abort(); // don't create the DB before the app does
    r.onsuccess = () => { try { const t = r.result.transaction('meta', 'readonly').objectStore('meta').getAll(); t.onsuccess = () => { res(t.result.some((x) => x.familyKey === fam)); r.result.close(); }; } catch { r.result.close(); res(false); } };
    r.onerror = (e) => { e.preventDefault(); res(false); };
  }), fam), { timeout: 150_000, intervals: [2000] }).toBe(true);
  await page.getByLabel('Drill').selectOption('any');
  await page.getByRole('button', { name: 'Review mistakes', exact: true }).click();
  await expect(page.locator('.q-title').first()).toContainText('3-way', { timeout: 20_000 });
  await expect(page.getByText('Solving the 3-way river')).toHaveCount(0);
  await page.locator('.drill .act:enabled').first().click();
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.scenario).toMatchObject({ kind: 'postflop', familyKey: fam, variation: 'near' });
});

test('3-way turn reviews are solved in the background (no jank) and served from the cache', async ({ page }) => {
  test.setTimeout(180_000);
  const fam = 'postflop:turn:SB:start:K-r:3way';
  await page.addInitScript((fam) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('opengecko.learning.v1', JSON.stringify({ v: 1, createdAt: Date.now(), decisions: [], archivedCount: 0, handClock: 10,
      settings: { config: { variation: { bgPollMs: 1000, bgIterations: 30, bgTargetPct: 3 }, grading: { maxExploitability: 0.05 }, session: { structured: false } } },
      schedule: [{ key: `post.value_bet|${fam}`, concept: 'post.value_bet', familyKey: fam, kind: 'postflop', step: 0, ease: 2.3, dueHand: 0, dueAt: null, interval: 5, createdAt: 0,
        reps: 0, lapses: 0, lastQuality: null, lastReviewAt: null, pending: [], history: [], stability: null, difficulty: null }] }));
  }, fam);
  await page.goto('/');
  // long tasks on the main thread while the background turn solve runs (it runs in a worker)
  await page.waitForTimeout(1500);
  await page.evaluate(() => { window.__long = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(e.duration); }).observe({ type: 'longtask' }); });
  await expect.poll(() => page.evaluate((fam) => new Promise((res) => {
    const r = indexedDB.open('opengecko-variations');
    r.onupgradeneeded = () => r.transaction.abort(); // don't create the DB before the app does
    r.onsuccess = () => { try { const t = r.result.transaction('meta', 'readonly').objectStore('meta').getAll(); t.onsuccess = () => { res(t.result.some((x) => x.familyKey === fam)); r.result.close(); }; } catch { r.result.close(); res(false); } };
    r.onerror = (e) => { e.preventDefault(); res(false); };
  }), fam), { timeout: 150_000, intervals: [2000] }).toBe(true);
  const long = await page.evaluate(() => window.__long);
  expect(Math.max(0, ...long)).toBeLessThan(250);
  await page.getByLabel('Drill').selectOption('any');
  await page.getByRole('button', { name: 'Review mistakes', exact: true }).click();
  await expect(page.locator('.q-title').first()).toContainText('3-way', { timeout: 20_000 });
  await expect(page.getByText('Solving the 3-way turn')).toHaveCount(0);
  await expect(page.locator('.q-title').first()).toContainText('Turn');
  await page.locator('.drill .act:enabled').first().click();
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.scenario).toMatchObject({ kind: 'postflop', familyKey: fam, variation: 'near' });
});

test('compare with others: export, import and per-bucket deltas, all offline', async ({ page }) => {
  test.setTimeout(90_000);
  const requests = [];
  const origin = new URL(process.env.BASE_URL || 'http://localhost:8080').origin;
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith('data:') && !u.startsWith('blob:') && new URL(u).origin !== origin) requests.push(u); });
  await page.goto('/');
  for (let i = 0; i < 6; i++) {
    await page.locator('.drill .act:enabled').first().click({ timeout: 30_000 });
    await page.locator('.q-result button.primary').click();
  }
  await page.getByRole('button', { name: 'Progress', exact: true }).click();
  const panel = page.locator('.compare');
  await expect(panel.getByRole('heading', { name: 'By spot bucket' })).toBeVisible();
  const [download] = await Promise.all([page.waitForEvent('download'), panel.getByRole('button', { name: 'Export my stats' }).click()]);
  const text = await (await download.createReadStream()).toArray().then((c) => Buffer.concat(c).toString());
  const mine = JSON.parse(text);
  expect(mine).toMatchObject({ format: 'opengecko-stats', version: 1, label: 'Anonymous', players: 1 });
  expect(text).not.toMatch(/sessionId|heroCards|"t":/);
  await panel.locator('input[type=file]').setInputFiles({ name: 'friend.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...mine, label: 'Friend' })) });
  await expect(panel.getByText(/Imported: Friend/)).toBeVisible();
  await expect(panel.locator('table.cmp').last().locator('tr')).not.toHaveCount(1);
  expect(requests).toEqual([]); // nothing left the browser
});

test('tournament postflop: an ICM river drill grades on prize equity', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /final-table bubble · BTN vs BB, ICM/ }).click();
  await expect(page.locator('.q-title').first()).toContainText('ICM', { timeout: 60_000 });
  await expect(page.locator('.q-scenario, .drill').first()).toContainText('payouts 40/27/19/14');
  await page.locator('.drill .act:enabled').first().click();
  await expect(page.locator('.q-result')).toContainText('$EV loss');
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.spot.format).toBe('tournament');
});

test('solver tab: tournament (ICM) context solves and reports $EV', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto('/#solver');
  await page.locator('label', { hasText: 'Example' }).locator('select').selectOption({ label: 'River · final-table bubble · BTN vs BB, ICM' });
  await expect(page.getByLabel('Payouts')).toHaveValue('40,27,19,14');
  await page.getByRole('button', { name: 'Solve', exact: true }).click();
  await expect(page.locator('.solve-status')).toContainText('Done', { timeout: 60_000 });
  await expect(page.locator('.pstat').first()).toContainText('$EV Δ');
});

test('3-way river drill shows both opponents and records a 3-way decision', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /River · 3-way · BTN open, SB and BB call/ }).click();
  await expect(page.locator('.q-title').first()).toContainText('3-way', { timeout: 90_000 });
  await page.locator('.drill .act:enabled').first().click();
  await expect(page.locator('.q-result')).toContainText('3-way');
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.spot.spotGroup).toBe('3-way');
  expect(d.spot.players).toBeGreaterThanOrEqual(2);
});

test('solver tab: 3 players solves a river and browses the strategy', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/#solver');
  await page.getByRole('button', { name: '3 players' }).click();
  await page.locator('.multiway label', { hasText: 'Example' }).locator('select').selectOption({ label: 'River · 3-way 3-bet pot · SB 3-bets, BB and BTN call' });
  await expect(page.locator('.multiway input[type=number]').first()).toHaveValue('30');
  await page.getByRole('button', { name: 'Solve 3-way' }).click();
  await expect(page.locator('.multiway .solve-status')).toContainText('Done', { timeout: 90_000 });
  await expect(page.locator('.multiway .to-act')).toContainText('to act');
  await page.locator('.multiway .act').first().click();
  await expect(page.locator('.multiway .crumb')).toHaveCount(2);
});

test('solver tab: a 3-way turn solves and deals a river card', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/#solver');
  await page.getByRole('button', { name: '3 players' }).click();
  await page.locator('.multiway label', { hasText: 'Example' }).locator('select').selectOption({ label: 'Turn · 3-way · BTN open, SB and BB call' });
  await page.locator('.multiway label', { hasText: 'Target exploitability' }).locator('input').fill('2');
  await page.getByRole('button', { name: 'Solve 3-way' }).click();
  await expect(page.locator('.multiway .solve-status')).toContainText('Done', { timeout: 120_000 });
  for (let i = 0; i < 3; i++) await page.locator('.multiway .act', { hasText: 'Check' }).first().click();
  await expect(page.locator('.multiway .to-act')).toContainText('Deal the river');
  await page.locator('.multiway .card-picker button:enabled').first().click();
  await expect(page.locator('.multiway .board .card')).toHaveCount(5);
});

test('3-way full hands play to the end against two solver opponents', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /River · 3-way · BTN open, SB and BB call/ }).click();
  await expect(page.locator('.q-title').first()).toContainText('3-way', { timeout: 90_000 });
  await page.getByLabel('Play full hands').check();
  for (let i = 0; i < 8; i++) {
    const done = page.locator('.q-title', { hasText: 'Hand complete' });
    await expect(page.locator('.drill .act:enabled').first().or(done)).toBeVisible({ timeout: 20_000 });
    if (await done.isVisible()) break;
    await page.locator('.drill .act:enabled').first().click();
    await page.getByRole('button', { name: /Continue hand/ }).click();
  }
  await expect(page.locator('.q-title', { hasText: 'Hand complete' })).toBeVisible();
  await expect(page.locator('.hand-summary')).toContainText('Decisions');
  await expect(page.locator('svg text', { hasText: /wins|split/ }).first()).toBeVisible();
});

test('solver tab: a 3-way river with a short stack solves', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/#solver');
  await page.getByRole('button', { name: '3 players' }).click();
  await page.locator('.multiway label', { hasText: 'Example' }).locator('select').selectOption({ label: 'River · 3-way · short-stacked BB (12.5 bb behind)' });
  await expect(page.getByLabel('Seat 2 stack')).toHaveValue('12.5');
  await page.getByRole('button', { name: 'Solve 3-way' }).click();
  await expect(page.locator('.multiway .solve-status')).toContainText('Done', { timeout: 90_000 });
  await page.locator('.multiway .act', { hasText: 'Check' }).first().click();
  await expect(page.locator('.multiway .act', { hasText: 'All-in 12.5' })).toBeVisible();
});

test('solver tab: a 3-way flop solves on sampled runouts and deals a sampled turn', async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto('/#solver');
  await page.getByRole('button', { name: '3 players' }).click();
  await page.locator('.multiway label', { hasText: 'Example' }).locator('select').selectOption({ label: 'Flop · 3-way · BTN open, SB and BB call (sampled runouts)' });
  await page.locator('.multiway label', { hasText: 'Target exploitability' }).locator('input').fill('5');
  await page.getByRole('button', { name: 'Solve 3-way' }).click();
  await expect(page.locator('.multiway .solve-status')).toContainText('on the sampled runouts', { timeout: 120_000 });
  for (let i = 0; i < 3; i++) await page.locator('.multiway .act', { hasText: 'Check' }).first().click();
  await expect(page.locator('.multiway .to-act')).toContainText('Deal the turn (5 sampled cards)');
  await expect(page.locator('.multiway .card-picker button:enabled')).toHaveCount(5);
  await page.locator('.multiway .card-picker button:enabled').first().click();
  await expect(page.locator('.multiway .board .card')).toHaveCount(4);
});

test('3-way ICM river drill grades in $EV and records a tournament decision', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Random', exact: true }).click();
  await page.getByLabel('Drill').selectOption('postflop');
  await page.getByRole('button', { name: /final-table bubble \(ICM\)/ }).click();
  await expect(page.locator('.q-title').first()).toContainText('ICM, payouts 50/30/20 · others 30 bb', { timeout: 90_000 });
  await page.locator('.drill .act:enabled').first().click();
  await expect(page.locator('.q-result')).toContainText('$EV loss');
  const d = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.learning.v1')).decisions.at(-1));
  expect(d.spot.format).toBe('tournament');
  expect(d.spot.spotGroup).toBe('3-way');
});

test('live panel: manual hand entry, advice on the hero turn, tracking and pseudonymous export', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/#live');
  await page.locator('.live-setup select').first().selectOption('3');
  await page.getByLabel('Seat 2 name').fill('Alice'); await page.getByLabel('Seat 2 name').press('Tab');
  await page.getByLabel('Seat 3 name').fill('Bob'); await page.getByLabel('Seat 3 name').press('Tab');
  await page.getByLabel('Alice consented').check();
  for (const n of [1, 2, 3]) { await page.getByLabel(`Seat ${n} stack`).fill('200'); await page.getByLabel(`Seat ${n} stack`).press('Tab'); }
  await page.getByLabel('Seat 3 has the button').check(); // SB = seat 1 (me), BB = Alice, Bob first
  await page.getByRole('button', { name: 'Start first hand' }).click();
  await page.getByLabel('Your cards').fill('AsAh'); await page.getByLabel('Your cards').press('Enter');
  await expect(page.locator('.live-act .to-act')).toContainText('Bob to act');
  await page.locator('.live-act').getByRole('button', { name: 'Fold' }).click();
  // hero (SB) first in with 10 bb: push/fold advice
  await expect(page.locator('.live-act .to-act')).toContainText('Me (you) to act');
  await expect(page.locator('.live-advice .best')).toContainText('Shove', { timeout: 20_000 });
  await page.locator('.live-act').getByRole('button', { name: /^All-in/ }).click();
  await page.locator('.live-act').getByRole('button', { name: 'Fold' }).click(); // Alice folds
  await expect(page.locator('.live-done')).toContainText('Me wins');
  // second hand: button moves to seat 1; postflop advice from the solver
  await page.getByRole('button', { name: /Next hand/ }).click();
  await page.getByLabel('Your cards').fill('KhKd'); await page.getByLabel('Your cards').press('Enter');
  await expect(page.locator('.live-act .to-act')).toContainText('Me (you) to act'); // button acts first 3-handed
  await page.locator('.live-act').getByRole('button', { name: '2.5x' }).click();
  await page.locator('.live-act').getByRole('button', { name: 'Fold' }).click(); // Alice (SB)
  await page.locator('.live-act').getByRole('button', { name: /^Call/ }).click(); // Bob (BB)
  await page.getByLabel('Flop').fill('Ks9d5c'); await page.getByLabel('Flop').press('Enter');
  await page.locator('.live-act').getByRole('button', { name: 'Check' }).click(); // Bob checks
  await expect(page.locator('.live-advice .best')).not.toBeEmpty({ timeout: 60_000 });
  await expect(page.locator('.live-advice')).toContainText('solver');
  // stats: only Alice (consented) is tracked
  await page.locator('summary', { hasText: 'Tracked players' }).click();
  await expect(page.locator('.live-seats.stats')).toContainText('Alice');
  await expect(page.locator('.live-seats.stats')).not.toContainText('Bob');
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('opengecko.live.v1')));
  expect(saved.decisions.length).toBeGreaterThanOrEqual(2);
  expect(JSON.stringify(saved.decisions)).not.toContain('Alice');
  expect(saved.decisions[0].taken).toBe('All-in');
});
