import { fileURLToPath } from 'node:url';
import { getViteConfig } from 'astro/config';

const racine = fileURLToPath(new URL('.', import.meta.url));

// getViteConfig lets the tests import .astro components and render them with the container API.
export default getViteConfig(
  {
    root: racine,
    test: { include: ['test/**/*.test.ts'] },
  } as never,
  { root: racine },
);
