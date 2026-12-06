/// <reference types="vitest" />
// The unit suite with the clock moved ahead (WEB-QA-066 AC4). Run by the weekly
// future-clock workflow through scripts/future-clock-report.mjs; see
// src/__tests__/futureClock.ts for how the clock is shifted.
//
//   FUTURE_CLOCK_DAYS=90 npx vitest run -c vitest.future.config.ts
import { defineConfig, mergeConfig } from 'vitest/config';
import baseConfig from './vitest.config';

export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      // mergeConfig concatenates arrays: this runs after the base setup file.
      setupFiles: ['./src/__tests__/futureClock.ts'],
    },
  }),
);
