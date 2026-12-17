import { defineGame } from '@boardwarden/core';
import {
  secrets,
  type SecretsAction,
  type SecretsState,
  type SecretsView,
} from '../../../server/test/fixtures/secrets.js';

/** A view of `secrets`, with seat 0's hand shown to seat 1. */
type PeekView = SecretsView & { readonly peek?: readonly string[] };

/** `secrets` at version 1.1.0, where seat 1 also sees the hand of seat 0, exported as `game`. */
export const game = defineGame<SecretsState, SecretsAction, PeekView>({
  ...secrets,
  version: '1.1.0',
  viewFor: (state, viewer) =>
    viewer === 1
      ? { ...secrets.viewFor(state, viewer), peek: state.hands[0] ?? [] }
      : secrets.viewFor(state, viewer),
});
