import { StaleAppendError, type RoomRecord, type Storage, type StoredMatch } from './storage.js';

/** A storage that keeps everything in memory: for tests and throwaway servers. */
export function memoryStorage(): Storage {
  const rooms = new Map<string, RoomRecord>();
  const matches = new Map<string, StoredMatch>();

  return {
    saveRoom(room) {
      rooms.set(room.id, structuredClone(room));
      return Promise.resolve();
    },
    deleteRoom(id) {
      rooms.delete(id);
      return Promise.resolve();
    },
    listRooms() {
      return Promise.resolve([...rooms.values()].map((room) => structuredClone(room)));
    },
    createMatch(id, header, seed) {
      if (matches.has(id)) return Promise.reject(new Error(`match ${id} already exists`));
      matches.set(id, { header: structuredClone(header), seed, lines: [] });
      return Promise.resolve();
    },
    appendLine(id, line, expected) {
      const match = matches.get(id);
      if (match === undefined) return Promise.reject(new Error(`unknown match ${id}`));
      const last = match.lines.at(-1);
      if (last?.t === 'end') return Promise.reject(new Error(`match ${id} has ended`));
      const actual = last?.version ?? 0;
      if (actual !== expected) return Promise.reject(new StaleAppendError(id, expected, actual));
      match.lines.push(structuredClone(line));
      return Promise.resolve();
    },
    readMatch(id) {
      const match = matches.get(id);
      return Promise.resolve(match === undefined ? null : structuredClone(match));
    },
  };
}
