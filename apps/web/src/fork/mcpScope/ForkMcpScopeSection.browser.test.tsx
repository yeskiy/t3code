import type { ForkMcpScopes } from "@t3tools/contracts/forkMcpScope";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ForkMcpScopeSection } from "./ForkMcpScopeSection";

const claudeId = ProviderInstanceId.make("claudeAgent");
const codexId = ProviderInstanceId.make("codex");

const providers = [
  { instanceId: claudeId, label: "Claude" },
  { instanceId: codexId, label: "Codex" },
];

describe("ForkMcpScopeSection", () => {
  it("switches presets, toggles groups, and reveals tool names", async () => {
    const onUpdateScopes = vi.fn();
    const scopes: ForkMcpScopes = {};

    // router: false because this section renders standalone without TanStack Router links.
    await using screen = await render(
      <ForkMcpScopeSection
        providers={providers}
        defaultInstanceId={claudeId}
        scopes={scopes}
        disabled={false}
        onUpdateScopes={onUpdateScopes}
      />,
      { router: false },
    );

    await expect.element(screen.getByText("Agent integration")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Standard" }));
    expect(onUpdateScopes).toHaveBeenCalledWith({
      [claudeId]: { preset: "standard" },
    });

    await userEvent.click(screen.getByRole("checkbox", { name: "Themes tools for Claude" }));
    expect(onUpdateScopes).toHaveBeenLastCalledWith({
      [claudeId]: {
        preset: "custom",
        groups: expect.objectContaining({ themes: false, preview: true }),
      },
    });

    await userEvent.click(screen.getByRole("button", { name: "Show Themes tools" }));
    await expect.element(screen.getByText("t3_theme_read")).toBeVisible();
  });

  it("switches a single tool off and shows the group as mixed", async () => {
    const onUpdateScopes = vi.fn();
    const scopes: ForkMcpScopes = { [claudeId]: { preset: "full", disabledTools: ["ci_logs"] } };

    // router: false because this section renders standalone without TanStack Router links.
    await using screen = await render(
      <ForkMcpScopeSection
        providers={providers}
        defaultInstanceId={claudeId}
        scopes={scopes}
        disabled={false}
        onUpdateScopes={onUpdateScopes}
      />,
      { router: false },
    );

    await expect
      .element(screen.getByRole("checkbox", { name: "Pull requests and CI tools for Claude" }))
      .toHaveAttribute("aria-checked", "mixed");
    await expect.element(screen.getByText(/1 single tool is off in every preset/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Show Pull requests and CI tools" }));
    await expect
      .element(screen.getByRole("checkbox", { name: "ci_logs for Claude" }))
      .not.toBeChecked();
    await userEvent.click(screen.getByRole("checkbox", { name: "ci_rerun for Claude" }));
    expect(onUpdateScopes).toHaveBeenLastCalledWith({
      [claudeId]: { preset: "full", disabledTools: ["ci_logs", "ci_rerun"] },
    });

    await userEvent.click(screen.getByRole("button", { name: "Minimal" }));
    expect(onUpdateScopes).toHaveBeenLastCalledWith({
      [claudeId]: { preset: "minimal", disabledTools: ["ci_logs"] },
    });

    await userEvent.click(screen.getByRole("button", { name: "Reset Claude integration to Full" }));
    expect(onUpdateScopes).toHaveBeenLastCalledWith({ [claudeId]: null });
  });

  it("shows reset button and off notice when a provider is set to Off", async () => {
    const onUpdateScopes = vi.fn();
    const scopes: ForkMcpScopes = { [codexId]: { preset: "off" } };

    // router: false because this section renders standalone without TanStack Router links.
    await using screen = await render(
      <ForkMcpScopeSection
        providers={providers}
        defaultInstanceId={codexId}
        scopes={scopes}
        disabled={false}
        onUpdateScopes={onUpdateScopes}
      />,
      { router: false },
    );

    await expect.element(screen.getByText(/T3 MCP is turned off for this provider/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Reset Codex integration to Full" }));
    expect(onUpdateScopes).toHaveBeenCalledWith({ [codexId]: null });
  });
});
