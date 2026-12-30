import { McpServerName } from "@t3tools/contracts/agentTools";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { applyServerSettingsPatch } from "../serverSettings.ts";

const decodeSettings = Schema.decodeSync(ServerSettings);
const work = ProviderInstanceId.make("claudeWork");
const codex = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project-a");
const docs = McpServerName.make("docs");
const server = {
  enabled: true,
  transport: { type: "stdio" as const, command: "node", args: [], env: [] },
};

const choicesAfter = (...patches: ReadonlyArray<ServerSettingsPatch>) =>
  patches.reduce(applyServerSettingsPatch, DEFAULT_SERVER_SETTINGS).forkMcpServerProviders;

describe("forkMcpServerProviders", () => {
  it("reads settings without the key or with a broken value, and never opens a broken entry", () => {
    const read = (settings: typeof ServerSettings.Encoded) =>
      decodeSettings(settings).forkMcpServerProviders;
    expect(read({})).toEqual({});
    expect(read({ forkMcpServerProviders: "codex" })).toEqual({});
    const broken = { docs: "codex", mail: ["codex", 7, "not an id"], open: null };
    expect(read({ forkMcpServerProviders: broken })).toEqual({
      docs: [],
      mail: ["codex"],
      open: [],
    });
  });

  it("merges one entry at a time and deletes one with null", () => {
    const both = { forkMcpServerProviders: { [docs]: [work], mail: [codex] } };
    expect(choicesAfter(both, { forkMcpServerProviders: { [docs]: null } })).toEqual({
      mail: ["codex"],
    });
  });

  it("moves the entry with a rename, unless the same write sets one", () => {
    const saved = { mcpServers: { docs: server }, forkMcpServerProviders: { docs: [work] } };
    const rename = { mcpServers: { docs: null, notes: server } };
    expect(choicesAfter(saved, rename)).toEqual({ notes: ["claudeWork"] });
    expect(choicesAfter(saved, { ...rename, forkMcpServerProviders: { notes: [codex] } })).toEqual({
      notes: ["codex"],
    });
    expect(choicesAfter(saved, { ...rename, forkMcpServerProviders: { notes: null } })).toEqual({});
  });

  it("deletes the entry with the last server of that name", () => {
    const saved = {
      mcpServers: { docs: server },
      setProjectMcpServer: { projectId, name: docs, server },
      forkMcpServerProviders: { docs: [work] },
    };
    const withoutEnvironmentServer = { mcpServers: { docs: null } };
    // The project's own server of that name still follows the choice.
    expect(choicesAfter(saved, withoutEnvironmentServer)).toEqual({ docs: ["claudeWork"] });
    expect(
      choicesAfter(saved, withoutEnvironmentServer, {
        removeProjectMcpServer: { projectId, name: docs },
      }),
    ).toEqual({});
  });
});
