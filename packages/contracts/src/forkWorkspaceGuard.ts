import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ForkAllowedDelegationTargetId } from "./forkDelegationTargets.ts";

export const ForkWorkspaceGuardRoots = Schema.Array(TrimmedNonEmptyString);

export const ForkWorkspaceGuardConfig = Schema.Struct({
  allow: Schema.optionalKey(ForkWorkspaceGuardRoots),
  deny: Schema.optionalKey(ForkWorkspaceGuardRoots),
});
export type ForkWorkspaceGuardConfig = typeof ForkWorkspaceGuardConfig.Type;

export const ForkWorkspaceGuardFields = {
  workspaceGuard: Schema.optionalKey(ForkWorkspaceGuardConfig),
} as const;

export const ForkWorkspaceGuardExceptions = Schema.Record(
  ThreadId,
  Schema.Array(ForkAllowedDelegationTargetId),
);
export type ForkWorkspaceGuardExceptions = typeof ForkWorkspaceGuardExceptions.Type;

export const ForkWorkspaceGuardExceptionsPatch = Schema.Record(
  ThreadId,
  Schema.NullOr(Schema.Array(ForkAllowedDelegationTargetId)),
);
export type ForkWorkspaceGuardExceptionsPatch = typeof ForkWorkspaceGuardExceptionsPatch.Type;

const FORK_WORKSPACE_GUARD_EXCEPTION_ACTION = "Allow outside workspace";

type ExceptionMap = Readonly<Record<string, ReadonlyArray<string> | null | undefined>>;

export interface ForkWorkspaceGuardSettings {
  readonly providerInstances: Readonly<
    Record<
      string,
      | {
          readonly displayName?: string | undefined;
          readonly workspaceGuard?: ForkWorkspaceGuardConfig;
          readonly [field: string]: unknown;
        }
      | undefined
    >
  >;
  readonly forkWorkspaceGuardExceptions?: ExceptionMap;
}

export type ForkWorkspaceGuardVerdict =
  | { readonly type: "allowed"; readonly exception: boolean }
  | {
      readonly type: "refused";
      readonly rule: "deny" | "allow" | "invalid";
      readonly instanceId: string;
      readonly workspace: string | null;
      readonly message: string;
    };

const WINDOWS_ABSOLUTE = /^([a-zA-Z]:([\\/]|$)|[\\/]{2}[^\\/])/;

/** Absolute path in a comparable form: forward slashes, no dot segments, Windows paths lowercased. */
export function normalizeForkGuardPath(raw: string): string | null {
  const value = raw.trim();
  const windows = WINDOWS_ABSOLUTE.test(value);
  if (!windows && !value.startsWith("/")) return null;
  const unc = windows && /^[\\/]{2}/.test(value);
  const floor = unc ? 2 : windows ? 1 : 0;
  const segments = value
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .reduce<ReadonlyArray<string>>(
      (kept, segment) =>
        segment === ".." ? (kept.length > floor ? kept.slice(0, -1) : kept) : kept.concat(segment),
      [],
    );
  const joined = `${unc ? "//" : windows ? "" : "/"}${segments.join("/")}`;
  return windows ? joined.toLowerCase() : joined;
}

export function isForkGuardPathUnder(path: string, root: string): boolean {
  const folder = normalizeForkGuardPath(path);
  const base = normalizeForkGuardPath(root);
  if (folder === null || base === null) return false;
  return folder === base || folder.startsWith(base.endsWith("/") ? base : `${base}/`);
}

export function forkWorkspaceGuardHasException(
  exceptions: ExceptionMap | undefined,
  threadId: string | undefined,
  instanceId: string,
): boolean {
  return threadId !== undefined && (exceptions?.[threadId]?.includes(instanceId) ?? false);
}

/** The settings patch that adds or removes one thread's exception for one instance. */
export function withForkWorkspaceGuardException(
  exceptions: ExceptionMap | undefined,
  threadId: string,
  instanceId: string,
  enabled: boolean,
): ForkWorkspaceGuardExceptionsPatch {
  const current = (exceptions?.[threadId] ?? []).filter((id) => id !== instanceId);
  const next = enabled ? [...current, instanceId] : current;
  return { [threadId]: next.length === 0 ? null : next } as ForkWorkspaceGuardExceptionsPatch;
}

