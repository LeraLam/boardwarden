import { defineGame, seedRng, shuffle, type Seat } from '@boardwarden/core';
import { createDeck, rankHand, type Card } from './hands.js';

/** Chips each seat starts with, before the ante. */
const STARTING_CHIPS = 10;
/** The ante every seat pays into the pot at the start. */
const ANTE = 1;
/** The fixed size of a bet, and so of a call. */
const BET = 1;
/** Cards in a hand. */
const HAND_SIZE = 5;

/** How a hand ended: who took the pot, whether hands were compared, and how much was won. */
export interface Settlement {
  /** The seats that share the pot, in seat order. */
  readonly winners: readonly Seat[];
  /** `true` if the hands were compared; `false` if everyone but one folded. */
  readonly showdown: boolean;
  /** The pot that was paid out. */
  readonly pot: number;
}

/**
 * The state of a hand. It holds every hand: only {@link View} is safe to show.
 * The cards left in the deck are not kept, since nothing is drawn after the deal.
 */
export interface State {
  /** The number of seats. */
  readonly seats: number;
  /** The five cards of each seat. Hidden until the showdown. */
  readonly hands: readonly (readonly Card[])[];
  /** The chips each seat still holds. */
  readonly chips: readonly number[];
  /** What each seat has put in this betting round (0 or 1). */
  readonly bets: readonly number[];
  /** Whether each seat has folded. */
  readonly folded: readonly boolean[];
  /** The chips in the pot (antes and bets); `0` once it is paid out. */
  readonly pot: number;
  /** What a seat must have put in to stay in: `0` while nobody has bet, `1` after a bet. */
  readonly current: number;
  /** The seats that still have to act, in the order they play. Empty once the round is closed. */
  readonly pending: readonly Seat[];
  /** How the hand ended, or `null` while it is being played. */
  readonly settled: Settlement | null;
}

/** What a seat can do: check (nothing to call), bet 1, call a bet, or fold. */
export interface Action {
  /** The kind of action. */
  readonly type: 'check' | 'bet' | 'call' | 'fold';
}

/** What a viewer knows about one seat. */
export interface PlayerView {
  /** The seat. */
  readonly seat: Seat;
  /** How many cards it holds (always 5; the cards themselves are not shown). */
  readonly cards: number;
  /** What it has put in this betting round. */
  readonly bet: number;
  /** The chips it holds. */
  readonly chips: number;
  /** Whether it has folded. */
  readonly folded: boolean;
  /** Its hand, only once the showdown has revealed it; otherwise `null`. */
  readonly shown: readonly Card[] | null;
}

/** What a viewer is allowed to see of a hand. */
export interface View {
  /** The viewer's own hand, or `null` for a spectator. */
  readonly hand: readonly Card[] | null;
  /** Every seat, as seen by the viewer. */
  readonly players: readonly PlayerView[];
  /** The chips in the pot. */
  readonly pot: number;
  /** What a seat must have put in to stay in the round. */
  readonly current: number;
  /** The seat that must act, or `null` once the hand is over. */
  readonly toAct: Seat | null;
  /** The seats that took the pot, or `null` while the hand is played. */
  readonly winners: readonly Seat[] | null;
}

/** Whether the hands of the seats still in play are open: the hand ended with a showdown. */
const isShowdown = (state: State): boolean => state.settled?.showdown === true;

/** Whether `seat`'s hand is open to everybody. */
const isRevealed = (state: State, seat: Seat): boolean =>
  isShowdown(state) && state.folded[seat] === false;

/** The seats after `seat`, going round the table, that have not folded. */
function othersInPlay(state: { seats: number; folded: readonly boolean[] }, seat: Seat): Seat[] {
  const out: Seat[] = [];
  for (let i = 1; i < state.seats; i++) {
    const other = (seat + i) % state.seats;
    if (state.folded[other] === false) out.push(other);
  }
  return out;
}

/** Pays the pot: to the best hand at a showdown, or to the last seat in play. */
function settle(state: State, showdown: boolean): State {
  const inPlay = state.folded.flatMap((folded, seat) => (folded ? [] : [seat]));
  let winners = inPlay;
  if (showdown) {
    const scores = inPlay.map((seat) => rankHand(state.hands[seat] ?? []).score);
    const best = Math.max(...scores);
    winners = inPlay.filter((_, index) => scores[index] === best);
  }
  // An odd chip stays with the first winner in seat order.
  const share = Math.floor(state.pot / winners.length);
  const rest = state.pot - share * winners.length;
  const chips = state.chips.map(
    (held, seat) => held + (winners.includes(seat) ? share : 0) + (seat === winners[0] ? rest : 0),
  );
  return {
    ...state,
    chips,
    pot: 0,
    pending: [],
    settled: { winners, showdown, pot: state.pot },
  };
}

