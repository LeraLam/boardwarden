import type { Expectation, Outcome, Seat, Viewer } from '@boardwarden/core';

/** Version of the wire protocol, sent in `welcome`. */
export const PROTOCOL_VERSION = 1;

/** A message a client sends to the server. */
export type ClientMessage =
  | {
      /** Joins a room: the first message of every connection. */
      readonly type: 'hello';
      /** The room id (22 base64url characters). */
      readonly room: string;
      /** The seat token, to take a seat back. */
      readonly token?: string;
      /** Asks to watch instead of play. */
      readonly spectator?: true;
      /** Version of the last `state` already received, to resume the history. */
      readonly since?: number;
    }
  | {
      /** Plays an action. */
      readonly type: 'action';
      /** The version of the state the action was chosen on. */
      readonly version: number;
      /** The action, checked by the game. */
      readonly action: unknown;
    }
  | {
      /** Undoes the last action of the seat. */
      readonly type: 'undo';
      /** The version of the state the undo was asked on. */
      readonly version: number;
    }
  | {
      /** Sets or proposes the options of the next match. */
      readonly type: 'options';
      /** The options, checked by the game. */
      readonly options: unknown;
    }
  | {
      /** Accepts the proposal with that number. */
      readonly type: 'accept';
      /** The proposal number. */
      readonly n: number;
    }
  | {
      /** Starts the match from the lobby. */
      readonly type: 'start';
    }
  | {
      /** Asks for a new match with the same seats. */
      readonly type: 'rematch';
    }
  | {
      /** Leaves the room for good. */
      readonly type: 'leave';
    }
  | {
      /**
       * Asks for a page of the history. One at a time: another `history` sent before the answer
       * (or before the history that a `hello` with `since` asked for) gets `unavailable`.
       */
      readonly type: 'history';
      /**
       * The page holds the entries after this version: the version of the last `state` already
       * received, or the `next` of the previous page.
       */
      readonly from: number;
    };

/** Why a match was stopped before its natural end. */
export type StopReason =
  'left' | 'expired' | 'admin' | 'game_version_unavailable' | 'journal_unreadable' | 'default_loop';

/** How a match ended: with a result of the game, or stopped by the runtime. */
export type EndOutcome =
  | Extract<
      Outcome,
      {
        // TypeDoc takes the comment of `status` from this type literal.
        /** The match has ended by the game's result. */
        readonly status: 'over';
      }
    >
  | {
      /** The match was stopped by the runtime. */
      readonly status: 'stopped';
      /** Why it was stopped. */
      readonly reason: StopReason;
    };

/** What every connection of a room knows about the room itself. */
export interface RoomView {
  /** Where the room is: before, during or after a match. */
  readonly phase: 'lobby' | 'playing' | 'over';
  /** Who receives this view. */
  readonly you: Viewer;
  /** The seat that may start and configure the match. */
  readonly host: Seat;
  /** One entry per seat. */
  readonly seats: readonly {
    /** Whether a connection holds the seat now. */
    readonly connected: boolean;
    /** Whether the seat left the room for good. */
    readonly left: boolean;
  }[];
  /** How many spectators are connected. */
  readonly spectators: number;
  /** Who sets the options: the host alone, or proposals that every seat accepts. */
  readonly optionsBy: 'host' | 'proposal';
  /** The fewest seats the game allows. */
  readonly minSeats: number;
  /** The most seats the game allows. */
  readonly maxSeats: number;
  /** The options of the next match. */
  readonly options: unknown;
  /** The pending proposal, if any. */
  readonly proposal: {
    /** The proposal number. */
    readonly n: number;
    /** The proposed options. */
    readonly options: unknown;
    /** The seat that proposed them. */
    readonly by: Seat;
    /** The seats that accepted. */
    readonly accepted: readonly Seat[];
  } | null;
  /** The number of the current match, from 1. */
  readonly matchNo: number;
  /** The seats that asked for a rematch. */
  readonly rematch: readonly Seat[];
  /** How the last match ended, once it has. */
  readonly ending: EndOutcome | null;
}

