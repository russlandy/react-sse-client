import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    // Parser/backoff/watchdog run in node; the React hook test opts into jsdom
    // via a per-file `// @vitest-environment jsdom` pragma.
    coverage: {
      provider: 'v8',
      include: ['src/**', 'react/**'],
      exclude: ['**/index.ts', '**/*.d.ts'],
      thresholds: {
        lines: 85,
        functions: 85,
        branches: 85,
        statements: 85,
      },
    },
  },
});
