# Boardwarden poker example

A simplified five-card showdown poker for 2 to 6 seats, written as a Boardwarden game. It shows hidden information done right: each seat sees its own hand, only the number of cards of the others, and the hands of the seats still in play only once the showdown has happened.

This package is private and is never published. It has no server and no interface: it is the game definition and its tests.

## Rules

- 2 to 6 seats, one shuffled 52-card deck (shuffled with the core's seeded `shuffle`), five closed cards per seat.
- Each seat starts with 10 chips and pays a 1-chip ante.
- One betting round, in seat order from seat 0:
  - `check` when there is nothing to call;
  - `bet` of a fixed 1 chip, once per round: after a bet, the other seats can only `call` or `fold`;
  - `call` pays the 1 chip; `fold` leaves the hand.
- The round ends when every seat still in play has matched the bet. The hands are then compared, and the best takes the pot. A tie shares the pot; an odd chip stays with the first winner in seat order.
- If all seats but one fold, that seat takes the pot with no showdown.
- A game is a single hand. The result puts the winners of the hand first: tied winners share a rank, even when the pot cannot be split evenly. Behind them, the other seats are ranked by final chips, and seats with equal chips share a rank.

Hand ranking, weakest first: high card, pair, two pair, three of a kind, straight (A-2-3-4-5 is the lowest straight), flush, full house, four of a kind, straight flush. Ties inside a category are broken by the ranks that make the hand, then by the kickers. Suits never break a tie.

## What is simplified

- No draw: nobody exchanges cards.
- No all-in and no side pot: a seat always has enough chips for the ante, one bet and one call.
- A single raise: only one `bet` per round, no re-raise.
- A single hand per game, no dealer button, no blinds.
- A seat can fold only when it faces a bet; with nothing to call it checks or bets.

## What is where

- `src/hands.ts`: cards, the deck and `rankHand`, a pure function whose `score` orders any two hands.
- `src/game.ts`: the game, built with `defineGame`. `viewFor` is the only thing a client sees; `scramble` lets the core's verification kit check that nothing hidden leaks.
- `test/`: a table of hands per category and tie-break, the rules, and a leak test that plays bot matches (`randomAction`) and checks, at every step and for every seat, that no hidden card appears in a view.

## Run the tests

From the repository root:

```sh
npx vitest run examples/poker
```