/** The codes of the errors a client can receive. */
export type ProtocolErrorCode =
  | 'bad_message'
  | 'not_joined'
  | 'already_joined'
  | 'room_not_found'
  | 'room_full'
  | 'bad_token'
  | 'seat_left'
  | 'no_spectators'
  | 'not_lobby'
  | 'not_playing'
  | 'not_host'
  | 'invalid_options'
  | 'unknown_proposal'
  | 'not_enough_seats'
  | 'no_rematch'
  | 'stale_version'
  | 'not_awaited'
  | 'illegal_action'
  | 'nothing_to_undo'
  | 'game_over'
  | 'unavailable'
  | 'stopping';

/** A message the server sends to a client. */
export type ServerMessage<V = unknown, A = unknown> =
  | {
      /** Answers `hello`. */
      readonly type: 'welcome';
      /** The protocol version the server speaks. */
      readonly protocol: typeof PROTOCOL_VERSION;
      /** The seat given, or `'spectator'`. */
      readonly seat: Viewer;
      /** The seat token, to keep: sent only when a seat is taken. */
      readonly token?: string;
    }
  | {
      /** The state of the room. */
      readonly type: 'room';
      /** The room, as this connection sees it. */
      readonly room: RoomView;
    }
  | {
      /** The state of the match, as this viewer sees it. */
      readonly type: 'state';
      /** The version of the state. */
      readonly version: number;
      /** The view of the viewer. */
      readonly view: V;
      /** What the game waits for. */
      readonly awaiting: readonly Expectation[];
      /** The legal actions of this seat; empty for a spectator. */
      readonly legal: readonly A[];
      /** Whether this seat can undo its last action. */
      readonly canUndo: boolean;
      /** The outcome of the match so far. */
      readonly result: Outcome;
    }
  | {
      /** A refusal, with a fixed text from `ERROR_TEXT`. */
      readonly type: 'error';
      /** The code of the error. */
      readonly code: ProtocolErrorCode;
      /** The fixed sentence of that code. */
      readonly message: string;
    }
  | {
      /** A page of the history. */
      readonly type: 'history';
      /** The views of the page, in order. */
      readonly entries: readonly {
        /** The version of the `state` that showed this view. */
        readonly version: number;
        /** The view. */
        readonly view: V;
      }[];
      /** The version to ask for the next page, or `null` on the last one. */
      readonly next: number | null;
    }
  | {
      /** Reserved: never sent in protocol version 1. */
      readonly type: 'diff';
      /** The version the patch applies to. */
      readonly from: number;
      /** The version the patch leads to. */
      readonly version: number;
      /** The patch. */
      readonly patch: unknown;
    };

/** One fixed English sentence per error code, saying what to do. */
export const ERROR_TEXT: Readonly<Record<ProtocolErrorCode, string>> = {
  bad_message: 'The message is not valid. Send a message the protocol defines.',
  not_joined: 'You have not joined a room. Send hello first.',
  already_joined: 'You have already joined a room. Open a new connection to join another.',
  room_not_found: 'This room does not exist. Check the room id.',
  room_full: 'Every seat is taken. Join as a spectator or try another room.',
  bad_token: 'The seat token is not valid. Join without a token to take a free seat.',
  seat_left: 'This seat was left for good. Join without a token to take a free seat.',
  no_spectators: 'This room does not accept spectators.',
  not_lobby: 'The match has already started. Wait for it to end.',
  not_playing: 'No match is being played. Wait for it to start.',
  not_host: 'Only the host can do this. Ask the host.',
  invalid_options: 'The options are not valid for this game. Send valid options.',
  unknown_proposal: 'This proposal is not the current one. Look at the latest room state.',
  not_enough_seats: 'There are not enough seats taken to start. Wait for more players.',
  no_rematch: 'A rematch is not possible. Create a new room.',
  stale_version:
    'The state has changed since you chose. Look at the latest state and choose again.',
  not_awaited: 'It is not your turn to play. Wait for the game to ask you.',
  illegal_action: 'This action is not legal. Choose one of the legal actions.',
  nothing_to_undo: 'There is nothing you can undo. Play on.',
  game_over: 'The match is over. Ask for a rematch.',
  unavailable: 'The server cannot do this now. Try again later.',
  stopping: 'The server is restarting. Reconnect, then send the message again.',
};

/** Why the server closes a connection. */
export type CloseReason =
  | 'hello_timeout'
  | 'too_large'
  | 'rate_limited'
  | 'refused'
  | 'replaced'
  | 'room_closed'
  | 'server_stopping';
