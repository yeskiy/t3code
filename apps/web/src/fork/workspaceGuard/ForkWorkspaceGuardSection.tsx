/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkWorkspaceGuardConfig,
  withForkWorkspaceGuardException,
} from "@t3tools/contracts/forkWorkspaceGuard";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ChevronDownIcon, FolderIcon, PlusIcon, XIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { SaveMark, type SaveResult, useSaveFeedback } from "~/components/settings/SaveFeedback";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { readLocalApi } from "~/localApi";
import { useProjects, useVisibleThreadShells } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { ForkGuardFolderDialog } from "./ForkGuardFolderDialog";
import {
  addForkGuardRoot,
  type ForkGuardList,
  forkGuardExceptionThreadIds,
  removeForkGuardRoot,
} from "./workspaceGuardSettings.logic";

export interface ForkGuardProjectOption {
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface ForkGuardExceptionRow {
  readonly threadId: string;
  readonly title: string | null;
  readonly project: string | null;
}

const LISTS: ReadonlyArray<{
  readonly list: ForkGuardList;
  readonly title: string;
  readonly description: string;
  readonly empty: string;
}> = [
  {
    list: "deny",
    title: "Deny",
    description: "Hard rule. This instance never runs in these folders, with no exception",
    empty: "No denied folders",
  },
  {
    list: "allow",
    title: "Allow",
    description: "This instance runs only in these folders, unless a thread has an exception",
    empty: "No allow rule. This instance runs in any folder that is not denied",
  },
];

/** The settings block itself, with its data passed in. */
export function ForkWorkspaceGuardFields({
  idPrefix,
  guard,
  projects,
  exceptions,
  canChooseFolder,
  onCommit,
  onChooseFolder,
  onBrowseFolder,
  onRemoveException,
}: {
  readonly idPrefix: string;
  readonly guard: ForkWorkspaceGuardConfig | undefined;
  readonly projects: ReadonlyArray<ForkGuardProjectOption>;
  readonly exceptions: ReadonlyArray<ForkGuardExceptionRow>;
  readonly canChooseFolder: boolean;
  readonly onCommit: (next: ForkWorkspaceGuardConfig | undefined) => SaveResult;
  /** Opens the native picker; resolves to the picked path or null. */
  readonly onChooseFolder: () => Promise<string | null>;
  /** Opens the folder dialog; its result goes through the add callback. */
  readonly onBrowseFolder: (list: ForkGuardList, add: (path: string) => string | null) => void;
  readonly onRemoveException: (threadId: string) => void;
}) {
  const [errors, setErrors] = useState<Partial<Record<ForkGuardList, string>>>({});
  const saves = { allow: useSaveFeedback(), deny: useSaveFeedback() };
  const commit = (list: ForkGuardList, next: ForkWorkspaceGuardConfig | undefined) =>
    saves[list].track(onCommit(next));
  const add = (list: ForkGuardList, path: string): string | null => {
    const result = addForkGuardRoot(guard, list, path);
    setErrors((current) => ({
      ...current,
      [list]: result.kind === "error" ? result.message : undefined,
    }));
    if (result.kind === "ok") commit(list, result.guard);
    return result.kind === "error" ? result.message : null;
  };

  return (
    <SettingsSection
      id={`${idPrefix}-workspace-guard`}
      title="Workspace guard"
      description="Limits the project folders where this instance can run. Folders include their subfolders"
    >
      {LISTS.map(({ list, title, description, empty }) => {
        const roots = guard?.[list];
        return (
          <SettingsRow
            key={list}
            title={
              <>
                {title}
                <SaveMark status={saves[list].status} />
              </>
            }
            description={description}
            control={
              <Menu>
                <MenuTrigger
                  render={
                    <Button size="sm" variant="outline" aria-label={`Add a folder to ${title}`} />
                  }
                >
                  <PlusIcon aria-hidden />
                  Add folder
                  <ChevronDownIcon aria-hidden className="opacity-60" />
                </MenuTrigger>
                <MenuPopup align="end" className="max-w-96">
                  {projects.length > 0 ? (
                    <MenuGroup>
                      <MenuGroupLabel>Add project</MenuGroupLabel>
                      {projects.map((project) => (
                        <MenuItem
                          key={project.workspaceRoot}
                          onClick={() => add(list, project.workspaceRoot)}
                        >
                          <FolderIcon aria-hidden />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{project.title}</span>
                            <span className="block truncate font-mono text-2xs text-muted-foreground">
                              {project.workspaceRoot}
                            </span>
                          </span>
                        </MenuItem>
                      ))}
                    </MenuGroup>
                  ) : null}
                  {projects.length > 0 ? <MenuSeparator /> : null}
                  <MenuItem
                    onClick={() => {
                      if (!canChooseFolder) {
                        onBrowseFolder(list, (path) => add(list, path));
                        return;
                      }
                      void onChooseFolder().then((path) => {
                        if (path !== null) add(list, path);
                      });
                    }}
                  >
                    Choose folder
                  </MenuItem>
                  <MenuItem onClick={() => onBrowseFolder(list, (path) => add(list, path))}>
                    Enter a path
                  </MenuItem>
                </MenuPopup>
              </Menu>
            }
          >
            <ForkGuardList label={`${title} folders`}>
              {roots === undefined || roots.length === 0 ? (
                <li className="px-3 py-2 text-xs text-muted-foreground">
                  {roots === undefined
                    ? empty
                    : "Allows no folder. Every thread needs an exception"}
                </li>
              ) : (
                roots.map((root) => (
                  <ForkGuardListItem
                    key={root}
                    primary={root}
                    mono
                    removeLabel={`Remove ${root}`}
                    onRemove={() => commit(list, removeForkGuardRoot(guard, list, root))}
                  />
                ))
              )}
            </ForkGuardList>
            {errors[list] !== undefined ? (
              <p role="alert" className="-mt-1 mb-2 text-xs text-destructive">
                {errors[list]}
              </p>
            ) : null}
          </SettingsRow>
        );
      })}
      <SettingsRow
        title="Thread exceptions"
        description="These threads can run on this instance outside the Allow folders. Deny still applies"
      >
        <ForkGuardList label="Thread exceptions">
          {exceptions.length === 0 ? (
            <li className="px-3 py-2 text-xs text-muted-foreground">No exceptions</li>
          ) : (
            exceptions.map((exception) => (
              <ForkGuardListItem
                key={exception.threadId}
                primary={exception.title ?? "Thread not loaded"}
                secondary={exception.project ?? exception.threadId}
                removeLabel={`Remove the exception for ${exception.title ?? exception.threadId}`}
                onRemove={() => onRemoveException(exception.threadId)}
              />
            ))
          )}
        </ForkGuardList>
      </SettingsRow>
    </SettingsSection>
  );
}

function ForkGuardList({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      className="mt-3 mb-2 divide-y divide-border/60 overflow-hidden rounded-lg border border-border/70 bg-background/40"
    >
      {children}
    </ul>
  );
}

function ForkGuardListItem({
  primary,
  secondary,
  mono = false,
  removeLabel,
  onRemove,
}: {
  readonly primary: string;
  readonly secondary?: string;
  readonly mono?: boolean;
  readonly removeLabel: string;
  readonly onRemove: () => void;
}) {
  return (
    <li className="group/guard-row flex items-center gap-3 px-3 py-1.5">
      <span className="min-w-0 flex-1">
        <span className={mono ? "block truncate font-mono text-xs" : "block truncate text-sm"}>
          {primary}
        </span>
        {secondary !== undefined ? (
          <span className="block truncate text-2xs text-muted-foreground">{secondary}</span>
        ) : null}
      </span>
      <Button size="icon-xs" variant="ghost-muted" aria-label={removeLabel} onClick={onRemove}>
        <XIcon />
      </Button>
    </li>
  );
}

/** Connects the block to the environment: projects, thread exceptions, and the folder pickers. */
export function ForkWorkspaceGuardSection({
  environmentId,
  instanceId,
  guard,
  onCommit,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly guard: ForkWorkspaceGuardConfig | undefined;
  readonly onCommit: (next: ForkWorkspaceGuardConfig | undefined) => SaveResult;
}) {
  const allProjects = useProjects();
  const threads = useVisibleThreadShells();
  const exceptionsSetting = useEnvironmentSettings(environmentId).forkWorkspaceGuardExceptions;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const pickFolder = readLocalApi()?.dialogs.pickFolder;
  const canChooseFolder =
    environmentId === primaryEnvironmentId && window.desktopBridge?.pickFolder !== undefined;
  const [browse, setBrowse] = useState<{
    readonly list: ForkGuardList;
    readonly add: (path: string) => string | null;
  } | null>(null);

  const projects = allProjects
    .filter((project) => project.environmentId === environmentId && project.isScratch !== true)
    .map((project) => ({ title: project.title, workspaceRoot: project.workspaceRoot }));
  const exceptions = forkGuardExceptionThreadIds(exceptionsSetting, instanceId).map((threadId) => {
    const thread = threads.find(
      (candidate) => candidate.environmentId === environmentId && candidate.id === threadId,
    );
    return {
      threadId,
      title: thread?.title ?? null,
      project:
        allProjects.find(
          (project) => project.environmentId === environmentId && project.id === thread?.projectId,
        )?.title ?? null,
    };
  });

  return (
    <>
      <ForkWorkspaceGuardFields
        idPrefix={`provider-instance-${instanceId}`}
        guard={guard}
        projects={projects}
        exceptions={exceptions}
        canChooseFolder={canChooseFolder && pickFolder !== undefined}
        onCommit={onCommit}
        onChooseFolder={() => pickFolder?.() ?? Promise.resolve(null)}
        onBrowseFolder={(list, add) => setBrowse({ list, add })}
        onRemoveException={(threadId) =>
          updateSettings({
            forkWorkspaceGuardExceptions: withForkWorkspaceGuardException(
              exceptionsSetting,
              threadId,
              instanceId,
              false,
            ),
          })
        }
      />
      <ForkGuardFolderDialog
        environmentId={environmentId}
        open={browse !== null}
        title={browse?.list === "allow" ? "Add an Allow folder" : "Add a Deny folder"}
        onOpenChange={(open) => {
          if (!open) setBrowse(null);
        }}
        onPick={(path) => browse?.add(path) ?? null}
      />
    </>
  );
}
