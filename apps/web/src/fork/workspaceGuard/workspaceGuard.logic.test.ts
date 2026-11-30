import { describe, expect, it } from "vite-plus/test";

import {
  forkGuardBadge,
  forkGuardDialogTitle,
  forkThreadGuardVerdict,
} from "./workspaceGuard.logic";

const PAG = "E:\\Projects\\Opened\\@pag";
const settings = {
  providerInstances: {
    claudeAgent: { displayName: "Personal", workspaceGuard: { deny: [PAG] } },
    claudeWork: { displayName: "Work", workspaceGuard: { allow: [PAG] } },
    codex: {},
  },
  forkWorkspaceGuardExceptions: { "thread-x": ["claudeWork"] },
};
const home = { workspaceRoot: "E:\\Projects\\Opened\\@yhive" };

describe("forkThreadGuardVerdict", () => {
  it("returns null without an instance and counts Scratch as No project", () => {
    expect(
      forkThreadGuardVerdict({ settings, instanceId: null, threadId: "t", project: home }),
    ).toBeNull();
    expect(
      forkThreadGuardVerdict({
        settings,
        instanceId: "claudeWork",
        threadId: "t",
        project: { workspaceRoot: PAG, isScratch: true },
      }),
    ).toMatchObject({ type: "refused", rule: "allow", workspace: null });
  });
});

describe("forkGuardBadge", () => {
  it("shows the plain instance name when the guard allows the thread", () => {
    expect(
      forkGuardBadge(settings, "claudeWork", "t", {
        type: "allowed",
        exception: false,
      }),
    ).toMatchObject({ label: "Work", tone: "outline", action: null });
  });

  it("warns about an exception and offers to remove it", () => {
    expect(
      forkGuardBadge(settings, "claudeWork", "thread-x", { type: "allowed", exception: true }),
    ).toMatchObject({
      label: "Work: exception",
      tone: "warning",
      action: "remove-exception",
    });
  });

  it("offers the exception only for the soft rule", () => {
    const soft = forkThreadGuardVerdict({
      settings,
      instanceId: "claudeWork",
      threadId: "t",
      project: home,
    });
    expect(soft === null ? null : forkGuardBadge(settings, "claudeWork", "t", soft)).toMatchObject({
      label: "Work: blocked here",
      tone: "error",
      action: "add-exception",
    });
    const hard = forkThreadGuardVerdict({
      settings,
      instanceId: "claudeAgent",
      threadId: "t",
      project: { workspaceRoot: `${PAG}\\api` },
    });
    expect(hard === null ? null : forkGuardBadge(settings, "claudeAgent", "t", hard)).toMatchObject(
      { label: "Personal: denied here", tone: "error", action: null },
    );
  });

  it("hides the badge for an instance without a name or a guard", () => {
    expect(
      forkGuardBadge(settings, "codex", "t", { type: "allowed", exception: false }),
    ).toBeNull();
  });
});

describe("forkGuardDialogTitle", () => {
  it("names the instance and the allowed folders", () => {
    expect(forkGuardDialogTitle(settings, "claudeWork")).toBe(
      "Run this thread on Work outside @pag?",
    );
  });
});
