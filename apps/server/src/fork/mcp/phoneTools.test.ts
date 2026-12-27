import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { makeLocalFileTracer } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Tracer from "effect/Tracer";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";

import * as McpHttpServer from "../../mcp/McpHttpServer.ts";
import * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../mcp/McpToolAccess.testkit.ts";
import type { ForkHubPush } from "../hub/ForkHubPush.ts";
import { layerTestPush } from "../hub/ForkHubPush.testkit.ts";
import { HubMessageError } from "../hub/hubMessage.ts";

const threadId = ThreadId.make("phone-thread");

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("phone-environment"),
  requestNamespace: "phone-session",
  thread: {
    threadId,
    providerSessionId: "phone-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const outside: McpInvocationContext.McpInvocationScope = {
  ...scope,
  thread: undefined,
  client: { sessionId: "outside", label: "Outside agent", access: "full-access" },
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "phone", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "phone", version: "1" },
  },
  getClient: Effect.die("unused"),
});

type Notify = ForkHubPush["Service"]["notify"];

/** Runs the tool on the real MCP server with a fake sender, and records each log line and span. */
const setup = Effect.fnUntraced(function* (
  answer: () => ReturnType<Notify> = () => Effect.succeed({ sent: 1, phones: 1 }),
) {
  const calls: Array<Parameters<Notify>> = [];
  const lines: string[] = [];
  const observed = Layer.merge(
    Logger.layer([
      Logger.map(Logger.formatStructured, (line) => {
        lines.push(JSON.stringify(line));
      }),
    ]),
    Layer.effect(
      Tracer.Tracer,
      makeLocalFileTracer({
        filePath: "",
        maxBytes: 1,
        maxFiles: 1,
        batchWindowMs: 1,
        sink: {
          filePath: "",
          push: (record) => lines.push(JSON.stringify(record)),
          flush: Effect.void,
          flushSync: () => {},
          close: () => Effect.void,
        },
      }),
    ),
  );
  const context = yield* Layer.build(
    McpHttpServer.layerForkPhoneToolkit.pipe(
      Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
      Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
      Layer.provide(
        layerTestPush({
          notify: (...input) => {
            calls.push(input);
            return answer();
          },
        }),
      ),
      Layer.provideMerge(observed),
      Layer.provide(NodeServices.layer),
    ),
  );
  const server = Context.get(context, McpServer.McpServer);
  return {
    calls,
    lines,
    tool: server.tools[0]!,
    call: (args: object, from = scope) =>
      server
        .callTool({ name: "t3_notify_phone", arguments: { ...args } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, from),
          Effect.provideService(McpSchema.McpServerClient, client),
          Effect.withSpan("request"),
          Effect.provideContext(context),
        ),
  };
});

const message = "x".repeat(600);

it.effect("sends as the calling thread and says how many phones got it", () =>
  Effect.gen(function* () {
    const answers = [
      { sent: 1, phones: 1 },
      { sent: 2, phones: 2 },
      { sent: 1, phones: 2 },
    ];
    const test = yield* setup(() => Effect.succeed(answers.shift()!));
    const texts = yield* Effect.forEach(
      [{ message, title: "Title" }, { message }, { message }],
      (args) => Effect.map(test.call(args), (result) => result.structuredContent),
    );
    expect(texts).toEqual([
      { message: "Sent to 1 phone." },
      { message: "Sent to 2 phones." },
      { message: "Sent to 1 of 2 phones." },
    ]);
    expect(test.calls).toEqual([
      [threadId, { message, title: "Title" }],
      [threadId, { message }],
      [threadId, { message }],
    ]);
  }).pipe(Effect.scoped),
);

it.effect.each([
  ["no-hub", "Not sent: this PC uses no hub."],
  ["no-phone", "Not sent: no phone has alerts on."],
  ["limit", "Not sent: this thread sent 5 messages in the last 10 minutes."],
  ["not-sent", "Not sent: the hub did not confirm the message."],
] as const)("answers %s as an error with one reason", ([reason, start]) =>
  Effect.gen(function* () {
    const test = yield* setup(() => Effect.fail(new HubMessageError({ reason })));
    const result = yield* test.call({ message });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(start);
  }).pipe(Effect.scoped),
);

it.effect("counts whole characters and refuses a longer or an empty text", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    yield* test.call({ message: "😀".repeat(600), title: "😀".repeat(120) });
    expect(test.calls).toHaveLength(1);
    const secret = "Private ";
    const refused = yield* Effect.forEach(
      [
        { message: "" },
        { message: " \n" },
        { message: secret.repeat(100) },
        { message: "Text", title: secret.repeat(20) },
        {},
        // The thread is always the calling one.
        { message: "Text", threadId: "other-thread" },
      ],
      (args) => Effect.flip(test.call(args)),
    );
    refused.forEach((error) => expect(error).toMatchObject({ _tag: "InvalidParams" }));
    expect(JSON.stringify(refused)).not.toContain("Private");
    expect(test.calls).toHaveLength(1);
    expect(test.tool.tool.inputSchema).toMatchObject({
      properties: {
        message: { minLength: 1, maxLength: 600 },
        title: { minLength: 1, maxLength: 120 },
      },
      required: ["message"],
    });
  }).pipe(Effect.scoped),
);

it.effect("does not exist for a client outside a thread", () =>
  Effect.gen(function* () {
    const test = yield* setup();
    const enabled = Context.getUnsafe(test.tool.annotations, McpSchema.EnabledWhen);
    const shownTo = (from: McpInvocationContext.McpInvocationScope) =>
      Effect.sync(() => enabled(client.initializePayload)).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, from),
      );
    expect(yield* shownTo(scope)).toBe(true);
    expect(yield* shownTo(outside)).toBe(false);
    yield* Effect.exit(test.call({ message }, outside));
    expect(test.calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("puts no text in a log or a trace", () =>
  Effect.gen(function* () {
    const answers = [
      Effect.succeed({ sent: 1, phones: 1 }),
      Effect.fail(new HubMessageError({ reason: "not-sent" as const })),
    ];
    const test = yield* setup(() => answers.shift()!);
    yield* test.call({ message: "Private text", title: "Private title" });
    yield* test.call({ message: "Private text" });
    yield* Effect.exit(test.call({ message: "Private ".repeat(100) }));
    const seen = test.lines.join("\n");
    expect(seen).toContain("mcp.tool.t3_notify_phone");
    expect(seen).not.toContain("Private");
  }).pipe(Effect.scoped),
);
