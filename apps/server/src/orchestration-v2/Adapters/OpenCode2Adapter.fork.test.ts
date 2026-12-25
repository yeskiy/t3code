// fork: OpenCode default agent (fork/features/opencode-default-agent.md).
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2ProviderThread,
  ProviderReplayEntry,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { OPENCODE_PROVIDER } from "@t3tools/provider-opencode/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { openCode2ReplayAdapter, type OpenCodeConfigFixture } from "./OpenCode2Adapter.testkit.ts";

const SESSION = "ses_f148ca2deffeJcwCnRQtb0YFNX";
const WORK = "/work/opencode2";
const TITLE = "Prime check";
const PROMPT_ID = "msg_0eb735d41001NJee1EvVePJAK5";
const instanceId = ProviderInstanceId.make("opencode");
const threadId = ThreadId.make("thread:opencode2-adapter");
const providerSessionId = ProviderSessionId.make("provider-session:opencode2-adapter");
const bigPickle: ModelSelection = { instanceId, model: "opencode/big-pickle" };
const testLayer = AdapterHarness.testLayer();

const policy = (interactionMode: "default" | "plan" = "default") => ({
  runtimeMode: "full-access" as const,
  interactionMode,
  cwd: WORK,
});
const rule = (action: string, resource: string, effect: "allow" | "ask" | "deny") => ({
  action,
  resource,
  effect,
});
const out = (type: string, input?: unknown): ProviderReplayEntry => ({
  type: "expect_outbound",
  frame: input === undefined ? { type } : { type, input },
});
const reply = (operation: string, data: unknown): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: { type: "sdk.response", operation, data },
});
const req = (op: string, input?: unknown, res: unknown = null) => [out(op, input), reply(op, res)];
const reqData = (op: string, input: unknown, data: unknown) => req(op, input, { data });
const ev = (type: string, data: Record<string, unknown>): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: {
    type: "sdk.event",
    event: {
      id: `evt_${type.replaceAll(".", "")}0000`,
      created: 1,
      type,
      data,
      durable: { aggregateID: SESSION, seq: 1, version: 1 },
    },
  },
});

const t3Rules = [
  rule("*", "*", "allow"),
  rule("t3-code-*", "*", "deny"),
  rule("t3-code-c26f2f1fb6fbbcc2_*", "*", "allow"),
  rule("t3u-*", "*", "deny"),
  rule("browser", "*", "deny"),
  ...["create", "update", "pause", "resume", "delete"].map((tool) =>
    rule(`automation_${tool}`, "*", "deny"),
  ),
];
const sessionInfo = (ov: Record<string, unknown> = {}) => ({
  id: SESSION,
  title: TITLE,
  permissions: t3Rules,
  projectID: "global",
  model: { id: "big-pickle", providerID: "opencode", variant: "default" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1790656601394, updated: 1790656601394 },
  location: { directory: WORK },
  ...ov,
});
const modelCatalog = {
  location: { directory: WORK },
  data: [
    {
      id: "big-pickle",
      modelID: "big-pickle",
      providerID: "opencode",
      family: "big-pickle",
      name: "Big Pickle",
      compatibility: { reasoningField: "reasoning_content" },
      package: "@opencode/ai/providers/openai-compatible",
      settings: { apiKey: "public", baseURL: "https://opencode.ai/zen/v1", provider: "opencode" },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [],
      time: { released: 1760659200000 },
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active",
      enabled: true,
      limit: { context: 200000, input: 160000, output: 32000 },
    },
  ],
};
const buildAgent = {
  id: "build",
  name: "Build",
  request: { settings: {}, headers: {}, body: {} },
  description: "Default.",
  mode: "primary",
  hidden: false,
  permissions: [
    rule("*", "*", "allow"),
    rule("external_directory", "/home/.local/share/opencode/tool-output/*", "allow"),
  ],
};
const agentList = { location: { directory: WORK }, data: [buildAgent] };
const promptSeq = reqData(
  "session.prompt",
  { sessionID: SESSION, text: "<any>" },
  {
    id: PROMPT_ID,
    sessionID: SESSION,
    time: { created: 1790656601410 },
    type: "user",
    payload: { text: "hi" },
    delivery: "steer",
  },
);
const succeededPrompt = [...promptSeq, ev("session.execution.succeeded", { sessionID: SESSION })];
const instructionsPut = req("session.instructions.entry.put", {
  sessionID: SESSION,
  key: "t3-code",
  value: "<any>",
});

