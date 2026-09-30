import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'src/**/__tests__/**/*.test.ts',
      'dashboard/src/**/__tests__/**/*.test.ts',
      // Component tests declare `@vitest-environment jsdom` per file; the suite
      // default stays node so the 43 non-DOM files pay nothing for it.
      'dashboard/src/**/__tests__/**/*.test.tsx',
      // `scripts/` was in the coverage scope but not the run scope, so a test
      // file placed beside an operator entry point would never have executed.
      'scripts/**/__tests__/**/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      // `scripts/` is included so the ten operator entry points report a real
      // number instead of being absent from the report entirely, which reads as
      // covered. They are thin shells over tested modules by design; the number
      // is meant to be low, not zero-by-omission.
      include: ['src/**/*.ts', 'scripts/**/*.ts', 'dashboard/src/**/*.ts', 'dashboard/src/**/*.tsx'],
      exclude: ['src/**/__tests__/**', 'dashboard/src/**/__tests__/**'],
    },
  },
  resolve: {
    // Allow .js extension imports to resolve .ts files (tsx / vitest pattern).
    // '@' alias resolves to dashboard/src — mirrors dashboard/tsconfig.json paths.
    extensions: ['.ts', '.tsx', '.js'],
    alias: {
      '@': resolve(__dirname, 'dashboard/src'),
    },
  },
});
