import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isSameOrInsideProjectPath, normalizeProjectPathForComparison } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { parseGitfileTarget } from "../../project/worktreeContainer.ts";
import { forkCompareInstanceIds } from "./instanceHomes.ts";

export interface ForkProjectRoot {
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
}

const LINKED_WORKTREE_GITDIR = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/;

const ancestors = (path: Path.Path, directory: string): ReadonlyArray<string> =>
  path.dirname(directory) === directory
    ? [directory]
    : [directory, ...ancestors(path, path.dirname(directory))];

/** The main checkout of the linked worktree that holds `cwd`, or none. */
const forkMainCheckout = Effect.fn("fork.sessionImport.mainCheckout")(function* (cwd: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const withGit = yield* Effect.findFirst(ancestors(path, path.resolve(cwd)), (directory) =>
    fileSystem.exists(path.join(directory, ".git")).pipe(Effect.orElseSucceed(() => false)),
  );
  if (Option.isNone(withGit)) return Option.none<string>();
  const gitPath = path.join(withGit.value, ".git");
  const info = yield* fileSystem.stat(gitPath).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") return Option.none<string>();
  const target = parseGitfileTarget(
    yield* fileSystem.readFileString(gitPath).pipe(Effect.orElseSucceed(() => "")),
  );
  return Option.fromNullishOr(
    target === undefined
      ? undefined
      : LINKED_WORKTREE_GITDIR.exec(path.resolve(withGit.value, target))?.[1],
  );
});

const deepestProject = (target: string, projects: ReadonlyArray<ForkProjectRoot>) =>
  projects
    .filter((project) => isSameOrInsideProjectPath(project.workspaceRoot, target))
    .toSorted(
      (left, right) =>
        normalizeProjectPathForComparison(right.workspaceRoot).length -
        normalizeProjectPathForComparison(left.workspaceRoot).length,
    )[0]?.projectId ?? null;

/** The deepest project root that holds the cwd, else the project of the linked worktree's main checkout. */
export const forkSuggestProject = Effect.fn("fork.sessionImport.suggestProject")(function* (
  cwd: string | null,
  projects: ReadonlyArray<ForkProjectRoot>,
) {
  if (cwd === null) return null;
  const direct = deepestProject(cwd, projects);
  if (direct !== null) return direct;
  const main = yield* forkMainCheckout(cwd);
  return Option.isSome(main) ? deepestProject(main.value, projects) : null;
});

/** "in-place" when the cwd is the root, under it, or a linked worktree of it. "copy" otherwise. */
export const forkImportMode = Effect.fn("fork.sessionImport.importMode")(function* (input: {
  readonly provider: AgentSessionSource;
  readonly cwd: string | null;
  readonly targetRoot: string;
}) {
  if (input.provider !== "claudeAgent") return "in-place" as const;
  if (input.cwd === null) return "copy" as const;
  if (isSameOrInsideProjectPath(input.targetRoot, input.cwd)) return "in-place" as const;
  const main = yield* forkMainCheckout(input.cwd);
  return Option.isSome(main) && isSameOrInsideProjectPath(input.targetRoot, main.value)
    ? ("in-place" as const)
    : ("copy" as const);
});

/** The first allowed instance, the driver default first. With none allowed, the first instance. */
export const forkSuggestInstance = Effect.fn("fork.sessionImport.suggestInstance")(function* <
  E,
  R,
>(input: {
  readonly provider: AgentSessionSource;
  readonly instances: ReadonlyArray<ProviderInstanceId>;
  readonly allowed: (instanceId: ProviderInstanceId) => Effect.Effect<boolean, E, R>;
}) {
  const ordered = input.instances.toSorted(forkCompareInstanceIds(input.provider));
  return Option.getOrElse(
    yield* Effect.findFirst(ordered, (instanceId) => input.allowed(instanceId)),
    () => ordered[0]!,
  );
});
