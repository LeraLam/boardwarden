import type { LogEntry } from './runtime.js';

/**
 * Wraps a host's `log` callback so that it never throws: the host's code sits at the trust
 * boundary, and a failing logger (a JSON logger that meets a BigInt or a cycle, say) must not
 * crash the process, stop a room's queue or leave a client unanswered. An entry whose `log`
 * throws is lost.
 */
export function safeLog(log: (entry: LogEntry) => void): (entry: LogEntry) => void {
  return (entry) => {
    try {
      log(entry);
    } catch {
      // The entry is lost; the runtime goes on.
    }
  };
}
