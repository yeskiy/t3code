/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomValue } from "@effect/atom-react";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

import { SidebarInset } from "~/components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "~/components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { isElectron } from "~/env";
import { newProjectId } from "~/lib/utils";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { readLocalApi } from "~/localApi";
import { useProjects } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { projectEnvironment } from "~/state/projects";
import { useEnvironmentQuery } from "~/state/query";
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ForkSessionImportView } from "./ForkSessionImportView";
import { forkSessionCatalog, forkSessionResolve, forkSessionRun } from "./sessionImportRpc";

const failureMessage = (outcome: Parameters<typeof squashAtomCommandFailure>[0]) =>
  ((failure) => (failure instanceof Error ? failure.message : "The server refused the request"))(
    squashAtomCommandFailure(outcome),
  );

function ForkSessionImportContent(props: {
  readonly environmentId: EnvironmentId;
  readonly presetProjectId: ProjectId | null;
}) {
  const navigate = useNavigate();
  const catalog = useEnvironmentQuery(
    forkSessionCatalog({ environmentId: props.environmentId, input: {} }),
  );
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(props.environmentId));
  const projects = useProjects()
    .filter((project) => project.environmentId === props.environmentId && !project.isScratch)
    .map((project) => ({
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
    }));
  const resolve = useAtomCommand(forkSessionResolve, { reportFailure: false });
  const run = useAtomCommand(forkSessionRun, { reportFailure: false });
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const environmentId = props.environmentId;

  const createProjectFromFolder = async (): Promise<ProjectId | null> => {
    const folder = await readLocalApi()
      ?.dialogs.pickFolder()
      .catch(() => null);
    if (!folder) return null;
    const projectId = newProjectId();
    const created = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(folder),
        workspaceRoot: folder,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    return created._tag === "Failure" ? null : projectId;
  };

  return (
    <ForkSessionImportView
      catalog={catalog.data}
      catalogError={catalog.error}
      projects={projects}
      instances={providers.map((provider) => ({
        instanceId: provider.instanceId,
        displayName: provider.displayName ?? provider.instanceId,
      }))}
      presetProjectId={
        projects.some((project) => project.id === props.presetProjectId)
          ? props.presetProjectId
          : null
      }
      resolve={async (items) => {
        const outcome = await resolve({ environmentId, input: { items: [...items] } });
        return outcome._tag === "Failure" ? failureMessage(outcome) : outcome.value;
      }}
      run={async (input) => {
        const outcome = await run({ environmentId, input });
        return outcome._tag === "Failure" ? failureMessage(outcome) : outcome.value;
      }}
      createProjectFromFolder={isElectron ? createProjectFromFolder : null}
      onRefresh={catalog.refresh}
      onOpenThread={(threadId) =>
        void navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } })
      }
    />
  );
}

export function ForkSessionImportPage(props: { readonly presetProjectId: ProjectId | null }) {
  const environmentId = usePrimaryEnvironmentId();
  return (
    <SidebarInset
      {...workspaceAreaProps("import-sessions", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <WorkspacePageHeader electron={isElectron} className="relative bg-background">
        <WorkspaceBreadcrumb ariaLabel="Import agent sessions breadcrumb">
          <WorkspaceBreadcrumbItem current>
            <h1 className="truncate">Import agent sessions</h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <div className="mx-auto flex min-h-0 w-full max-w-7xl flex-1 flex-col px-5 pt-2 pb-5 sm:px-6">
        {environmentId === null ? (
          <p className="text-muted-foreground text-sm">Connect to a server to import sessions.</p>
        ) : (
          <ForkSessionImportContent
            environmentId={environmentId}
            presetProjectId={props.presetProjectId}
          />
        )}
      </div>
    </SidebarInset>
  );
}
