import { defineGame } from '@boardwarden/core';
import {
  secrets,
  type SecretsAction,
  type SecretsState,
  type SecretsView,
} from '../../../server/test/fixtures/secrets.js';

/** `secrets`, same name and version, whose state also keeps the seed of the match. */
export default defineGame<SecretsState & { readonly seed?: string }, SecretsAction, SecretsView>({
  ...secrets,
  setup: (context) => ({ ...secrets.setup(context), seed: context.seed }),
});
