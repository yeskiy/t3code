/* oxlint-disable t3code/no-mock-soup-in-tests -- only the environment behind the dialog is fake, and the test reads the patch it receives */
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  settings: undefined as unknown as Atom.Writable<ServerSettings | null>,
  providers: undefined as unknown as Atom.Atom<unknown>,
  save: vi.fn(),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: () => state.settings,
    } as never,
    providersIgnoringCheckedAtAtom: (() => state.providers) as never,
  };
});
vi.mock(import("~/state/managedPolicy"), async (original) => ({
  ...(await original()),
  useManagedPolicy: () => undefined,
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.save) as never,
}));

import { useMcpServerDialog } from "~/components/settings/McpServerDialog";
import { ForkMcpServerProvidersLine } from "./ForkMcpServerProvidersLine";

const environmentId = EnvironmentId.make("primary");
const claude = ProviderInstanceId.make("claudeAgent");
const work = ProviderInstanceId.make("claudeWork");
const docs = {
  enabled: true,
  transport: { type: "stdio" as const, command: "docs-mcp", args: [], env: [] },
};

const setup = (settings: Partial<ServerSettings> = {}) => {
  state.settings = Atom.make<ServerSettings | null>({ ...DEFAULT_SERVER_SETTINGS, ...settings });
  state.providers = Atom.make([
    { instanceId: claude, displayName: "Claude", driver: ProviderDriverKind.make("claudeAgent") },
    {
      instanceId: work,
      displayName: "Claude Work",
      driver: ProviderDriverKind.make("claudeAgent"),
    },
  ]);
  state.save.mockReset().mockResolvedValue(AsyncResult.success(undefined));
};
const patches = () =>
  state.save.mock.calls.map(
    ([call]) => (call as { input: { patch: ServerSettingsPatch } }).input.patch,
  );

function Host() {
  const servers = useMcpServerDialog({ environmentId });
  return (
    <>
      <button onClick={servers.add}>Add</button>
      <button onClick={() => servers.edit("docs", docs)}>Edit</button>
      <ForkMcpServerProvidersLine environmentId={environmentId} name="docs" />
      {servers.dialog}
    </>
  );
}

describe("MCP server provider choice", () => {
  it("saves a new server and its choice in one write", async () => {
    setup();
    await using screen = await render(<Host />);
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await expect.element(page.getByText("Every agent in this environment gets it.")).toBeVisible();
    await userEvent.fill(page.getByRole("textbox", { name: "Name" }), "docs");
    await userEvent.fill(page.getByRole("textbox", { name: "Command" }), "docs-mcp");
    await userEvent.click(page.getByRole("button", { name: "Selected providers" }));
    await expect.element(page.getByText("No provider gets it")).toBeVisible();
    await userEvent.click(page.getByRole("checkbox", { name: "Claude", exact: true }));
    await expect.element(page.getByText("Only the selected providers get it")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Add server" }));

    await vi.waitFor(() =>
      expect(patches()).toEqual([
        {
          mcpServers: { docs },
          setMcpServerEager: { name: "docs", eager: false },
          forkMcpServerProviders: { docs: [claude] },
        },
      ]),
    );
  });

  it("shows a stored choice, removes a deleted instance from it, and clears it", async () => {
    setup({
      mcpServers: { docs },
      forkMcpServerProviders: { docs: [work, ProviderInstanceId.make("oldInstance")] },
    });
    await using screen = await render(<Host />);
    await expect.element(screen.getByText("Available to Claude Work, oldInstance")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(page.getByRole("button", { name: "Remove oldInstance" }));
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(patches().at(-1)).toEqual({
        mcpServers: { docs },
        forkMcpServerProviders: { docs: [work] },
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(page.getByRole("button", { name: "Every provider" }));
    await userEvent.click(page.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(patches().at(-1)).toEqual({
        mcpServers: { docs },
        forkMcpServerProviders: { docs: null },
      }),
    );
  });
});
