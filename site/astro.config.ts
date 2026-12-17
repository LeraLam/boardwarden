import { defineConfig } from 'astro/config';
import { classesSansStyle, themeCode } from './src/lib/surlignage.js';

export default defineConfig({
  site: 'https://boardwarden.leralam.ch',
  trailingSlash: 'never',
  build: { format: 'file', inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
  markdown: {
    shikiConfig: { theme: themeCode, transformers: [classesSansStyle] },
  },
});
