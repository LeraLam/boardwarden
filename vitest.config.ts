import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  resolve: {
    // Workspace packages resolve to their sources, never to a dist/. Exact matches, so that
    // `@boardwarden/server` never captures `@boardwarden/server/ws`.
    alias: [
      { find: /^@boardwarden\/core$/, replacement: src('./packages/core/src/index.ts') },
      {
        find: /^@boardwarden\/core\/testing$/,
        replacement: src('./packages/core/src/testing/index.ts'),
      },
      { find: /^@boardwarden\/server$/, replacement: src('./packages/server/src/index.ts') },
      { find: /^@boardwarden\/server\/ws$/, replacement: src('./packages/server/src/ws/index.ts') },
      {
        find: /^@boardwarden\/server\/testing$/,
        replacement: src('./packages/server/src/testing/index.ts'),
      },
      {
        find: /^@boardwarden\/store-jsonl$/,
        replacement: src('./packages/store-jsonl/src/index.ts'),
      },
      { find: /^@boardwarden\/replay$/, replacement: src('./packages/replay/src/index.ts') },
      { find: /^@boardwarden\/client$/, replacement: src('./packages/client/src/index.ts') },
      { find: /^@boardwarden\/three$/, replacement: src('./packages/three/src/index.ts') },
    ],
  },
  test: {
    include: [
      'test/**/*.test.ts',
      'packages/*/test/**/*.test.ts',
      'examples/*/test/**/*.test.ts',
      'scripts/*/test/**/*.test.ts',
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**', 'examples/*/src/**'],
      thresholds: {
        statements: 95,
        branches: 90,
        functions: 95,
        lines: 95,
      },
    },
  },
});
