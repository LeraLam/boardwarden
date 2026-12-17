import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startExampleServer } from './server.js';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const server = await startExampleServer({
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8080),
  webDir,
});
console.log(`Boardwarden three.js example: ${server.url}`);

const stop = (): void => {
  void server.close().then(() => process.exit(0));
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
