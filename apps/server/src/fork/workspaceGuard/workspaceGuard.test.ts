import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerConfig from "../../config.ts";
import {
  forkCheckWorkspaceGuard,
  forkCheckWorkspaceGuardEarly,
  forkWorkspaceGuardTurnItem,
  type ForkWorkspaceGuardDeps,
} from "./workspaceGuard.ts";

const PAG = "E:/Projects/Opened/@pag";
const pagProject = ProjectId.make("project-pag");
const homeProject = ProjectId.make("project-home");
const thread = ThreadId.make("thread-1");

const makeDeps = (
  exceptions: Record<string, ReadonlyArray<string>> = {},
  settingsFail = false,
): ForkWorkspaceGuardDeps => ({
  settings: {
    getSettings: settingsFail
      ? Effect.fail(new Error("unreadable") as never)
      : Effect.succeed({
          providerInstances: {
            claudeAgent: { driver: "claudeAgent", workspaceGuard: { deny: [PAG] } },
            claudeWork: {
              driver: "claudeAgent",
              displayName: "Work",
              workspaceGuard: { allow: [PAG] },
            },
          },
          forkWorkspaceGuardExceptions: exceptions,
        } as unknown as ServerSettings),
  },
  projects: {
    getById: (projectId) =>
      Effect.succeed(
        projectId === pagProject
          ? Option.some({ workspaceRoot: `${PAG}/api` } as never)
          : projectId === homeProject
            ? Option.some({ workspaceRoot: "E:/Projects/Opened/@yhive" } as never)
            : Option.none(),
      ),
  },
});

describe("forkCheckWorkspaceGuard", () => {
  it.effect("refuses a Work thread in a personal project and allows it with an exception", () =>
    Effect.gen(function* () {
      const refused = yield* forkCheckWorkspaceGuard(makeDeps(), {
        instanceId: "claudeWork",
        threadId: thread,
        projectId: homeProject,
        worktreePath: null,
      });
      expect(refused).toMatchObject({ type: "refused", rule: "allow" });
      const allowed = yield* forkCheckWorkspaceGuard(makeDeps({ [thread]: ["claudeWork"] }), {
        instanceId: "claudeWork",
        threadId: thread,
        projectId: homeProject,
        worktreePath: null,
      });
      expect(allowed).toEqual({ type: "allowed", exception: true });
    }),
  );

  it.effect("treats a missing project as No project", () =>
    Effect.gen(function* () {
      const verdict = yield* forkCheckWorkspaceGuard(makeDeps(), {
        instanceId: "claudeWork",
        projectId: ProjectId.make("gone"),
      });
      expect(verdict).toMatchObject({ type: "refused", workspace: null });
    }),
  );

  it.effect("resolves T3 worktrees to their project with the server config", () =>
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const verdict = yield* forkCheckWorkspaceGuard(makeDeps(), {
        instanceId: "claudeWork",
        projectId: pagProject,
        worktreePath: `${config.worktreesDir}/api/feature`,
      });
      expect(verdict).toEqual({ type: "allowed", exception: false });
    }).pipe(
      Effect.provide(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-guard-" }).pipe(
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
  );

  it.effect("fails closed when the settings cannot be read", () =>
    Effect.gen(function* () {
      const verdict = yield* forkCheckWorkspaceGuard(makeDeps({}, true), {
        instanceId: "claudeAgent",
        projectId: homeProject,
      });
      expect(verdict).toMatchObject({ type: "refused", rule: "invalid" });
    }),
  );

  it.effect("lets the early launch check pass when the settings cannot be read", () =>
    Effect.gen(function* () {
      const verdict = yield* forkCheckWorkspaceGuardEarly(makeDeps({}, true), {
        instanceId: "claudeAgent",
        projectId: homeProject,
      });
      expect(verdict).toEqual({ type: "allowed", exception: false });
    }),
  );

  it("builds a turn error item with the refusal text", () => {
    const item = forkWorkspaceGuardTurnItem("Instance cannot run here.");
    expect(item.type).toBe("error");
    expect(item.title).toBe("Workspace guard refused this run");
    expect(item.failure.message).toBe("Instance cannot run here.");
  });
});
