import eslint from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/dist/',
    '**/coverage/',
    '.superpowers/',
    '.claude/',
    'site/',
  ]),
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Root config files and the replay bin sit outside every package tsconfig: lint them without
    // type information.
    files: ['eslint.config.js', 'vitest.config.ts', 'packages/replay/bin/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
