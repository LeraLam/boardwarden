import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

/** An import of `ws` or of one of its sub-paths, static or dynamic. */
const IMPORTS_WS = /(?:from|import\()\s*['"]ws(?:\/[^'"]*)?['"]/;

/** Every file under `dir`, as paths relative to `src`. */
function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : [relative(SRC, path)];
  });
}

const inWs = (file: string): boolean => file.startsWith(`ws${sep}`);

describe('isolation of ws', () => {
  it('the pattern catches every form of import of ws, and nothing else', () => {
    for (const text of [
      "import { WebSocketServer } from 'ws';",
      'import type { RawData } from "ws";',
      "export { WebSocket } from 'ws/lib/websocket.js';",
      "const ws = await import( 'ws');",
    ]) {
      expect(text).toMatch(IMPORTS_WS);
    }
    for (const text of ["from './ws/index.js'", "from 'wsx'", "import('node:ws')"]) {
      expect(text).not.toMatch(IMPORTS_WS);
    }
  });

  it('only the files of src/ws/ import ws', () => {
    const all = files(SRC);
    const importers = all.filter((file) => IMPORTS_WS.test(readFileSync(join(SRC, file), 'utf8')));
    // Not vacuous: the adapter itself is found.
    expect(importers.some(inWs)).toBe(true);
    expect(all.filter((file) => !inWs(file)).length).toBeGreaterThan(0);
    expect(importers.filter((file) => !inWs(file))).toEqual([]);
  });
});
