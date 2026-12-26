import { SpeechSynthesisError } from "@t3tools/contracts/readAloud";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { RemoteEnvironmentAuthFetchError } from "../../rpc/http.ts";
import { guardHubRequest } from "./hubHttp.ts";

const ROUTE = "0123456789abcdef".repeat(2);
const URL = `https://${ROUTE}.t3-hub.invalid/api/voice/synthesis/local`;

const guarded = (cause: unknown) =>
  Effect.flip(
    Effect.fail(new RemoteEnvironmentAuthFetchError({ message: `Failed ${URL}`, cause })).pipe(
      guardHubRequest(URL),
    ),
  );

it.effect("keeps the reason that the PC gave, without the address", () =>
  Effect.gen(function* () {
    const reason = new SpeechSynthesisError({ provider: "local", reason: "missing-model" });
    const error = yield* guarded(reason);
    expect(error).toMatchObject({ cause: reason, message: reason.message });
    expect(error.message).not.toContain(ROUTE);
  }),
);

it.effect("hides each other cause, and one that names the route", () =>
  Effect.gen(function* () {
    const named = Object.assign(new Error(`failed at ${URL}`), { _tag: "Named" });
    const errors = yield* Effect.all([guarded(new Error("socket")), guarded(named)]);
    errors.forEach((error) => {
      expect(error.message).toBe("This PC did not answer through the hub.");
      expect(JSON.stringify(error)).not.toContain(ROUTE);
    });
  }),
);
