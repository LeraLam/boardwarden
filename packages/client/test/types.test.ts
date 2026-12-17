import type * as Server from '@boardwarden/server';
import { describe, expectTypeOf, it } from 'vitest';
import type {
  Client,
  ClientEvents,
  EndOutcome,
  ProtocolErrorCode,
  RoomView,
  ServerMessage,
  StopReason,
} from '../src/index.js';

// These checks are made by `tsc` (`npm run typecheck`); at run time they do nothing.
describe('the types of the client API', () => {
  it('keeps client.seat a readonly seat number or spectator', () => {
    expectTypeOf<Client['seat']>().toEqualTypeOf<number | 'spectator'>();
    expectTypeOf<Pick<Client, 'seat'>>().toEqualTypeOf<{ readonly seat: number | 'spectator' }>();
  });

  it('types the seat event as the new seat', () => {
    expectTypeOf<ClientEvents['seat']>().toEqualTypeOf<{ readonly seat: number | 'spectator' }>();
  });

  it('re-exports the protocol types of @boardwarden/server', () => {
    expectTypeOf<ServerMessage>().toEqualTypeOf<Server.ServerMessage>();
    expectTypeOf<ServerMessage<{ a: 1 }, 'x'>>().toEqualTypeOf<
      Server.ServerMessage<{ a: 1 }, 'x'>
    >();
    expectTypeOf<RoomView>().toEqualTypeOf<Server.RoomView>();
    expectTypeOf<ProtocolErrorCode>().toEqualTypeOf<Server.ProtocolErrorCode>();
    expectTypeOf<EndOutcome>().toEqualTypeOf<Server.EndOutcome>();
    expectTypeOf<StopReason>().toEqualTypeOf<Server.StopReason>();
  });
});
