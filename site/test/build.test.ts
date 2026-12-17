import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dist = (path: string): string => fileURLToPath(new URL(`../dist/${path}`, import.meta.url));

describe('site build', () => {
  it('writes an index page titled boardwarden', () => {
    const html = readFileSync(dist('index.html'), 'utf8');
    expect(html).toContain('<title>boardwarden');
  });
});
