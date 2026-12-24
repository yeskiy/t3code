/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import {
  evaluateForkWorkspaceGuard,
  forkWorkspaceGuardHasException,
  readForkWorkspaceGuard,
  type ForkWorkspaceGuardSettings,
  type ForkWorkspaceGuardVerdict,
} from "@t3tools/contracts/forkWorkspaceGuard";

export interface ForkGuardBadge {
  readonly label: string;
  readonly tone: "outline" | "warning" | "error";
  readonly detail: string;
  readonly action: "add-exception" | "remove-exception" | null;
}

const instanceName = (settings: ForkWorkspaceGuardSettings, instanceId: string) =>
  (Object.hasOwn(settings.providerInstances, instanceId)
    ? settings.providerInstances[instanceId]?.displayName
    : undefined) ?? instanceId;

/** Client view of the server guard. The server also resolves T3 worktrees, so it stays the authority. */
export function forkThreadGuardVerdict(input: {
  readonly settings: ForkWorkspaceGuardSettings;
  readonly instanceId: string | null;
  readonly threadId: string | null;
  readonly project: { readonly workspaceRoot: string; readonly isScratch?: boolean } | null;
}): ForkWorkspaceGuardVerdict | null {
  if (input.instanceId === null) return null;
  return evaluateForkWorkspaceGuard({
    settings: input.settings,
    instanceId: input.instanceId,
    threadId: input.threadId ?? undefined,
    projectRoot:
      input.project === null || input.project.isScratch === true
        ? null
        : input.project.workspaceRoot,
  });
}

export function forkGuardBadge(
  settings: ForkWorkspaceGuardSettings,
  instanceId: string,
  threadId: string | null,
  verdict: ForkWorkspaceGuardVerdict,
): ForkGuardBadge | null {
  const name = instanceName(settings, instanceId);
  const hasException = forkWorkspaceGuardHasException(
    settings.forkWorkspaceGuardExceptions,
    threadId ?? undefined,
    instanceId,
  );
  if (verdict.type === "refused") {
    return {
      label: verdict.rule === "allow" ? `${name}: blocked here` : `${name}: denied here`,
      tone: "error",
      detail: verdict.message,
      action: verdict.rule === "allow" ? "add-exception" : hasException ? "remove-exception" : null,
    };
  }
  if (verdict.exception) {
    return {
      label: `${name}: exception`,
      tone: "warning",
      detail: `This thread runs on ${name} outside the workspace folders of this instance, because you added an exception. Remove the exception to apply the rule again.`,
      action: "remove-exception",
    };
  }
  const configured =
    Object.hasOwn(settings.providerInstances, instanceId) &&
    (settings.providerInstances[instanceId]?.displayName !== undefined ||
      readForkWorkspaceGuard(settings, instanceId) !== undefined);
  return configured
    ? { label: name, tone: "outline", detail: `This thread runs on ${name}.`, action: null }
    : null;
}

export function forkGuardDialogTitle(settings: ForkWorkspaceGuardSettings, instanceId: string) {
  const folders = (readForkWorkspaceGuard(settings, instanceId)?.allow ?? [])
    .map((root) => root.replaceAll("\\", "/").replace(/\/+$/, "").split("/").at(-1) ?? root)
    .join(", ");
  return `Run this thread on ${instanceName(settings, instanceId)} outside ${folders === "" ? "its workspace folders" : folders}?`;
}
