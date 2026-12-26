import { assert, describe, it } from "@effect/vitest";
import { AuthStandardClientScopes } from "@t3tools/contracts/auth";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import {
  addPc,
  hubMissing,
  startHub,
} from "../../../../../packages/fork-hub-transport/test/hub.testkit.ts";
import {
  awaitStatus,
  makePhone,
  ownerSession,
  pairPhone,
  startHubService,
  startServer,
} from "./hub.testkit.ts";

const SESSION = "/api/auth/session";

const realHub = (port?: number, home?: string) =>
  Effect.acquireRelease(
    Effect.promise(() => startHub(port, home)),
    (hub) => Effect.promise(() => hub.close()),
  );

const startPc = Effect.fnUntraced(function* (hubUrl: string, secret: string) {
  const server = yield* startServer();
  const hub = yield* startHubService(server);
  yield* hub.update({ hubUrl, enabled: true, secret: Redacted.make(secret) });
  const ready = awaitStatus(hub, ({ phase }) => phase === "connected");
  return { server, hub, ready };
});
type Pc = Effect.Success<ReturnType<typeof startPc>>;

const addPhone = Effect.fnUntraced(function* (pc: Pc, hubSession: string) {
  yield* pc.ready;
  const phone = yield* makePhone(hubSession);
  const owner = yield* ownerSession(pc.server, AuthStandardClientScopes);
  const { access_token: token } = yield* pairPhone(phone, (yield* pc.hub.pair(owner)).url);
  const socket = yield* phone.connect(token);
  return { read: phone.send("GET", SESSION, { token }), socket };
});

describe.skipIf(hubMissing !== null)(`the real hub${hubMissing ? ` (${hubMissing})` : ""}`, () => {
  it.live("serves two phones on each of two PCs at the same time", () =>
    Effect.gen(function* () {
      const first = yield* realHub();
      yield* Effect.promise(first.stop);
      const secret = yield* Effect.promise(() => addPc(first.folder, "laptop"));
      const hub = yield* realHub(0, first.folder);
      const pcs = yield* Effect.all([startPc(hub.url, hub.secret), startPc(hub.url, secret)]);
      const phones = yield* Effect.forEach([...pcs, ...pcs], (pc) => addPhone(pc, hub.session), {
        concurrency: "unbounded",
      });
      const answers = yield* Effect.forEach(phones, ({ read }) => read, {
        concurrency: "unbounded",
      });
      assert.deepEqual(
        answers.map(({ status, body }) => [status, body.authenticated]),
        phones.map(() => [200, true]),
      );
    }).pipe(Effect.scoped),
  );

  it.live("waits after a refused secret, and connects again after a hub restart", () =>
    Effect.gen(function* () {
      const hub = yield* realHub();
      const wrong = hub.secret.slice(0, -1) + (hub.secret.endsWith("0") ? "1" : "0");
      const refused = yield* startPc(hub.url, wrong);
      yield* awaitStatus(
        refused.hub,
        ({ phase, problem }) => phase === "waiting" && problem === "refused",
      );
      yield* refused.hub.forget;

      const pc = yield* startPc(hub.url, hub.secret);
      const phone = yield* addPhone(pc, hub.session);
      yield* Effect.promise(hub.stop);
      yield* awaitStatus(
        pc.hub,
        ({ phase, problem }) => phase === "waiting" && problem === "unreachable",
      );
      yield* Effect.promise(() => phone.socket.closed);
      yield* realHub(Number(new URL(hub.url).port), hub.folder);
      yield* pc.ready;
      assert.equal((yield* phone.read).status, 200);
    }).pipe(Effect.scoped),
  );
});
