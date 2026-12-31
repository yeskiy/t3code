/* oxlint-disable t3code/no-mock-soup-in-tests -- the native socket module exists only on a phone. */
import { afterEach, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Socket from "effect/socket/Socket";
import { vi } from "vite-plus/test";

const cancelConnecting = vi.hoisted(() => vi.fn());
vi.mock("expo", () => ({ requireOptionalNativeModule: () => ({ cancelConnecting }) }));

import * as NativeWebSocket from "../../native/nativeWebSocket";

afterEach(() => vi.unstubAllGlobals());

const closeWhileConnecting = (fields: { readonly _socketId?: number }) =>
  Effect.gen(function* () {
    const close = vi.fn();
    vi.stubGlobal(
      "WebSocket",
      class {
        readyState = 0;
        close = close;
        constructor() {
          Object.assign(this, fields);
        }
      },
    );
    const open = yield* Socket.WebSocketConstructor;
    open("wss://pc.example/ws").close(1000, "done");
    expect(close).toHaveBeenCalledWith(1000, "done");
  }).pipe(Effect.provide(NativeWebSocket.layer));

it.effect("a connecting hub socket closes without a call to the native module", () =>
  Effect.gen(function* () {
    yield* closeWhileConnecting({});
    expect(cancelConnecting).not.toHaveBeenCalled();
    yield* closeWhileConnecting({ _socketId: 7 });
    expect(cancelConnecting).toHaveBeenCalledWith(7);
  }),
);
