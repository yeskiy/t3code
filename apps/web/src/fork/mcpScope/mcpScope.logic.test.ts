import { describe, expect, it } from "vite-plus/test";
import {
  FORK_MCP_CORE_TOOLS,
  FORK_MCP_PRESET_GROUPS,
  FORK_MCP_TOOL_GROUPS,
  resolveForkMcpProviderScope,
} from "@t3tools/contracts/forkMcpScope";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  buildForkMcpGroupTogglePatch,
  buildForkMcpPresetPatch,
  buildForkMcpResetPatch,
  buildForkMcpToolTogglePatch,
  countEnabledForkMcpTools,
  describeForkMcpScopeMode,
  forkMcpGroupToolState,
  forkMcpToolLabel,
} from "./mcpScope.logic";

describe("mcpScope.logic", () => {
  const claude = ProviderInstanceId.make("claudeAgent");

  it("builds patches for presets and resets Full to null", () => {
    expect(buildForkMcpPresetPatch(claude, "full")).toEqual({ [claude]: null });
    expect(buildForkMcpPresetPatch(claude, "standard")).toEqual({
      [claude]: { preset: "standard" },
    });
    expect(buildForkMcpPresetPatch(claude, "minimal")).toEqual({
      [claude]: { preset: "minimal" },
    });
    expect(buildForkMcpPresetPatch(claude, "off")).toEqual({
      [claude]: { preset: "off" },
    });
  });

  it("toggles individual groups and turns MCP back on when enabling a group from Off", () => {
    // Disabling one group from Full produces a custom scope.
    const fromFull = buildForkMcpGroupTogglePatch(claude, undefined, "themes", false);
    expect(fromFull[claude]?.preset).toBe("custom");
    expect(fromFull[claude]?.groups?.themes).toBe(false);
    expect(fromFull[claude]?.groups?.preview).toBe(true);

    // Re-enabling that group normalizes back to null (Full).
    const backToFull = buildForkMcpGroupTogglePatch(
      claude,
      fromFull[claude] ?? undefined,
      "themes",
      true,
    );
    expect(backToFull).toEqual({ [claude]: null });

    // Enabling one group while Off enables MCP in Custom mode with only that group.
    const fromOff = buildForkMcpGroupTogglePatch(claude, { preset: "off" }, "preview", true);
    expect(fromOff[claude]).toEqual({
      preset: "custom",
      groups: { ...FORK_MCP_PRESET_GROUPS.minimal, preview: true },
    });

    // Turning off the only enabled group normalizes to Minimal.
    const toMinimal = buildForkMcpGroupTogglePatch(
      claude,
      fromOff[claude] ?? undefined,
      "preview",
      false,
    );
    expect(toMinimal).toEqual({ [claude]: { preset: "minimal" } });
  });

  it("counts enabled tools accurately for every preset", () => {
    const allGroupTools = FORK_MCP_TOOL_GROUPS.reduce((sum, group) => sum + group.tools.length, 0);
    expect(countEnabledForkMcpTools(undefined)).toBe(allGroupTools + FORK_MCP_CORE_TOOLS.length);
    expect(countEnabledForkMcpTools({ preset: "minimal" })).toBe(FORK_MCP_CORE_TOOLS.length);
    expect(countEnabledForkMcpTools({ preset: "off" })).toBe(0);
    expect(describeForkMcpScopeMode("standard")).toContain("Standard");
  });

  it("writes single tools, keeps them across presets, and clears a group's tools when it turns on", () => {
    const off = buildForkMcpToolTogglePatch(claude, undefined, "ci_logs", false);
    expect(off).toEqual({ [claude]: { preset: "full", disabledTools: ["ci_logs"] } });
    expect(buildForkMcpToolTogglePatch(claude, off[claude] ?? undefined, "ci_logs", true)).toEqual({
      [claude]: null,
    });
    expect(buildForkMcpPresetPatch(claude, "standard", off[claude] ?? undefined)).toEqual({
      [claude]: { preset: "standard", disabledTools: ["ci_logs"] },
    });
    expect(buildForkMcpResetPatch(claude)).toEqual({ [claude]: null });

    const groupOff = buildForkMcpGroupTogglePatch(
      claude,
      off[claude] ?? undefined,
      "pullRequests",
      false,
    );
    expect(groupOff[claude]?.disabledTools).toEqual(["ci_logs"]);
    expect(
      buildForkMcpGroupTogglePatch(claude, groupOff[claude] ?? undefined, "pullRequests", true),
    ).toEqual({ [claude]: null });

    const resolved = resolveForkMcpProviderScope(off[claude] ?? undefined);
    const pullRequests = FORK_MCP_TOOL_GROUPS.find((group) => group.id === "pullRequests")!;
    expect(forkMcpGroupToolState(resolved, pullRequests)).toBe("mixed");
    expect(countEnabledForkMcpTools(off[claude] ?? undefined)).toBe(
      countEnabledForkMcpTools(undefined) - 1,
    );
    expect(forkMcpToolLabel("pull_request_create")).toBe("Pull request create");
    expect(forkMcpToolLabel("t3_thread_send")).toBe("Thread send");
    expect(forkMcpToolLabel("ci_logs")).toBe("CI logs");
  });
});
