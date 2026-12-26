import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServer from "effect/http/HttpServer";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- The fake hub breaks the HTTP protocol.
import * as NodeHttp from "node:http";

import { sendToHub } from "./hubSend.ts";

const message = {
  hubUrl: "https://hub.test",
  secret: Redacted.make("secret"),
  token: Redacted.make("token"),
  package: "com.example.app",
  kind: "activity",
  collapse: "collapse",
  sealed: "sealed",
} as const;

const sendWith = (answer: (init: RequestInit) => Response | Promise<Response>) =>
  sendToHub(message).pipe(
    Effect.provideService(
      FetchHttpClient.Fetch,
      Object.assign(async (_url: unknown, init: RequestInit = {}) => answer(init), {
        preconnect: () => {},
      }) as typeof globalThis.fetch,
    ),
    Effect.map(({ outcome }) => outcome),
  );

describe("message to the hub", () => {
  it.effect.each([
    [200, '{"status":"sent"}', "sent"],
    [200, '{"status":"unregistered"}', "unregistered"],
    [200, "<html></html>", "retry"],
    [200, '{"status":"other"}', "retry"],
    [200, "", "retry"],
    [401, "", "refused"],
    [302, "", "dropped"],
    [413, "", "dropped"],
    [429, "", "retry"],
    [502, "", "retry"],
  ] as const)("reads the answer %s %s as %s", ([status, body, expected]) =>
    Effect.gen(function* () {
      assert.equal(yield* sendWith(() => new Response(body, { status })), expected);
    }),
  );

  it.effect("stops an answer without an end after a few characters", () =>
    Effect.gen(function* () {
      const read = { chunks: 0 };
      const outcome = yield* sendWith(
        () =>
          new Response(
            new ReadableStream({
              pull: (controller) => {
                read.chunks += 1;
                controller.enqueue(new Uint8Array(100).fill(32));
              },
            }),
          ),
      );
      assert.equal(outcome, "retry");
      assert.isBelow(read.chunks, 10);
    }),
  );

  it.effect("ends a request that gets no answer", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<AbortSignal>();
      const fiber = yield* Effect.forkChild(
        sendWith((init) => {
          Deferred.doneUnsafe(started, Effect.succeed(init.signal!));
          return new Promise<Response>(() => {});
        }),
      );
      const signal = yield* Deferred.await(started);
      yield* TestClock.adjust("8 seconds");
      assert.equal(yield* Fiber.join(fiber), "retry");
      assert.isTrue(signal.aborted);
    }),
  );

  it.effect("follows no redirect and survives a broken connection", () =>
    Effect.gen(function* () {
      const paths: string[] = [];
      const answers: Record<string, NodeHttp.RequestListener> = {
        redirect: (_, response) => response.writeHead(307, { location: "/stolen" }).end("moved"),
        reset: (request) => request.socket.destroy(),
        cut: (_, response) => {
          response.writeHead(200, { "content-length": "500" });
          response.write("{");
          response.flushHeaders();
          setImmediate(() => response.destroy());
        },
      };
      const current = { answer: answers.redirect! };
      const context = yield* Layer.build(
        NodeHttpServer.layer(
          () =>
            NodeHttp.createServer((request, response) => {
              paths.push(request.url ?? "");
              current.answer(request, response);
            }),
          { host: "127.0.0.1", port: 0 },
        ),
      );
      const hubUrl = yield* HttpServer.HttpServer.pipe(
        Effect.map(({ address }) => HttpServer.formatAddress(address)),
        Effect.provide(context),
      );
      // Vitest fails the run for an unhandled rejection.
      const outcomes = yield* Effect.forEach(Object.values(answers), (answer) => {
        current.answer = answer;
        return Effect.map(sendToHub({ ...message, hubUrl }), ({ outcome }) => outcome);
      });
      assert.notInclude(outcomes, "sent");
      assert.isTrue(paths.every((path) => path === "/v1/push"));
    }).pipe(Effect.scoped),
  );
});
