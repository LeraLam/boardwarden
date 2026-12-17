import type { Viewer } from '@boardwarden/core';

interface State {
  readonly hands: readonly (readonly string[])[];
  readonly table: readonly string[];
  readonly seed: string;
}

interface View {
  readonly hand: readonly string[];
  readonly opponent: { readonly hidden: number };
  readonly table: readonly string[];
}

// Your own hand in full, only the size of everyone else's, and never the seed.
export function viewFor(state: State, viewer: Viewer): View {
  const hand = viewer === 'spectator' ? [] : (state.hands[viewer] ?? []);
  const cards = state.hands.reduce((total, other) => total + other.length, 0);
  return { hand, opponent: { hidden: cards - hand.length }, table: state.table };
}
