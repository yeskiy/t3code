import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { EncryptedHubClient } from "@t3tools/fork-hub-transport/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { startTestBroker } from "../../../../../packages/fork-hub-transport/test/broker.testkit.ts";
import { fixture } from "../../../../../packages/fork-hub-transport/test/pc.testkit.ts";
import { createHubSession } from "./createHubSession";
import { createHubSignIn } from "./createHubSignIn";
import { createHubAuth } from "./hubAuth";
import { createPhoneKey } from "./createPhoneKey";

const REDIRECT = "t3fork://hub-auth";
const EXPIRES = "2027-01-10T00:00:00Z";
const now = () => Date.parse("2026-12-11T00:00:00Z");
const logged: string[] = [];
const closing: Array<() => Promise<unknown>> = [];

beforeEach(() => {
  logged.length = 0;
  (["log", "info", "warn", "error", "debug", "trace"] as const).forEach((method) =>
    vi.spyOn(console, method).mockImplementation((...values) => void logged.push(values.join(" "))),
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(closing.splice(0).map((close) => close()));
});

const memoryStore = () => {
  const saved = new Map<string, string>();
  return {
    saved,
    getItemAsync: async (name: string) => saved.get(name) ?? null,
    setItemAsync: async (name: string, value: string) => void saved.set(name, value),
    deleteItemAsync: async (name: string) => void saved.delete(name),
  };
};

interface Answer {
  readonly status: number;
  readonly body?: string;
  readonly location?: string;
}
type Route = "/v1/auth/exchange" | "/v1/auth/renew" | "/v1/auth/start";

/** The sign-in paths of a hub, and an app that uses them. The browser returns with a code. */
async function signInApp(answers: Partial<Record<Route, Answer>> = {}) {
  const requests: Array<{ path: string; url: string; body: string; auth: string }> = [];
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = request.url!.split("?")[0]!;
      requests.push({
        path,
        url: request.url!,
        body: Buffer.concat(chunks).toString(),
        auth: request.headers.authorization ?? "",
      });
      const answer = answers[path as Route] ?? {
        status: path === "/v1/auth/start" ? 303 : 200,
        body: JSON.stringify({ session: "session-of-the-hub", expiresAt: EXPIRES }),
        location: "https://google.example/auth",
      };
      response
        .writeHead(answer.status, answer.location ? { location: answer.location } : {})
        .end(answer.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closing.push(async () => server.close());
  const hubUrl = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
  const auth = createHubAuth({
    url: hubUrl,
    fetch,
  });
  const store = memoryStore();
  const session = createHubSession({ store, renew: auth.renew, now, onState: () => {} });
  const opened: URL[] = [];
  const signIn = createHubSignIn({
    hubUrl,
    redirect: REDIRECT,
    randomBytes: (count) => new Uint8Array(NodeCrypto.randomBytes(count)),
    sha256: async (bytes) => new Uint8Array(NodeCrypto.createHash("sha256").update(bytes).digest()),
    checkStart: auth.checkStart,
    openBrowser: async (start) => {
      opened.push(new URL(start));
      return `${REDIRECT}?code=code-of-the-hub&state=${new URL(start).searchParams.get("state")}`;
    },
    exchange: auth.exchange,
    save: session.save,
    wait: async () => {},
  });
  const run = () =>
    signIn.signIn().then(
      (result) => ({ result, text: "" }),
      (error: unknown) => ({
        result: null,
        text: `${String(error)} ${(error as Error).stack} ${JSON.stringify(error)} ${String((error as Error).cause)}`,
      }),
    );
  return { url: hubUrl, requests, opened, store, session, auth, run };
}
type App = Awaited<ReturnType<typeof signInApp>>;

const exchangeOf = (app: App) =>
  JSON.parse(app.requests.find(({ path }) => path === "/v1/auth/exchange")!.body) as {
    readonly code: string;
    readonly codeVerifier: string;
  };

it("sends the challenge to the browser, and the verifier only in the exchange", async () => {
  const app = await signInApp();
  expect((await app.run()).result).toBe("signed-in");
  const { code, codeVerifier } = exchangeOf(app);
  const query = app.opened[0]!.searchParams;
  expect(code).toBe("code-of-the-hub");
  expect(codeVerifier).toMatch(/^[\w-]{43}$/);
  expect(query.get("code_challenge")).toBe(
    NodeCrypto.createHash("sha256").update(codeVerifier).digest("base64url"),
  );
  expect(query.get("state")).toMatch(/^[\w-]{22}$/);
  expect(query.get("redirect_uri")).toBe(REDIRECT);
  expect(app.opened[0]!.href).not.toContain(codeVerifier);
  expect(app.requests.filter(({ url }) => url.includes(codeVerifier))).toEqual([]);
});

it("uses a new state and a new verifier for each sign-in", async () => {
  const app = await signInApp();
  await app.run();
  await app.run();
  const values = [
    ...app.opened.map((url) => url.searchParams.get("state")),
    ...app.requests
      .filter(({ path }) => path === "/v1/auth/exchange")
      .map(({ body }) => (JSON.parse(body) as { codeVerifier: string }).codeVerifier),
  ];
  expect(new Set(values).size).toBe(4);
});

it.each([
  [400, "The hub does not answer"],
  [401, "Google sign-in failed"],
  [500, "The hub does not answer"],
  [200, "The hub does not answer"],
])("shows no secret when the exchange fails with status %i", async (status, text) => {
  const app = await signInApp({
    "/v1/auth/exchange": {
      status,
      body: JSON.stringify({
        error: "sign_in",
        session: "",
        expiresAt: EXPIRES,
        echo: "session-of-the-hub",
      }),
    },
  });
  const failed = await app.run();
  expect(failed.text).toContain(text);
  const { code, codeVerifier } = exchangeOf(app);
  const all = [...logged, failed.text].join("\n");
  [code, codeVerifier, app.opened[0]!.searchParams.get("state")!, "session-of-the-hub"].forEach(
    (secret) => expect(all.includes(secret)).toBe(false),
  );
  expect(app.store.saved.size).toBe(0);
});

it.each(["/v1/auth/exchange", "/v1/auth/renew"] as const)(
  "follows no redirect of %s",
  async (path) => {
    const other = await signInApp();
    const app = await signInApp({
      [path]: { status: 307, location: `${other.url}${path}` },
    });
    if (path === "/v1/auth/exchange") expect((await app.run()).result).toBeNull();
    else await expect(app.auth.renew("session-of-the-hub")).rejects.toThrow("does not answer");
    expect(app.requests.filter((request) => request.path === path)).toHaveLength(1);
    expect(other.requests).toEqual([]);
  },
);

it("keeps the session when something other than the hub answers 401", async () => {
  const app = await signInApp({ "/v1/auth/renew": { status: 401, body: "<html>Login</html>" } });
  await expect(app.auth.renew("s")).rejects.toMatchObject({ failure: "unreachable" });
  const hub = await signInApp({ "/v1/auth/renew": { status: 401, body: '{"error":"sign_in"}' } });
  await expect(hub.auth.renew("s")).rejects.toMatchObject({ failure: "refused" });
});

it("names a hub without Google, and a hub with too many calls, before the browser opens", async () => {
  const none = await signInApp({
    "/v1/auth/start": { status: 503, body: '{"error":"not_configured"}' },
  });
  expect((await none.run()).text).toContain("The hub has no Google sign-in yet");
  const busy = await signInApp({ "/v1/auth/start": { status: 429 } });
  expect((await busy.run()).text).toContain("too many sign-in tries");
  expect([...none.opened, ...busy.opened]).toEqual([]);
});

/** An app with a PC behind a test hub that knows only the session of the fixture. */
async function pcApp(first: string) {
  const pc = await fixture({ hub: await startTestBroker({ checksSession: true }) });
  closing.push(() => pc[Symbol.asyncDispose]());
  const store = memoryStore();
  const states: string[] = [];
  const session = createHubSession({
    store,
    renew: async () => ({ session: pc.hub.session, expiresAt: EXPIRES }),
    now,
    onState: (state) => void states.push(state),
  });
  await session.save({ session: first, expiresAt: EXPIRES });
  const sockets = vi.fn((url: string) => new WebSocket(url) as never);
  const phoneKey = createPhoneKey(store);
  const transport = new EncryptedHubClient({
    session: session.token,
    sessionRefused: session.refused,
    identity: phoneKey,
    socketFactory: sockets,
  });
  transport.register(pc.address);
  const connect = () =>
    transport.open(pc.address.route).then(
      () => "connected",
      (error: { readonly failure: string }) => error.failure,
    );
  return { pc, session, states, sockets, connect, transport };
}

it("ends the retries after the hub refused the session, and opens no more sockets", async () => {
  const app = await pcApp("refused-session");
  expect(await app.connect()).toBe("sign-in");
  expect(app.states.at(-1)).toBe("signed-out");
  expect(app.sockets).toHaveBeenCalledTimes(1);
  expect(await app.connect()).toBe("sign-in");
  expect(app.sockets).toHaveBeenCalledTimes(1);
  expect(app.pc.local.requests).toEqual([]);
  expect(logged.join("\n")).not.toContain("refused-session");
});

it("connects with the newer session when the hub refused an older one", async () => {
  const app = await pcApp("older-session");
  app.sockets.mockImplementationOnce((url) => {
    void app.session.save({ session: app.pc.hub.session, expiresAt: EXPIRES });
    return new WebSocket(url) as never;
  });
  expect(await app.connect()).toBe("connected");
  expect(app.sockets).toHaveBeenCalledTimes(2);
  expect(app.states).not.toContain("signed-out");
  app.transport.dispose();
});
