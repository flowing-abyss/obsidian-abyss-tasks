import { defineConfig } from 'vitest/config';
import base from './vitest.config.ts';

// The blob carries the V8 map, including uncovered source files. Only the merged
// run has enough data for the main config's global and per-path thresholds.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    coverage: { ...base.test?.coverage, reporter: [], thresholds: {} },
  },
});
