import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  evaluateForkWorkspaceGuard,
  readForkWorkspaceGuard,
  type ForkWorkspaceGuardVerdict,
} from "@t3tools/contracts/forkWorkspaceGuard";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../../config.ts";
import type { ProjectStoreV2Error } from "../../orchestration-v2/ProjectStore.ts";
import type { ProjectOperationError } from "../../project/ProjectService.ts";
import type * as ServerSettings from "../../serverSettings.ts";

export interface ForkWorkspaceGuardDeps {
  readonly settings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">;
  /** Reads only the workspace root, so the project service and the v2 project store both fit. */
  readonly projects: {
    readonly getById: (
      projectId: ProjectId,
      options: { readonly includeDeleted: boolean },
    ) => Effect.Effect<
      Option.Option<{ readonly workspaceRoot: string }>,
      ProjectOperationError | ProjectStoreV2Error
    >;
  };
  /** The T3 data folders. Without them, the check reads `ServerConfig` from the context. */
  readonly paths?: Pick<ServerConfig.ServerConfig["Service"], "baseDir" | "worktreesDir">;
}

export class ForkWorkspaceGuardRefusedError extends Schema.TaggedError<ForkWorkspaceGuardRefusedError>()(
  "ForkWorkspaceGuardRefusedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

export const isForkWorkspaceGuardRefusedError = Schema.is(ForkWorkspaceGuardRefusedError);

const UNREADABLE_SETTINGS =
  "The server settings cannot be read, so the workspace guard refuses this run. Try again.";

/** Checks the guard of `instanceId` for a thread workspace. Unreadable settings refuse the run. */
export const forkCheckWorkspaceGuard: (
  deps: ForkWorkspaceGuardDeps,
  input: {
    readonly instanceId: string;
    readonly threadId?: string | undefined;
    readonly projectId: ProjectId | null;
    readonly worktreePath?: string | null | undefined;
    readonly cwd?: string | null | undefined;
  },
) => Effect.Effect<ForkWorkspaceGuardVerdict> = Effect.fn("fork.workspaceGuard.check")(
  function* (deps, input) {
    const settings = yield* deps.settings.getSettings;
    if (readForkWorkspaceGuard(settings, input.instanceId) === undefined) {
      return { type: "allowed", exception: false } satisfies ForkWorkspaceGuardVerdict;
    }
    const config =
      deps.paths ?? Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
    const project =
      input.projectId === null
        ? undefined
        : Option.getOrUndefined(
            yield* deps.projects
              .getById(input.projectId, { includeDeleted: true })
              .pipe(Effect.orElseSucceed(() => Option.none())),
          );
    return evaluateForkWorkspaceGuard({
      settings,
      instanceId: input.instanceId,
      threadId: input.threadId,
      projectRoot: project?.workspaceRoot ?? null,
      worktreePath: input.worktreePath,
      cwd: input.cwd,
      worktreesDir: config?.worktreesDir,
      scratchRoot: config?.baseDir === undefined ? undefined : `${config.baseDir}/scratch`,
    });
  },
  (effect, _deps, input) =>
    effect.pipe(
      Effect.orElseSucceed((): ForkWorkspaceGuardVerdict => ({
        type: "refused",
        rule: "invalid",
        instanceId: input.instanceId,
        workspace: null,
        message: UNREADABLE_SETTINGS,
      })),
    ),
);

/** The early check of a launch: unreadable settings pass here, because the turn start refuses them. */
export const forkCheckWorkspaceGuardEarly = (
  deps: ForkWorkspaceGuardDeps,
  input: Parameters<typeof forkCheckWorkspaceGuard>[1],
): Effect.Effect<ForkWorkspaceGuardVerdict> =>
  deps.settings.getSettings.pipe(
    Effect.matchEffect({
      onFailure: () =>
        Effect.succeed<ForkWorkspaceGuardVerdict>({ type: "allowed", exception: false }),
      onSuccess: () => forkCheckWorkspaceGuard(deps, input),
    }),
  );

export const forkWorkspaceGuardTurnItem = (message: string) =>
  ({
    type: "error",
    title: "Workspace guard refused this run",
    failure: makeProviderFailure({ class: "validation_error", message }),
  }) satisfies Pick<
    Extract<OrchestrationV2TurnItem, { type: "error" }>,
    "type" | "title" | "failure"
  >;

/** Fails an MCP tool call with the refusal text when the guard refuses the workspace. */
export const forkAssertWorkspaceGuard = (
  deps: ForkWorkspaceGuardDeps,
  input: Parameters<typeof forkCheckWorkspaceGuard>[1],
  failure: (code: OrchestratorMcpFailure["code"], message: string) => OrchestratorMcpFailure,
): Effect.Effect<void, OrchestratorMcpFailure> =>
  forkCheckWorkspaceGuard(deps, input).pipe(
    Effect.flatMap((verdict) =>
      verdict.type === "refused"
        ? Effect.fail(failure("invalid_request", verdict.message))
        : Effect.void,
    ),
  );
