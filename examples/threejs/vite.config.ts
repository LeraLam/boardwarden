import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The page lives in web/ and is built next to the compiled server: `npm start` serves dist/web.
export default defineConfig({
  root: fileURLToPath(new URL('./web', import.meta.url)),
  build: {
    outDir: fileURLToPath(new URL('./dist/web', import.meta.url)),
    emptyOutDir: true,
  },
});
