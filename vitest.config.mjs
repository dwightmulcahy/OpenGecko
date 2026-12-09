import { defineConfig } from 'vitest/config';

// Engine unit tests only; Playwright smoke tests (tests/smoke/*.spec.mjs) run separately.
// `npm run test:coverage` enforces coverage of the learning engine (src/learning).
export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/learning/**'],
      thresholds: { statements: 90, lines: 95, functions: 85, 'src/learning/tagger.ts': { statements: 95, lines: 95 } },
    },
  },
});
