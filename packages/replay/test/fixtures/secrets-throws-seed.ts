import { defineGame } from '@boardwarden/core';
import {
  secrets,
  type SecretsAction,
  type SecretsState,
  type SecretsView,
} from '../../../server/test/fixtures/secrets.js';

/** `secrets`, same name and version, whose `viewFor` throws an error that names the seed. */
export default defineGame<SecretsState & { readonly seed?: string }, SecretsAction, SecretsView>({
  ...secrets,
  setup: (context) => ({ ...secrets.setup(context), seed: context.seed }),
  viewFor: (state) => {
    throw new Error(`no view\nfor the match of seed ${state.seed ?? ''}`);
  },
});
