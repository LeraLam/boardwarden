import { parseArgs } from 'node:util';

/** The name of the command, at the start of each line it writes on its standard error. */
export const PROGRAM = 'boardwarden-replay';

/** What `--help` prints. */
export const USAGE = `Usage:
  ${PROGRAM} show --game <module> [--game <module> ...] --store <folder> --match <id> [--at <version>]
  ${PROGRAM} compare --game <module> [--game <module> ...] --against <module> --store <folder> --match <id>

show     Replays the journal of match <id> up to <version> (the last one by default) and writes,
         in JSON, the full state, the view of every seat and of the spectator, who is awaited and
         the result.
compare  Records a reference playthrough of match <id> with the --game definition that recorded
         it, then checks it with the --against definition, and writes the report in JSON.

--game     A module whose export "default" or "game" is a game definition. Among them, the one
           whose version is the version in the journal header is used.
--against  The module of the definition to compare with.
--store    The folder of a @boardwarden/store-jsonl storage.
--match    The id of the match.
--at       The version to show, a whole number (0 is the initial state).

Paths are relative to the current folder; a module is a file path, never a package name.

Exit codes: 0 success, 1 compare found a difference, 2 usage or reading error.

The output shows the hidden state of the match, never its seed: an administrator tool, never to
be shown to a player.

Do not run it on the folder of a running server. Reading a journal whose last line is cut
truncates the file after its last complete line, as the server does after a crash; a line being
written by the server would be cut.
`;

/** What the command line asks for. */
export type Command =
  | { readonly name: 'help' }
  | {
      readonly name: 'show';
      readonly games: readonly string[];
      readonly store: string;
      readonly match: string;
      /** The version to show; `null` for the last one. */
      readonly at: number | null;
    }
  | {
      readonly name: 'compare';
      readonly games: readonly string[];
      readonly against: string;
      readonly store: string;
      readonly match: string;
    };

const WHOLE_NUMBER = /^(?:0|[1-9]\d*)$/;

/** A usage error, which names `--help`. */
function usage(message: string): Error {
  return new Error(`${message} (see --help)`);
}

/** The value of option `name`, which `command` requires. */
function required(value: string | undefined, name: string, command: string): string {
  if (value === undefined) throw usage(`${command} requires --${name}`);
  return value;
}

/** Refuses option `name`, which `command` does not take. */
function refuse(value: unknown, name: string, command: string): void {
  if (value !== undefined) throw usage(`${command} does not take --${name}`);
}

/**
 * Reads the command line.
 *
 * @param argv - The arguments, without the program name.
 * @returns What it asks for.
 * @throws When it is not a valid command line.
 */
export function parseCommand(argv: readonly string[]): Command {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        game: { type: 'string', multiple: true },
        against: { type: 'string' },
        store: { type: 'string' },
        match: { type: 'string' },
        at: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help === true) return { name: 'help' };
  const [name, ...extra] = positionals;
  if (name === undefined) throw usage('missing command: show or compare');
  if (name !== 'show' && name !== 'compare') throw usage(`unknown command "${name}"`);
  if (extra.length > 0) throw usage(`unexpected argument "${extra.join(' ')}"`);
  const games = values.game ?? [];
  if (games.length === 0) throw usage(`${name} requires --game`);
  const store = required(values.store, 'store', name);
  const match = required(values.match, 'match', name);
  if (name === 'compare') {
    refuse(values.at, 'at', name);
    return { name, games, against: required(values.against, 'against', name), store, match };
  }
  refuse(values.against, 'against', name);
  if (values.at !== undefined && !WHOLE_NUMBER.test(values.at)) {
    throw usage(`--at must be a whole number, not "${values.at}"`);
  }
  return { name, games, store, match, at: values.at === undefined ? null : Number(values.at) };
}
