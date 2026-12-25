/* oxlint-disable t3code/no-mock-soup-in-tests -- the page reads settings, projects, and scopes from a live environment. */
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({
  providers: null as unknown as Atom.Writable<ReadonlyArray<ServerProvider>>,
  settings: null as unknown as UnifiedSettings,
  updateSettings: vi.fn(),
  mutateProviderInstance: vi.fn(),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make<ReadonlyArray<ServerProvider>>([]).pipe(Atom.keepAlive);
  state.providers = providers;
  const empty = Atom.make(null);
  return {
    ...actual,
    providersIgnoringCheckedAtAtom: (() => providers) as never,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => empty) as never,
      providerAuthState: (() => empty) as never,
      providersValueAtom: (() => providers) as never,
    } as never,
  };
});
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => state.settings) as never,
  useUpdateEnvironmentSettings: (() => state.updateSettings) as never,
  usePersistEnvironmentProviderInstanceMutation: (() => state.mutateProviderInstance) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    {
      environmentId: EnvironmentId.make("local-device"),
      id: ProjectId.make("project-scratch"),
      title: "Scratch",
      workspaceRoot: "E:\\Projects\\scratch",
    },
  ]) as never,
}));
vi.mock(import("~/components/settings/UsageProviderSettings"), async (original) => ({
  ...(await original()),
  UsageProviderSettings: (() => null) as never,
}));
vi.mock(import("~/components/ProviderUpdatesAction"), async (original) => ({
  ...(await original()),
  ProviderUpdatesAction: (() => null) as never,
}));
vi.mock(import("~/fork/delegationAgents/ForkDelegationAgentsSection"), async (original) => ({
  ...(await original()),
  ForkDelegationAgentsSection: (() => null) as never,
}));

import { EnvironmentProviderSettings } from "~/components/settings/ProviderSettingsPanel";
import { appAtomRegistry } from "~/rpc/atomRegistry";

const claudeId = ProviderInstanceId.make("claudeWork");
const codexId = ProviderInstanceId.make("codex");

const provider = (instanceId: ProviderInstanceId, driver: string): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-25T12:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
});

/** A Claude instance that uses every fork field, so an edit that loses one shows in the save. */
const claude: ProviderInstanceConfig = {
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  displayName: "Claude Work",
  idleTimeoutMinutes: 45,
  allowedDelegationTargets: [claudeId, codexId],
  workspaceGuard: { allow: ["E:\\Projects\\Opened\\@pag"] },
  config: {
    launchArgs: "--chrome",
    mcpConfigFiles: "C:\\mcp\\common.json",
    prepareCommand: "powershell -File prepare.ps1",
  },
};
const config = claude.config as Record<string, unknown>;

async function openPage(instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) {
  await page.viewport(1280, 1000);
  state.settings = { ...DEFAULT_UNIFIED_SETTINGS, providerInstances: { [instanceId]: instance } };
  state.updateSettings.mockReset();
  state.mutateProviderInstance.mockReset().mockImplementation(async ({ instance: saved }) => {
    return AsyncResult.success({ providerInstances: { [instanceId]: saved } });
  });
  await act(async () =>
    appAtomRegistry.set(state.providers, [
      provider(claudeId, "claudeAgent"),
      provider(codexId, "codex"),
      ...(instanceId === claudeId || instanceId === codexId
        ? []
        : [provider(instanceId, instance.driver)]),
    ]),
  );
  return render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <div className="@container/providers">
        <EnvironmentProviderSettings
          environmentId={EnvironmentId.make("local-device")}
          environmentLabel="This device"
          openInstanceId={instanceId}
          onOpenInstance={() => undefined}
        />
      </div>
    </RegistryContext.Provider>,
  );
}

const savedOnce = async (instanceId: ProviderInstanceId, instance: ProviderInstanceConfig) => {
  await vi.waitFor(() => expect(state.mutateProviderInstance).toHaveBeenCalled());
  expect(state.mutateProviderInstance.mock.calls).toEqual([
    [{ operation: "upsert", instanceId, instance }, {}],
  ]);
};

