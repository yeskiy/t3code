import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import { gatewayCandidate, gatewayStillAllows } from "../../mcp/mcpGatewayPolicy.ts";
import { listAgentTools, resolveAgentTools } from "../../mcp/resolveAgentTools.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as Settings from "../../serverSettings.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("claudeWork");
const projectId = ProjectId.make("project-a");
const tracker = McpServerName.make("tracker");
const http = (url: string) => ({
  enabled: true,
  transport: { type: "http" as const, url, headers: [] },
});

const settingsWith = (
  forkMcpServerProviders: ServerSettings["forkMcpServerProviders"],
): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    docs: http("https://docs.example/mcp"),
    mail: { ...http("https://mail.example/mcp"), enabled: false },
  },
  projectSettingsOverrides: {
    [projectId]: { mcpServers: { tracker: http("https://tracker.example/mcp") } },
  },
  forkMcpServerProviders,
});

const names = (
  choices: ServerSettings["forkMcpServerProviders"],
  instanceId: ProviderInstanceId | undefined,
  overrides = {},
) =>
  resolveAgentTools(settingsWith(choices), projectId, overrides, instanceId).servers.map(
    ({ name }) => name,
  );

it("gives a server only to the instances of its choice", () => {
  assert.deepEqual(names({}, work), ["docs", "tracker"]);
  assert.deepEqual(names({ docs: [claude] }, claude), ["docs", "tracker"]);
  assert.deepEqual(names({ docs: [claude] }, work), ["tracker"]);
  assert.deepEqual(names({ docs: [] }, claude), ["tracker"]);
  assert.deepEqual(names({ tracker: [claude] }, work), ["docs"]);
  assert.deepEqual(names({ docs: [claude] }, undefined), ["tracker"]);
  // A thread's switch turns a server on, never for an instance outside its choice.
  const switchedOn = { mcpServers: { mail: true, docs: true } };
  assert.deepEqual(names({ mail: [claude], docs: [claude] }, work, switchedOn), ["tracker"]);
  assert.deepEqual(names({ mail: [claude] }, claude, switchedOn), ["docs", "mail", "tracker"]);
});

it("changes the fingerprint only for an instance whose servers change", () => {
  const fingerprint = (choices: ServerSettings["forkMcpServerProviders"], id = claude) =>
    resolveAgentTools(settingsWith(choices), projectId, undefined, id).fingerprint;
  assert.strictEqual(fingerprint({ docs: [claude] }), fingerprint({}));
  assert.strictEqual(fingerprint({ docs: [claude, work] }), fingerprint({ docs: [claude] }));
  assert.notStrictEqual(fingerprint({ docs: [claude] }, work), fingerprint({}, work));
});

it("lists a server as off for a thread whose instance does not get it", () => {
  const enabled = (providerInstanceId: ProviderInstanceId | undefined) =>
    listAgentTools({
      settings: settingsWith({ docs: [claude] }),
      projectId,
      overrides: { mcpServers: { docs: true } },
      providers: [],
      providerInstanceId,
    }).mcpServers.find(({ name }) => name === "docs")?.enabled;
  assert.isTrue(enabled(claude));
  assert.isFalse(enabled(work));
});

it("refuses a gateway route outside the choice, and one of an unknown instance", () => {
  const thread = { projectId };
  const routed = { name: tracker, transport: http("https://tracker.example/mcp").transport };
  const allows = (
    choices: ServerSettings["forkMcpServerProviders"],
    instanceId: ProviderInstanceId | undefined,
  ) => {
    const settings = settingsWith(choices);
    const allowed = gatewayStillAllows(settings, thread, routed, instanceId);
    // A sign-in for a server that is not routed yet follows the same rule.
    assert.strictEqual(
      gatewayCandidate(settings, thread, tracker, instanceId) !== undefined,
      allowed,
    );
    return allowed;
  };
  assert.isTrue(allows({ tracker: [claude] }, claude));
  assert.isFalse(allows({ tracker: [work] }, claude));
  assert.isFalse(allows({ tracker: [claude] }, undefined));
  assert.isTrue(allows({}, undefined));
});

it.layer(Layer.merge(NodeServices.layer, NodeCrypto.layer))("settings.json", (it) => {
  it.effect("keeps a project server's choice in the file until the server is removed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const settings = yield* Settings.ServerSettingsService;
      const onDisk = fs
        .readFileString(settingsPath)
        .pipe(Effect.map((text) => JSON.parse(text).forkMcpServerProviders));

      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({ enableAgentBrowserAccess: false, forkMcpServerProviders: "broken" }),
      );
      const read = yield* settings.getSettings;
      assert.isFalse(read.enableAgentBrowserAccess);
      assert.deepEqual(read.forkMcpServerProviders, {});

      const server = http("https://tracker.example/mcp");
      yield* settings.updateProjectMcpServer(projectId, tracker, server, { [tracker]: [claude] });
      assert.deepEqual(yield* onDisk, { tracker: ["claudeAgent"] });
      // A write without a choice keeps the stored one.
      yield* settings.updateProjectMcpServer(projectId, tracker, { ...server, enabled: false });
      assert.deepEqual(yield* onDisk, { tracker: ["claudeAgent"] });
      yield* settings.updateProjectMcpServer(projectId, tracker, null);
      assert.isUndefined(yield* onDisk);
    }).pipe(
      Effect.provide(
        Settings.layer.pipe(
          Layer.provide(ServerSecretStore.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
          Layer.provideMerge(
            Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-fork-mcp-choice-" })),
          ),
        ),
      ),
    ),
  );
});
