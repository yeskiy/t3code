import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  evaluateForkWorkspaceGuard,
  forkWorkspaceGuardHasException,
  isForkGuardPathUnder,
  normalizeForkGuardPath,
  withForkWorkspaceGuardException,
} from "./forkWorkspaceGuard.ts";
import { ProviderInstanceConfig } from "./providerInstance.ts";

const decodeInstance = Schema.decodeSync(ProviderInstanceConfig);
const encodeInstance = Schema.encodeSync(ProviderInstanceConfig);

const PAG = "E:\\Projects\\Opened\\@pag";
const settings = {
  providerInstances: {
    claudeAgent: {
      driver: "claudeAgent",
      displayName: "Personal",
      workspaceGuard: { deny: [PAG] },
    },
    claudeWork: {
      driver: "claudeAgent",
      displayName: "Work",
      workspaceGuard: { allow: [PAG] },
    },
    codex: { driver: "codex" },
  },
  forkWorkspaceGuardExceptions: {},
} as const;

const evaluate = (input: {
  readonly instanceId: string;
  readonly projectRoot: string | null;
  readonly worktreePath?: string | null;
  readonly cwd?: string | null;
  readonly threadId?: string;
  readonly exceptions?: Readonly<Record<string, ReadonlyArray<string>>>;
}) =>
  evaluateForkWorkspaceGuard({
    settings: { ...settings, forkWorkspaceGuardExceptions: input.exceptions ?? {} },
    worktreesDir: "C:\\Users\\me\\.t3\\worktrees",
    scratchRoot: "C:\\Users\\me\\.t3\\scratch",
    ...input,
  });

describe("normalizeForkGuardPath", () => {
  it("folds Windows case and separators", () => {
    expect(normalizeForkGuardPath("E:\\Projects\\Opened\\@PAG\\")).toBe("e:/projects/opened/@pag");
    expect(normalizeForkGuardPath("e:/projects//opened/./@pag/x/..")).toBe(
      "e:/projects/opened/@pag",
    );
    expect(normalizeForkGuardPath("\\\\Server\\Share\\A")).toBe("//server/share/a");
  });

  it("keeps POSIX case and refuses relative paths", () => {
    expect(normalizeForkGuardPath("/Home/Me/")).toBe("/Home/Me");
    expect(normalizeForkGuardPath("/home/..")).toBe("/");
    expect(normalizeForkGuardPath("relative\\path")).toBeNull();
    expect(normalizeForkGuardPath("")).toBeNull();
  });
});

describe("isForkGuardPathUnder", () => {
  it("covers the root and its subfolders only", () => {
    expect(isForkGuardPathUnder("E:/Projects/Opened/@pag", PAG)).toBe(true);
    expect(isForkGuardPathUnder("e:\\projects\\opened\\@pag\\api\\src", PAG)).toBe(true);
    expect(isForkGuardPathUnder("E:\\Projects\\Opened\\@pagan", PAG)).toBe(false);
    expect(isForkGuardPathUnder("E:\\Projects\\Opened", PAG)).toBe(false);
    expect(isForkGuardPathUnder("E:\\anything", "E:\\")).toBe(true);
  });
});

