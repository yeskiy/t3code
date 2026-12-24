import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import {
  layerImportPersistence,
  makeForkImportStack,
  stackProject,
} from "./importStack.testkit.ts";
import {
  CODEX_THREAD_ID,
  SESSION_ID,
  claudeInstance,
  claudeSession,
  codexInstance,
  codexRollout,
  codexRolloutName,
  instanceId,
  makeTempDir,
  seedImportedThread,
  writeFixture,
} from "./sessionImport.testkit.ts";
import { forkImportMode, forkSuggestInstance, forkSuggestProject } from "./targets.ts";

const project = (id: string, workspaceRoot: string) => ({
  projectId: ProjectId.make(id),
  workspaceRoot,
});

it.layer(NodeServices.layer)("session import targets", (it) => {
  describe("forkSuggestProject", () => {
    it.effect("picks the deepest project root that holds the cwd", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        expect(
          yield* forkSuggestProject(path.join(tmp, "a", "b", "c"), [
            project("a", path.join(tmp, "a")),
            project("b", path.join(tmp, "a", "b")),
          ]),
        ).toBe("b");
      }).pipe(Effect.scoped),
    );

    it.effect("suggests the project of the main checkout for a linked worktree", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        writeFixture(
          path.join(tmp, "wt", ".git"),
          `gitdir: ${path.join(tmp, "main", ".git", "worktrees", "wt")}\n`,
        );
        writeFixture(path.join(tmp, "main", ".git", "HEAD"), "ref: refs/heads/main\n");
        expect(
          yield* forkSuggestProject(path.join(tmp, "wt", "pkg"), [
            project("main", path.join(tmp, "main")),
          ]),
        ).toBe("main");
      }).pipe(Effect.scoped),
    );

    it.effect("gives null when no project holds the cwd", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        expect(
          yield* forkSuggestProject(path.join(tmp, "x"), [project("a", path.join(tmp, "a"))]),
        ).toBeNull();
      }).pipe(Effect.scoped),
    );
  });

  it.effect("forkImportMode copies a Claude session only for a folder outside the root", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const tmp = yield* makeTempDir();
      const targetRoot = path.join(tmp, "a");
      const mode = (provider: "claudeAgent" | "codex", cwd: string) =>
        forkImportMode({ provider, cwd, targetRoot });
      expect(yield* mode("claudeAgent", targetRoot)).toBe("in-place");
      expect(yield* mode("claudeAgent", path.join(targetRoot, "pkg"))).toBe("in-place");
      expect(yield* mode("claudeAgent", path.join(tmp, "b"))).toBe("copy");
      expect(yield* mode("codex", path.join(tmp, "b"))).toBe("in-place");
    }).pipe(Effect.scoped),
  );

  it.effect("forkSuggestInstance prefers an allowed instance, the default first", () =>
    Effect.gen(function* () {
      const instances = [instanceId("claudeWork"), instanceId("claudeAgent")];
      const suggest = (refused: ReadonlyArray<string>) =>
        forkSuggestInstance({
          provider: "claudeAgent",
          instances,
          allowed: (id) => Effect.succeed(!refused.includes(id)),
        });
      expect(yield* suggest(["claudeAgent"])).toBe("claudeWork");
      expect(yield* suggest([])).toBe("claudeAgent");
      expect(yield* suggest(["claudeAgent", "claudeWork"])).toBe("claudeAgent");
    }),
  );

  describe("resolve", () => {
    const resolveOne = (
      stack: Effect.Success<ReturnType<typeof makeForkImportStack>>,
      item: { readonly instanceId: string; readonly projectId: string },
    ) =>
      Effect.gen(function* () {
        const rows = yield* stack.service.catalog({}).pipe(
          Stream.runCollect,
          Effect.map((events) =>
            Array.from(events).flatMap((event) => (event.type === "rows" ? event.rows : [])),
          ),
        );
        const result = yield* stack.service.resolve({
          items: [
            {
              key: rows[0]!.key,
              instanceId: instanceId(item.instanceId),
              projectId: ProjectId.make(item.projectId),
            },
          ],
        });
        return { row: rows[0]!, resolved: result.items[0]! };
      });

    it.effect("shows the guard refusal of the chosen instance", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        const pag = path.join(tmp, "ws", "@pag");
        const app = path.join(pag, "app");
        writeFixture(
          path.join(tmp, "claude", "projects", "x", `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: app }),
        );
        const stack = yield* makeForkImportStack({
          home: tmp,
          providerInstances: {
            [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude"), {
              workspaceGuard: { deny: [pag] },
            }),
          },
          projects: [stackProject("app", app)],
        });
        const { row, resolved } = yield* resolveOne(stack, {
          instanceId: "claudeAgent",
          projectId: "app",
        });
        expect(row.suggestedProjectId).toBe("app");
        expect(resolved).toMatchObject({
          targetRoot: app,
          mode: "in-place",
          guard: { type: "refused" },
          blocked: false,
        });
        expect(resolved.guard.type === "refused" && resolved.guard.message).toContain(pag);
      }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
    );

    it.effect("blocks an instance that cannot see the session file", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        writeFixture(
          path.join(tmp, "claude", "projects", "x", `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: path.join(tmp, "a") }),
        );
        const stack = yield* makeForkImportStack({
          home: tmp,
          providerInstances: {
            [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
            [instanceId("claudeWork")]: claudeInstance(path.join(tmp, "claude-pag")),
          },
          projects: [stackProject("a", path.join(tmp, "a"))],
        });
        const { resolved } = yield* resolveOne(stack, { instanceId: "claudeWork", projectId: "a" });
        expect(resolved).toMatchObject({
          problems: ["This instance cannot see the session file."],
          blocked: true,
        });
      }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
    );

    it.effect("copies a Claude session that another project already imported", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        const filePath = writeFixture(
          path.join(tmp, "claude", "projects", "x", `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: path.join(tmp, "a") }),
        );
        yield* seedImportedThread({
          filePath,
          provider: "claudeAgent",
          instanceId: instanceId("claudeAgent"),
          sessionId: SESSION_ID,
          projectId: ProjectId.make("Old project"),
        });
        const stack = yield* makeForkImportStack({
          home: tmp,
          providerInstances: {
            [instanceId("claudeAgent")]: claudeInstance(path.join(tmp, "claude")),
          },
          projects: [
            stackProject("Old project", path.join(tmp, "a")),
            stackProject("b", path.join(tmp, "b")),
          ],
        });
        const { resolved } = yield* resolveOne(stack, {
          instanceId: "claudeAgent",
          projectId: "b",
        });
        expect(resolved).toMatchObject({
          mode: "copy",
          problems: [
            "Already imported into Old project. A new import makes a second thread from a copy.",
          ],
          blocked: false,
        });
      }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
    );

    it.effect("blocks a Codex session that another project already imported", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        const filePath = writeFixture(
          path.join(tmp, "codex", "sessions", "2026", "08", "24", codexRolloutName()),
          codexRollout({ cwd: path.join(tmp, "a") }),
        );
        yield* seedImportedThread({
          filePath,
          provider: "codex",
          instanceId: instanceId("codex"),
          sessionId: CODEX_THREAD_ID,
          projectId: ProjectId.make("Old project"),
        });
        const stack = yield* makeForkImportStack({
          home: tmp,
          providerInstances: { [instanceId("codex")]: codexInstance(path.join(tmp, "codex")) },
          projects: [
            stackProject("Old project", path.join(tmp, "a")),
            stackProject("b", path.join(tmp, "b")),
          ],
        });
        const { resolved } = yield* resolveOne(stack, { instanceId: "codex", projectId: "b" });
        expect(resolved).toMatchObject({
          mode: "in-place",
          problems: [
            "Already imported into Old project. A Codex or Pi session can be in one project only.",
          ],
          blocked: true,
        });
      }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
    );

    it.effect("notes a session above the history limit without a block", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const tmp = yield* makeTempDir();
        writeFixture(
          path.join(tmp, "claude", "projects", "x", `${SESSION_ID}.jsonl`),
          claudeSession({ cwd: path.join(tmp, "a") }),
        );
        const stack = yield* makeForkImportStack({
          home: tmp,
          providerInstances: {
            [instanceId("claudeAgent")]: {
              ...claudeInstance(path.join(tmp, "claude")),
              driver: ProviderDriverKind.make("claudeAgent"),
            },
          },
          projects: [stackProject("a", path.join(tmp, "a"))],
          options: { maxHistoryBytes: 64 },
        });
        const { resolved } = yield* resolveOne(stack, {
          instanceId: "claudeAgent",
          projectId: "a",
        });
        expect(resolved).toMatchObject({
          mode: "in-place",
          guard: { type: "allowed" },
          problems: [
            "Larger than 64 bytes. T3 shows the last 200 messages. The agent keeps the full session.",
          ],
          blocked: false,
        });
      }).pipe(Effect.scoped, Effect.provide(layerImportPersistence)),
    );
  });
});