function forkInstanceLabel(settings: ForkWorkspaceGuardSettings, instanceId: string) {
  const name = Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]?.displayName
    : undefined;
  return name === undefined ? `"${instanceId}"` : `"${name}" (${instanceId})`;
}

export function readForkWorkspaceGuard(
  settings: ForkWorkspaceGuardSettings,
  instanceId: string,
): ForkWorkspaceGuardConfig | undefined {
  return Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]?.workspaceGuard
    : undefined;
}

/**
 * Decides if an instance may run in a thread's workspace. A deny root always refuses. Outside the
 * allow roots, only the thread's exception for that instance allows the run.
 */
export function evaluateForkWorkspaceGuard(input: {
  readonly settings: ForkWorkspaceGuardSettings;
  readonly instanceId: string;
  readonly threadId?: string | undefined;
  readonly projectRoot: string | null;
  readonly worktreePath?: string | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly worktreesDir?: string | undefined;
  readonly scratchRoot?: string | undefined;
}): ForkWorkspaceGuardVerdict {
  const guard = readForkWorkspaceGuard(input.settings, input.instanceId);
  if (guard === undefined || (guard.allow === undefined && guard.deny === undefined)) {
    return { type: "allowed", exception: false };
  }
  const label = forkInstanceLabel(input.settings, input.instanceId);
  const refuse = (
    rule: "deny" | "allow" | "invalid",
    workspace: string | null,
    message: string,
  ): ForkWorkspaceGuardVerdict => ({
    type: "refused",
    rule,
    instanceId: input.instanceId,
    workspace,
    message,
  });
  const invalidRoot = [...(guard.allow ?? []), ...(guard.deny ?? [])].find(
    (root) => normalizeForkGuardPath(root) === null,
  );
  if (invalidRoot !== undefined) {
    return refuse(
      "invalid",
      null,
      `The workspace guard of instance ${label} has a folder that is not an absolute path: "${invalidRoot}". Fix providerInstances.${input.instanceId}.workspaceGuard in the settings. Until then, this instance does not run.`,
    );
  }
  const workspacePaths = [input.projectRoot, input.worktreePath ?? null, input.cwd ?? null].filter(
    (path): path is string => path !== null && path.trim() !== "",
  );
  const denied = workspacePaths
    .flatMap((path) =>
      (guard.deny ?? [])
        .filter((root) => isForkGuardPathUnder(path, root))
        .map((root) => ({ path, root })),
    )
    .at(0);
  if (denied !== undefined) {
    return refuse(
      "deny",
      denied.path,
      `Instance ${label} cannot run in ${denied.path}. Its workspace guard denies the folder ${denied.root}. This rule has no exception. Switch the thread to another instance.`,
    );
  }
  if (guard.allow === undefined) return { type: "allowed", exception: false };
  const allow = guard.allow;
  const inScratch =
    input.projectRoot !== null &&
    input.scratchRoot !== undefined &&
    isForkGuardPathUnder(input.projectRoot, input.scratchRoot);
  const projectRoot = inScratch ? null : input.projectRoot;
  const belongsToProject = (path: string) =>
    projectRoot !== null &&
    (isForkGuardPathUnder(path, projectRoot) ||
      (input.worktreesDir !== undefined && isForkGuardPathUnder(path, input.worktreesDir)));
  const outside =
    projectRoot === null
      ? null
      : [projectRoot, input.worktreePath ?? null, input.cwd ?? null]
          .filter((path): path is string => path !== null && path.trim() !== "")
          .find(
            (path) =>
              !allow.some((root) => isForkGuardPathUnder(path, root)) &&
              !(path !== projectRoot && belongsToProject(path)),
          );
  if (projectRoot !== null && outside === undefined) return { type: "allowed", exception: false };
  if (
    forkWorkspaceGuardHasException(
      input.settings.forkWorkspaceGuardExceptions,
      input.threadId,
      input.instanceId,
    )
  ) {
    return { type: "allowed", exception: true };
  }
  const workspace = outside ?? null;
  const roots = allow.length === 0 ? "no folder" : allow.join(", ");
  return refuse(
    "allow",
    workspace,
    `Instance ${label} runs only in ${roots}. This thread works in ${workspace ?? "No project"}, which is outside these folders. To run this thread on this instance, select the instance badge in the thread header, then "${FORK_WORKSPACE_GUARD_EXCEPTION_ACTION}". You can also switch the thread to another instance.`,
  );
}
