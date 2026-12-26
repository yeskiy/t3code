import { EncryptedHubClient, type HubSocket } from "@t3tools/fork-hub-transport/client";
import { generateIdentity } from "@t3tools/fork-hub-transport/secure";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { expect, it } from "@effect/vitest";
import { afterEach, beforeEach, vi } from "vite-plus/test";

import { fixture } from "../../../../../packages/fork-hub-transport/test/pc.testkit.ts";
import { createHubFetch } from "./hubFetch";
import { createHubGateway } from "./createHubGateway";
import { hubBridge } from "./hubBridge";
import { createPhoneKey } from "./createPhoneKey";

type Pc = Awaited<ReturnType<typeof fixture>>;
type Listener = (event: { readonly data: unknown }) => void;

const CODE = "one-time-code-1";
const logged: string[] = [];

beforeEach(() => {
  logged.length = 0;
  (["log", "info", "warn", "error", "debug", "trace"] as const).forEach((method) =>
    vi.spyOn(console, method).mockImplementation((...values) => void logged.push(values.join(" "))),
  );
});
afterEach(() => vi.restoreAllMocks());

const memoryStore = () => {
  const saved = new Map<string, string>();
  return {
    saved,
    getItemAsync: async (name: string) => saved.get(name) ?? null,
    setItemAsync: async (name: string, value: string) => void saved.set(name, value),
  };
};

/** A socket whose hub changes one bit of each message to the phone while `attack.on` is set. */
function hackedSocket(url: string, attack: { on: boolean }): HubSocket {
  const socket = new WebSocket(url);
  const flip = (data: unknown) => {
    if (!attack.on || !(data instanceof ArrayBuffer)) return data;
    const bytes = new Uint8Array(data.slice());
    bytes[bytes.length - 20]! ^= 1;
    return bytes.buffer;
  };
  const listen = socket.addEventListener.bind(socket) as (type: string, on: Listener) => void;
  return Object.assign(socket, {
    addEventListener: (type: string, listener: Listener) =>
      listen(type, type === "message" ? ({ data }) => listener({ data: flip(data) }) : listener),
  }) as unknown as HubSocket;
}

/** The hub code of the app without the native modules. */
function phoneApp(pc: Pc, store = memoryStore(), session: string | null = pc.hub.session) {
  const phoneKey = createPhoneKey(store);
  const attack = { on: false };
  const transport = new EncryptedHubClient({
    session: async () => session,
    identity: phoneKey,
    socketFactory: (url) => hackedSocket(url, attack),
  });
  const states: string[] = [];
  const nativeFetch = vi.fn(async () => new Response("native"));
  const gateway = createHubGateway({
    transport,
    hubUrl: pc.hub.url,
    prepare: async () => void (await phoneKey()),
    onState: (state) => void states.push(state),
    bridge: { open: async () => {}, close: () => {} },
  });
  const connect = (address = pc.address) => Effect.exit(gateway.prepare(address));
  return {
    attack,
    transport,
    states,
    nativeFetch,
    gateway,
    connect,
    store,
    fetch: createHubFetch(transport, nativeFetch),
  };
}

const textOf = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isFailure(exit)
    ? `${Cause.pretty(exit.cause)} ${JSON.stringify(Cause.squash(exit.cause))}`
    : "";

const expectNoSecret = (pc: Pc, app: ReturnType<typeof phoneApp>, texts: string[] = []) => {
  const all = [...logged, ...texts].join("\n");
  [pc.hub.session, pc.hub.route, pc.address.peerId, CODE, ...app.store.saved.values()].forEach(
    (secret) => expect(all.includes(secret)).toBe(false),
  );
};

const wait = <A>(run: () => Promise<A>) => Effect.promise(run);

const withPc = <E>(
  options: Parameters<typeof fixture>[0],
  test: (pc: Pc) => Effect.fn.Return<void, E>,
) =>
  Effect.acquireUseRelease(
    wait(() => fixture(options)),
    (pc) => Effect.gen(() => test(pc)),
    (pc) => wait(() => pc[Symbol.asyncDispose]()),
  );

