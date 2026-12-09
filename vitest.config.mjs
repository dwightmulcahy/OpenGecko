import { defineConfig } from 'vitest/config';

// Engine unit tests only; Playwright smoke tests (tests/smoke/*.spec.mjs) run separately.
export default defineConfig({ test: { include: ['tests/unit/**/*.test.ts'] } });
