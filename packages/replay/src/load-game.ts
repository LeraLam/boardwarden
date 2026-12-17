import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { defineGame, type GameDefinition, type JournalHeader } from '@boardwarden/core';

/** A game definition loaded from a module: its types are not known. */
export type AnyGame = GameDefinition<unknown, unknown, unknown, unknown>;

/** The message of `error`, whatever was thrown. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Loads the game definition of a module: its `default` export, or else its `game` export, checked
 * with `defineGame`.
 *
 * @param module - The path of the module, relative to `cwd`; never resolved as a package name.
 * @param cwd - The folder the path is relative to.
 * @returns The definition.
 * @throws When the module cannot be loaded, exports neither, or its definition is not valid.
 */
export async function loadGame(module: string, cwd: string): Promise<AnyGame> {
  let exports: Record<string, unknown>;
  try {
    exports = (await import(pathToFileURL(resolve(cwd, module)).href)) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`cannot load the game module ${module}: ${messageOf(error)}`, {
      cause: error,
    });
  }
  const definition = exports.default ?? exports.game;
  if (definition === undefined) {
    throw new Error(`the module ${module} exports no game definition as "default" or "game"`);
  }
  try {
    return defineGame(definition as AnyGame);
  } catch (error) {
    throw new Error(`the module ${module} exports an invalid game: ${messageOf(error)}`, {
      cause: error,
    });
  }
}

/**
 * The definition that recorded a journal: the one whose `version` is the `gameVersion` of its
 * header, since a journal is replayed only with the rules that recorded it.
 *
 * @param games - The definitions to choose from.
 * @param header - The header of the journal.
 * @returns The definition.
 * @throws When none has that version.
 */
export function definitionFor(games: readonly AnyGame[], header: JournalHeader<unknown>): AnyGame {
  const found = games.find((game) => game.version === header.gameVersion);
  if (found === undefined) {
    const versions = games.map((game) => game.version).join(', ');
    throw new Error(
      `no --game module defines "${header.game}" version ${header.gameVersion} (given: ${versions})`,
    );
  }
  return found;
}