/**
 * The final ranking: the winners of the hand share the first rank, whatever the odd chip of an
 * uneven split did to their chips; behind them, the other seats grouped by final chips, richest first.
 */
function rankingOf(chips: readonly number[], winners: readonly Seat[]): Seat[][] {
  const behind = chips.flatMap((_, seat) => (winners.includes(seat) ? [] : [seat]));
  const levels = [...new Set(behind.map((seat) => chips[seat] ?? 0))].sort((a, b) => b - a);
  return [[...winners], ...levels.map((level) => behind.filter((seat) => chips[seat] === level))];
}

/**
 * Five-card showdown poker, 2 to 6 seats, a single hand.
 *
 * Every seat pays a 1-chip ante from its 10 chips and gets five closed cards.
 * One betting round follows, in seat order from seat 0: `check` when there is
 * nothing to call, `bet` of exactly 1 (once per round), `call`, `fold`. When
 * every seat still in play has matched the bet, the hands are compared; if all
 * but one seat folds, that seat takes the pot with no showdown.
 */
export const game = defineGame<State, Action, View>({
  name: 'five-card-showdown-poker',
  version: '1.0.0',
  seats: { min: 2, max: 6 },
  setup: ({ seed, seats }) => {
    const [deck] = shuffle(seedRng(seed), createDeck());
    return {
      seats,
      hands: Array.from({ length: seats }, (_, seat) =>
        deck.slice(seat * HAND_SIZE, (seat + 1) * HAND_SIZE),
      ),
      chips: Array.from({ length: seats }, () => STARTING_CHIPS - ANTE),
      bets: Array.from({ length: seats }, () => 0),
      folded: Array.from({ length: seats }, () => false),
      pot: seats * ANTE,
      current: 0,
      pending: Array.from({ length: seats }, (_, seat) => seat),
      settled: null,
    };
  },
  awaiting: (state) => {
    const [seat] = state.pending;
    return seat === undefined ? [] : [{ seat, kind: 'act' }];
  },
  legalActions: (state, seat) => {
    if (state.pending[0] !== seat) return [];
    return state.current === 0
      ? [{ type: 'check' }, { type: 'bet' }]
      : [{ type: 'call' }, { type: 'fold' }];
  },
  apply: (state, seat, action) => {
    const pays = action.type === 'bet' || action.type === 'call';
    const bets = state.bets.map((put, other) => (other === seat && pays ? put + BET : put));
    const chips = state.chips.map((held, other) => (other === seat && pays ? held - BET : held));
    const folded = state.folded.map(
      (out, other) => out || (other === seat && action.type === 'fold'),
    );
    const pot = state.pot + (pays ? BET : 0);
    const current = action.type === 'bet' ? BET : state.current;
    const pending = action.type === 'bet' ? othersInPlay(state, seat) : state.pending.slice(1);
    const next: State = { ...state, bets, chips, folded, pot, current, pending };
    if (folded.filter((out) => !out).length === 1) return settle(next, false);
    return pending.length === 0 ? settle(next, true) : next;
  },
  defaultAction: (state) => (state.current === 0 ? { type: 'check' } : { type: 'fold' }),
  viewFor: (state, viewer) => ({
    hand: viewer === 'spectator' ? null : (state.hands[viewer] ?? null),
    players: state.hands.map((hand, seat) => ({
      seat,
      cards: hand.length,
      bet: state.bets[seat] ?? 0,
      chips: state.chips[seat] ?? 0,
      folded: state.folded[seat] ?? false,
      shown: isRevealed(state, seat) ? hand : null,
    })),
    pot: state.pot,
    current: state.current,
    toAct: state.pending[0] ?? null,
    winners: state.settled?.winners ?? null,
  }),
  result: (state) =>
    state.settled === null
      ? { status: 'playing' }
      : {
          status: 'over',
          ranking: rankingOf(state.chips, state.settled.winners),
          reason: state.settled.showdown ? 'showdown' : 'fold',
        },
  scramble: (state, viewer, seed) => {
    // What the viewer cannot see: every hand that is neither its own nor revealed. They are
    // redealt from the cards the viewer does not know (the hidden hands and the unused deck).
    const known = new Set<string>();
    const keyOf = (card: Card): string => `${String(card.rank)}${card.suit}`;
    const open = state.hands.map((hand, seat) => seat === viewer || isRevealed(state, seat));
    state.hands.forEach((hand, seat) => {
      if (open[seat] === true) for (const card of hand) known.add(keyOf(card));
    });
    const [pool] = shuffle(
      seedRng(seed),
      createDeck().filter((card) => !known.has(keyOf(card))),
    );
    let used = 0;
    const hands = state.hands.map((hand, seat) => {
      if (open[seat] === true) return hand;
      const redealt = pool.slice(used, used + hand.length);
      used += hand.length;
      return redealt;
    });
    return { ...state, hands };
  },
});
