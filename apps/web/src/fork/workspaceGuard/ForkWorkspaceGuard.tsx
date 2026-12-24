/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  withForkWorkspaceGuardException,
  type ForkWorkspaceGuardSettings,
} from "@t3tools/contracts/forkWorkspaceGuard";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { ShieldAlertIcon } from "lucide-react";

import { registerThreadOverlay } from "~/components/chat/threadOverlayRetention";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { type ProviderInstanceEntry, shouldShowInstanceBadge } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  forkGuardBadge,
  forkGuardDialogTitle,
  forkThreadGuardVerdict,
} from "./workspaceGuard.logic";

interface GuardContext {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string | null;
  readonly threadId: string | null;
  readonly instanceId: string | null;
  readonly project: { readonly workspaceRoot: string; readonly isScratch?: boolean } | null;
}

interface DialogEntry {
  readonly threadKey: string;
  readonly threadId: string;
  readonly instanceId: string;
  readonly workspace: string | null;
  readonly resend: (() => void) | null;
}

const guardDialogAtom = Atom.make<DialogEntry | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("fork:workspace-guard-dialog"),
);

registerThreadOverlay((shown) => {
  const entry = appAtomRegistry.get(guardDialogAtom);
  if (entry !== null && !shown(entry.threadKey)) appAtomRegistry.set(guardDialogAtom, null);
});

const closeDialog = () => appAtomRegistry.set(guardDialogAtom, null);

function useGuardSettings(environmentId: EnvironmentId): ForkWorkspaceGuardSettings {
  const providerInstances = useEnvironmentSettings(environmentId, (s) => s.providerInstances);
  const forkWorkspaceGuardExceptions = useEnvironmentSettings(
    environmentId,
    (s) => s.forkWorkspaceGuardExceptions,
  );
  return { providerInstances, forkWorkspaceGuardExceptions };
}

function useSetException(environmentId: EnvironmentId, settings: ForkWorkspaceGuardSettings) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  return (threadId: string, instanceId: string, enabled: boolean, onSaved?: () => void) =>
    updateSettings(
      {
        forkWorkspaceGuardExceptions: withForkWorkspaceGuardException(
          settings.forkWorkspaceGuardExceptions,
          threadId,
          instanceId,
          enabled,
        ),
      },
      onSaved === undefined ? undefined : { onSaved },
    );
}

/** Wraps the composer send: a send the soft rule refuses opens the exception dialog instead. */
export function useForkWorkspaceGuardSend<Rest extends ReadonlyArray<unknown>>(
  send: (event?: { preventDefault: () => void }, ...rest: Rest) => void,
  context: Omit<GuardContext, "instanceId"> & {
    /** Called at send time: the instance this send runs on. */
    readonly resolveInstanceId: () => string | null;
  },
) {
  const settings = useGuardSettings(context.environmentId);
  return (event?: { preventDefault: () => void }, ...rest: Rest) => {
    const instanceId = context.resolveInstanceId();
    const verdict = forkThreadGuardVerdict({ settings, ...context, instanceId });
    if (
      verdict?.type !== "refused" ||
      verdict.rule !== "allow" ||
      context.threadKey === null ||
      context.threadId === null ||
      instanceId === null
    ) {
      send(event, ...rest);
      return;
    }
    event?.preventDefault();
    appAtomRegistry.set(guardDialogAtom, {
      threadKey: context.threadKey,
      threadId: context.threadId,
      instanceId,
      workspace: verdict.workspace,
      resend: () => send(undefined, ...rest),
    });
  };
}

export function ForkWorkspaceGuardDialogHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string | null;
}) {
  const entry = useAtomValue(guardDialogAtom);
  const settings = useGuardSettings(props.environmentId);
  const setException = useSetException(props.environmentId, settings);
  const open = entry !== null && props.threadKey !== null && entry.threadKey === props.threadKey;
  return (
    <AlertDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) closeDialog();
      }}
    >
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {entry === null ? null : forkGuardDialogTitle(settings, entry.instanceId)}
          </AlertDialogTitle>
          <AlertDialogDescription>
            This thread works in {entry?.workspace ?? "No project"}, which is outside the folders of
            this instance. An exception lets this thread run there. It applies to this thread and
            this instance only. You can remove it from the instance badge in the thread header.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
          <Button
            variant="destructive"
            onClick={() => {
              if (entry === null) return;
              closeDialog();
              setException(entry.threadId, entry.instanceId, true, entry.resend ?? undefined);
            }}
          >
            {entry?.resend === null ? "Add exception" : "Add exception and send"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}

export function ForkWorkspaceGuardBadge(props: GuardContext) {
  const settings = useGuardSettings(props.environmentId);
  const setException = useSetException(props.environmentId, settings);
  const verdict = forkThreadGuardVerdict({ settings, ...props });
  const badge =
    verdict === null || props.instanceId === null
      ? null
      : forkGuardBadge(settings, props.instanceId, props.threadId, verdict);
  if (badge === null || props.instanceId === null) return null;
  const { instanceId, threadId, threadKey } = props;
  const variant = badge.tone === "error" ? "error" : badge.tone;
  const content = (
    <>
      {badge.tone === "outline" ? null : <ShieldAlertIcon aria-hidden="true" className="size-3" />}
      {badge.label}
    </>
  );
  if (badge.action === null || threadId === null || threadKey === null) {
    return (
      <Badge variant={variant} size="sm" title={badge.detail} data-fork-instance-badge="">
        {content}
      </Badge>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={
          <Badge
            render={<button type="button" />}
            variant={variant}
            size="sm"
            title={badge.detail}
            data-fork-instance-badge=""
          />
        }
      >
        {content}
      </MenuTrigger>
      <MenuPopup align="end">
        {badge.action === "add-exception" ? (
          <MenuItem
            onClick={() =>
              appAtomRegistry.set(guardDialogAtom, {
                threadKey,
                threadId,
                instanceId,
                workspace: verdict?.type === "refused" ? verdict.workspace : null,
                resend: null,
              })
            }
          >
            Allow outside workspace
          </MenuItem>
        ) : (
          <MenuItem onClick={() => setException(threadId, instanceId, false)}>
            Remove exception
          </MenuItem>
        )}
      </MenuPopup>
    </Menu>
  );
}

/** The instance name beside the composer model picker, when the model alone does not tell it. */
export function ForkComposerInstanceName(props: {
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
  readonly instanceId: string;
}) {
  const entry = props.entries.find((candidate) => candidate.instanceId === props.instanceId);
  return entry === undefined || !shouldShowInstanceBadge(entry, props.entries) ? null : (
    <Badge variant="outline" size="sm" className="shrink-0" data-fork-composer-instance="">
      {entry.displayName}
    </Badge>
  );
}