describe("fork rows on the provider page", () => {
  const edits: ReadonlyArray<{
    readonly name: string;
    readonly edit: () => Promise<void>;
    readonly saved: ProviderInstanceConfig;
  }> = [
    {
      name: "MCP config files",
      edit: async () => {
        const field = page.getByRole("textbox", { name: "MCP config files" });
        await userEvent.click(field);
        await userEvent.keyboard("{Control>}{End}{/Control}{Enter}C:\\mcp\\work.json");
        expect(state.mutateProviderInstance).not.toHaveBeenCalled();
        await userEvent.tab();
      },
      saved: {
        ...claude,
        config: { ...config, mcpConfigFiles: "C:\\mcp\\common.json\nC:\\mcp\\work.json" },
      },
    },
    {
      name: "Prepare command",
      edit: async () => {
        await userEvent.fill(page.getByRole("textbox", { name: "Prepare command" }), "prepare.cmd");
        await userEvent.keyboard("{Enter}");
      },
      saved: { ...claude, config: { ...config, prepareCommand: "prepare.cmd" } },
    },
    {
      name: "Keep idle process",
      edit: async () => {
        await userEvent.fill(page.getByLabelText("Keep idle process, in minutes"), "90");
        await userEvent.keyboard("{Enter}");
      },
      saved: { ...claude, idleTimeoutMinutes: 90 },
    },
    {
      name: "Allowed delegation targets",
      edit: async () => {
        await userEvent.click(
          page
            .getByRole("group", { name: "Allowed delegation targets" })
            .getByRole("button", { name: "None" }),
        );
      },
      saved: { ...claude, allowedDelegationTargets: [] },
    },
    {
      name: "Workspace guard",
      edit: async () => {
        await userEvent.click(page.getByLabelText("Add a folder to Deny"));
        await userEvent.click(page.getByRole("menuitem", { name: /Scratch/ }));
      },
      saved: {
        ...claude,
        workspaceGuard: { ...claude.workspaceGuard, deny: ["E:\\Projects\\scratch"] },
      },
    },
    {
      name: "Display name, which is not a fork row",
      edit: async () => {
        await userEvent.fill(page.getByRole("textbox", { name: "Display name" }), "Client");
        await userEvent.keyboard("{Enter}");
      },
      saved: { ...claude, displayName: "Client" },
    },
    {
      name: "Launch arguments, which is not a fork row",
      edit: async () => {
        await userEvent.fill(page.getByRole("textbox", { name: "Launch arguments" }), "--debug");
        await userEvent.keyboard("{Enter}");
      },
      saved: { ...claude, config: { ...config, launchArgs: "--debug" } },
    },
  ];

  it.each(edits)("saves $name and keeps every other field", async ({ edit, saved }) => {
    await using _screen = await openPage(claudeId, claude);
    await edit();
    await savedOnce(claudeId, saved);
    await expect.element(page.getByText("Saved", { exact: true }).first()).toBeInTheDocument();
  });

  it("saves the MCP tool scope and one single tool of the open provider", async () => {
    await using _screen = await openPage(claudeId, claude);
    await userEvent.click(
      page
        .getByRole("group", { name: "Integration preset" })
        .getByRole("button", { name: "Standard" }),
    );
    expect(state.updateSettings).toHaveBeenLastCalledWith({
      forkMcpScopes: { [claudeId]: { preset: "standard" } },
    });
    await userEvent.click(page.getByRole("button", { name: "Show Pull requests and CI tools" }));
    await userEvent.click(page.getByRole("checkbox", { name: "ci_logs for Claude Work" }));
    expect(state.updateSettings).toHaveBeenLastCalledWith({
      forkMcpScopes: { [claudeId]: { preset: "full", disabledTools: ["ci_logs"] } },
    });
    expect(state.mutateProviderInstance).not.toHaveBeenCalled();
  });

  it.each([
    { driver: "codex", instanceId: codexId },
    { driver: "antigravity", instanceId: ProviderInstanceId.make("antigravity") },
  ])("saves the synced skills instance of $driver", async ({ driver, instanceId }) => {
    const instance: ProviderInstanceConfig = {
      driver: ProviderDriverKind.make(driver),
      enabled: true,
      idleTimeoutMinutes: 30,
      config: { claudeSyncedSkillsInstance: "claudeAgent" },
    };
    await using _screen = await openPage(instanceId, instance);
    await userEvent.fill(page.getByRole("textbox", { name: "Synced Claude skills" }), "claudeWork");
    await userEvent.keyboard("{Enter}");
    await savedOnce(instanceId, {
      ...instance,
      config: { claudeSyncedSkillsInstance: "claudeWork" },
    });
  });
});
