import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';

/**
 * The API reference, written by `typedoc` and reshaped by `scripts/generer-reference.ts` at build
 * time (never versioned). Ids keep the case of the file names: `core/functions/viewOf`, and a
 * module page (`core/index.md`) is just `core`.
 */
const reference = defineCollection({
  loader: glob({
    pattern: '**/*.md',
    base: './src/content/reference',
    generateId: ({ entry }) => entry.replace(/\.md$/, '').replace(/\/index$/, ''),
  }),
});

export const collections = { reference };