const openResumed = Effect.fn("openResumed")(function* (
  entries: ReadonlyArray<ProviderReplayEntry>,
  options: { readonly config?: OpenCodeConfigFixture; readonly nativeAgent?: string } = {},
) {
  const adapter = yield* openCode2ReplayAdapter(
    [
      out("event.subscribe"),
      ...req("model.list", "<any>", modelCatalog),
      ...reqData(
        "session.get",
        { sessionID: SESSION },
        sessionInfo(options.nativeAgent === undefined ? {} : { agent: options.nativeAgent }),
      ),
      ...reqData("permission.list", { sessionID: SESSION }, []),
      ...reqData("session.form.list", { sessionID: SESSION }, []),
      ...reqData("session.active", undefined, {}),
      ...entries.flatMap((entry, index) =>
        index === entries.indexOf(promptSeq[0]!) ? [...instructionsPut, entry] : [entry],
      ),
    ],
    options.config === undefined ? {} : { config: options.config },
  );
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId,
    modelSelection: bigPickle,
    runtimePolicy: policy(),
  });
  const now = yield* DateTime.now;
  const existingProviderThread: OrchestrationV2ProviderThread = {
    id: ProviderThreadId.make("provider-thread:opencode2-adapter"),
    driver: OPENCODE_PROVIDER,
    providerInstanceId: instanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: { driver: OPENCODE_PROVIDER, nativeId: SESSION, strength: "strong" },
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  };
  const thread = yield* harness.ensureThread({
    threadId,
    title: TITLE,
    modelSelection: bigPickle,
    runtimePolicy: policy(),
    existingProviderThread,
  });
  const notices = () =>
    harness
      .eventsOf("turn_item.updated")
      .flatMap((event) => (event.turnItem.type === "system_notice" ? [event.turnItem] : []));
  return { harness, thread, notices };
});

const strixAgent = {
  ...buildAgent,
  id: "strix",
  name: "Strix",
  description: "The owner's main agent.",
};
const withStrix = { ...agentList, data: [...agentList.data, strixAgent] };

it.effect("switches a normal turn to OpenCode's default agent", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [
        ...req("agent.list", "<any>", withStrix),
        ...req("session.switchAgent", { sessionID: SESSION, agent: "strix" }),
        ...succeededPrompt,
      ],
      { config: { defaultAgent: "strix" } },
    );
    assert.equal((yield* thread.turn("hi")).terminal.status, "completed");
    assert.deepEqual(notices(), []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("uses plan for a plan turn and returns to OpenCode's default agent after it", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [
        ...req("session.switchAgent", { sessionID: SESSION, agent: "plan" }),
        ...req("agent.list", "<any>", withStrix),
        ...req("session.update", { sessionID: SESSION, permissions: "<any>" }),
        ...succeededPrompt,
        ...req("session.switchAgent", { sessionID: SESSION, agent: "strix" }),
        ...req("session.update", { sessionID: SESSION, permissions: "<any>" }),
        ...succeededPrompt,
      ],
      { config: { defaultAgent: "strix" } },
    );
    assert.equal(
      (yield* thread.turn("plan", { runtimePolicy: policy("plan") })).terminal.status,
      "completed",
    );
    assert.equal((yield* thread.turn("build")).terminal.status, "completed");
    assert.deepEqual(notices(), []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("uses the build agent when OpenCode reports no default agent", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [...req("session.switchAgent", { sessionID: SESSION, agent: "build" }), ...succeededPrompt],
      { nativeAgent: "strix" },
    );
    yield* thread.turn("hi");
    assert.deepEqual(notices(), []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("falls back to build with a warning when the default is not a primary agent", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [
        ...req("agent.list", "<any>", {
          ...withStrix,
          data: [...agentList.data, { ...strixAgent, mode: "subagent" }],
        }),
        ...req("session.switchAgent", { sessionID: SESSION, agent: "build" }),
        ...succeededPrompt,
      ],
      { config: { defaultAgent: "strix" }, nativeAgent: "plan" },
    );
    assert.equal((yield* thread.turn("hi")).terminal.status, "completed");
    const [notice, ...rest] = notices();
    assert.lengthOf(rest, 0);
    assert.equal(notice?.level, "warning");
    assert.include(notice?.message, '"strix"');
    assert.include(notice?.message, "opencode.json");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("falls back to build with a warning when OpenCode lists no such agent", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [
        ...req("agent.list", "<any>", agentList),
        ...req("session.switchAgent", { sessionID: SESSION, agent: "build" }),
        ...succeededPrompt,
      ],
      { config: { defaultAgent: "strix" }, nativeAgent: "plan" },
    );
    assert.equal((yield* thread.turn("hi")).terminal.status, "completed");
    assert.lengthOf(notices(), 1);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("falls back to build with a warning when OpenCode rejects the default agent", () =>
  Effect.gen(function* () {
    const { thread, notices } = yield* openResumed(
      [
        ...req("agent.list", "<any>", withStrix),
        ...req(
          "session.switchAgent",
          { sessionID: SESSION, agent: "strix" },
          { status: 400, body: { _tag: "InvalidRequestError", message: "Agent not found: strix" } },
        ),
        ...succeededPrompt,
      ],
      { config: { defaultAgent: "strix" } },
    );
    assert.equal((yield* thread.turn("hi")).terminal.status, "completed");
    assert.lengthOf(notices(), 1);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect("uses the default agent of the project's own OpenCode config", () =>
  Effect.gen(function* () {
    const reviewer = { ...strixAgent, id: "reviewer", name: "Reviewer" };
    const { thread, notices } = yield* openResumed(
      [
        ...req("agent.list", "<any>", { ...withStrix, data: [...withStrix.data, reviewer] }),
        ...req("session.switchAgent", { sessionID: SESSION, agent: "reviewer" }),
        ...succeededPrompt,
      ],
      {
        config: {
          defaultAgent: "strix",
          projectDefaultAgents: { "/work/other": "strix", [WORK]: "reviewer" },
        },
      },
    );
    assert.equal((yield* thread.turn("hi")).terminal.status, "completed");
    assert.deepEqual(notices(), []);
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