describe("evaluateForkWorkspaceGuard", () => {
  it("allows an instance without a guard", () => {
    expect(evaluate({ instanceId: "codex", projectRoot: `${PAG}\\api` }).type).toBe("allowed");
    expect(evaluate({ instanceId: "unknown", projectRoot: null }).type).toBe("allowed");
  });

  it("refuses a denied workspace with the hard rule", () => {
    const verdict = evaluate({ instanceId: "claudeAgent", projectRoot: `${PAG}\\api` });
    expect(verdict).toMatchObject({ type: "refused", rule: "deny" });
    expect(verdict.type === "refused" && verdict.message).toContain('"Personal" (claudeAgent)');
    expect(verdict.type === "refused" && verdict.message).toContain("no exception");
  });

  it("checks the thread worktree and the session folder against deny roots", () => {
    expect(
      evaluate({
        instanceId: "claudeAgent",
        projectRoot: "E:\\Projects\\Opened\\yhive",
        worktreePath: `${PAG}\\api-wt`,
      }).type,
    ).toBe("refused");
    expect(
      evaluate({ instanceId: "claudeAgent", projectRoot: "E:\\x", cwd: `${PAG}\\api` }).type,
    ).toBe("refused");
  });

  it("never lets an exception override a deny root", () => {
    expect(
      evaluate({
        instanceId: "claudeAgent",
        threadId: "thread-1",
        projectRoot: `${PAG}\\api`,
        exceptions: { "thread-1": ["claudeAgent"] },
      }),
    ).toMatchObject({ type: "refused", rule: "deny" });
  });

  it("allows a workspace inside an allow root, with T3 worktrees resolved to the project", () => {
    expect(evaluate({ instanceId: "claudeWork", projectRoot: `${PAG}\\api` }).type).toBe("allowed");
    expect(
      evaluate({
        instanceId: "claudeWork",
        projectRoot: `${PAG}\\api`,
        worktreePath: "C:\\Users\\me\\.t3\\worktrees\\api\\feature-x",
      }),
    ).toEqual({ type: "allowed", exception: false });
  });

  it("refuses a worktree outside the allow roots that T3 did not create", () => {
    expect(
      evaluate({
        instanceId: "claudeWork",
        projectRoot: `${PAG}\\api`,
        worktreePath: "D:\\elsewhere\\api",
      }),
    ).toMatchObject({ type: "refused", rule: "allow", workspace: "D:\\elsewhere\\api" });
  });

  it("refuses a workspace outside the allow roots and tells how to add the exception", () => {
    const verdict = evaluate({
      instanceId: "claudeWork",
      threadId: "thread-1",
      projectRoot: "E:\\Projects\\Opened\\@yhive",
    });
    expect(verdict).toMatchObject({ type: "refused", rule: "allow" });
    expect(verdict.type === "refused" && verdict.message).toContain("Allow outside workspace");
  });

  it("counts No project and Scratch as outside every allow root", () => {
    expect(evaluate({ instanceId: "claudeWork", projectRoot: null })).toMatchObject({
      type: "refused",
      rule: "allow",
      workspace: null,
    });
    const scratch = evaluateForkWorkspaceGuard({
      settings: {
        ...settings,
        providerInstances: {
          claudeWork: { driver: "claudeAgent", workspaceGuard: { allow: ["C:\\Users\\me"] } },
        },
      },
      instanceId: "claudeWork",
      projectRoot: "C:\\Users\\me\\.t3\\scratch",
      worktreePath: "C:\\Users\\me\\.t3\\scratch\\2026-11-30-x",
      scratchRoot: "C:\\Users\\me\\.t3\\scratch",
    });
    expect(scratch).toMatchObject({ type: "refused", rule: "allow", workspace: null });
  });

  it("allows a workspace outside the allow roots with an exception for that instance", () => {
    expect(
      evaluate({
        instanceId: "claudeWork",
        threadId: "thread-1",
        projectRoot: null,
        exceptions: { "thread-1": ["claudeWork"] },
      }),
    ).toEqual({ type: "allowed", exception: true });
    expect(
      evaluate({
        instanceId: "claudeWork",
        threadId: "thread-1",
        projectRoot: null,
        exceptions: { "thread-1": ["claudeAgent"] },
      }).type,
    ).toBe("refused");
  });

  it("refuses everything when a guard root is not an absolute path", () => {
    const verdict = evaluateForkWorkspaceGuard({
      settings: {
        providerInstances: {
          claudeAgent: { driver: "claudeAgent", workspaceGuard: { deny: ["@pag"] } },
        },
      },
      instanceId: "claudeAgent",
      projectRoot: "E:\\x",
    });
    expect(verdict).toMatchObject({ type: "refused", rule: "invalid" });
  });

  it("treats an empty allow list as no allowed workspace", () => {
    const verdict = evaluateForkWorkspaceGuard({
      settings: {
        providerInstances: { claudeWork: { driver: "claudeAgent", workspaceGuard: { allow: [] } } },
      },
      instanceId: "claudeWork",
      projectRoot: PAG,
    });
    expect(verdict).toMatchObject({ type: "refused", rule: "allow" });
  });
});

describe("workspace guard exceptions", () => {
  it("adds and removes one instance for one thread", () => {
    const added = withForkWorkspaceGuardException({}, "thread-1", "claudeWork", true);
    expect(added).toEqual({ "thread-1": ["claudeWork"] });
    expect(forkWorkspaceGuardHasException(added, "thread-1", "claudeWork")).toBe(true);
    expect(withForkWorkspaceGuardException(added, "thread-1", "claudeWork", false)).toEqual({
      "thread-1": null,
    });
  });
});

describe("ProviderInstanceConfig workspaceGuard", () => {
  it("decodes and round-trips allow and deny roots", () => {
    const decoded = decodeInstance({
      driver: "claudeAgent",
      workspaceGuard: { allow: [PAG], deny: ["D:\\private"] },
    });
    expect(decoded.workspaceGuard).toEqual({ allow: [PAG], deny: ["D:\\private"] });
    expect(encodeInstance(decoded)).toMatchObject({
      workspaceGuard: { allow: [PAG], deny: ["D:\\private"] },
    });
  });
});