it.live("sends nothing to a PC with another key, so the code stays unused", () =>
  withPc({}, function* (pc) {
    const app = phoneApp(pc);
    const { peerId } = yield* wait(() => generateIdentity());
    const exit = yield* app.connect({ ...pc.address, peerId });
    expect(textOf(exit)).toContain("This PC has a different key");
    yield* wait(() =>
      expect(
        app.fetch(`${pc.base}/oauth/token`, { method: "POST", body: `code=${CODE}` }),
      ).rejects.toMatchObject({ failure: "wrong-pc" }),
    );
    expect(pc.local.requests).toEqual([]);
    expect(app.nativeFetch).not.toHaveBeenCalled();
    expectNoSecret(pc, app, [textOf(exit)]);
  }),
);

it.live("closes the channel when the hub changes a message, and gives none of its data", () =>
  withPc({}, function* (pc) {
    const app = phoneApp(pc);
    expect(Exit.isSuccess(yield* app.connect())).toBe(true);
    expect(yield* wait(() => app.fetch(`${pc.base}/a`).then((answer) => answer.json()))).toEqual({
      size: 0,
      first: null,
    });
    app.attack.on = true;
    yield* wait(() =>
      expect(app.fetch(`${pc.base}/b`).then((answer) => answer.text())).rejects.toThrow(),
    );
    app.attack.on = false;
    expect((yield* wait(() => app.fetch(`${pc.base}/c`))).status).toBe(200);
    expectNoSecret(pc, app);
  }),
);

it.live("keeps the key of the phone after a restart, and a PC refuses another phone", () => {
  const known = { phone: "" };
  const admit = ({ phone }: { readonly phone: string }) => {
    known.phone ||= phone;
    return phone === known.phone ? 200 : 403;
  };
  return withPc({ admit }, function* (pc) {
    const first = phoneApp(pc);
    yield* first.connect();
    expect((yield* wait(() => first.fetch(`${pc.base}/a`))).status).toBe(200);
    first.transport.dispose();
    const restarted = phoneApp(pc, first.store);
    yield* restarted.connect();
    expect((yield* wait(() => restarted.fetch(`${pc.base}/a`))).status).toBe(200);
    const other = phoneApp(pc);
    yield* other.connect();
    const refused = yield* wait(() => other.fetch(`${pc.base}/a`));
    expect(refused.status).toBe(403);
    expect(yield* wait(() => refused.json())).toEqual({ code: "hub_phone_unknown" });
    restarted.transport.dispose();
    other.transport.dispose();
  });
});

it.live("refuses another hub and a missing session without a request", () =>
  withPc({}, function* (pc) {
    const app = phoneApp(pc);
    const foreign = yield* app.connect({ ...pc.address, hubUrl: "https://other.example" });
    expect(textOf(foreign)).toContain("The hub refused this connection");
    const signedOut = phoneApp(pc, memoryStore(), null);
    const exit = yield* signedOut.connect();
    expect(textOf(exit)).toContain("Sign in to the hub again");
    expect(signedOut.states).toEqual(["sign-in"]);
    expect(pc.local.requests).toEqual([]);
    expectNoSecret(pc, app, [textOf(foreign), textOf(exit)]);
  }),
);

it("gives native code no route", () => {
  const url = `https://${"0123456789abcdef".repeat(2)}.t3-hub.invalid/api/assets/a.png?sig=1`;
  expect(hubBridge.nativeUrl(url)).toBe("https://t3-hub.invalid/api/assets/a.png?sig=1");
  expect(hubBridge.nativeUrl("http://192.168.1.5:3773/a")).toBe("http://192.168.1.5:3773/a");
});

it.live("never gives a request for a PC to the native network", () =>
  withPc({}, function* (pc) {
    const app = phoneApp(pc);
    const headers = { authorization: "Bearer t3-token", dpop: "proof" };
    // The PC is not registered yet.
    yield* wait(() => expect(app.fetch(`${pc.base}/a`, { headers })).rejects.toThrow("not paired"));
    yield* app.connect();
    expect((yield* wait(() => app.fetch(`${pc.base}/redirect`, { headers }))).status).toBe(302);
    yield* app.gateway.disconnect(pc.address);
    yield* wait(() => app.fetch(`${pc.base}/a`, { headers }));
    expect(pc.local.requests.map(({ url }) => url)).toEqual(["/redirect", "/a"]);
    expect(app.nativeFetch).not.toHaveBeenCalled();
    expectNoSecret(pc, app);
    app.transport.dispose();
  }),
);
