/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ForkAgentDetail, ForkAgentDraft } from "@t3tools/contracts/forkDelegationAgent";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { AlertTriangleIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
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
import { providersIgnoringCheckedAtAtom } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  forkAgentDraftOf,
  forkAgentLimitLabels,
  forkAgentRoleOwners,
  formatForkAgentTextSize,
} from "./delegationAgents.logic";
import {
  forkDelegationAgentRemove,
  forkDelegationAgentSave,
  forkDelegationAgentsList,
} from "./delegationAgentsQueries";
import { ForkAgentEditorDialog, type ForkAgentInstanceOption } from "./ForkAgentEditorDialog";

export type ForkDelegationAgentsState =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "ready"; readonly agents: ReadonlyArray<ForkAgentDetail> };

type Editing =
  | { readonly kind: "new" }
  | { readonly kind: "edit"; readonly agent: ForkAgentDetail };

/** Resolves to an error message, or null on success. */
type AgentAction<T> = (input: T) => Promise<string | null>;

function ForkAgentCard(props: {
  readonly agent: ForkAgentDetail;
  readonly instanceName: string | null;
  readonly onOpen: () => void;
}) {
  const { agent } = props;
  const limits = forkAgentLimitLabels(agent.limits);
  return (
    <button
      type="button"
      aria-label={`Edit agent ${agent.name}`}
      onClick={props.onOpen}
      className="group/agent flex min-w-0 flex-col gap-2 rounded-lg border border-border/70 bg-background/40 p-3 text-start transition-colors hover:border-border hover:bg-accent/30 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{agent.name}</span>
        {agent.problem !== undefined ? (
          <AlertTriangleIcon
            aria-label="Has a problem"
            className="size-3.5 shrink-0 text-warning"
          />
        ) : null}
        <span className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
          {agent.instructionsBytes === undefined
            ? null
            : formatForkAgentTextSize(agent.instructionsBytes)}
        </span>
      </span>
      {agent.description !== "" ? (
        <span className="line-clamp-2 text-xs text-muted-foreground">{agent.description}</span>
      ) : null}
      {agent.problem !== undefined ? (
        <span className="line-clamp-3 text-xs text-destructive">{agent.problem}</span>
      ) : null}
      <span className="mt-auto flex flex-wrap items-center gap-1">
        {agent.roles.map((role) => (
          <Badge key={role} variant="info" size="sm">
            {role}
          </Badge>
        ))}
        {limits.map((limit) => (
          <Badge key={limit} variant="warning" size="sm">
            {limit}
          </Badge>
        ))}
        {props.instanceName !== null ? (
          <Badge variant="outline" size="sm">
            {props.instanceName}
          </Badge>
        ) : null}
        {agent.skills.length > 0 ? (
          <Badge variant="secondary" size="sm">
            {agent.skills.length === 1 ? "1 skill" : `${agent.skills.length} skills`}
          </Badge>
        ) : null}
      </span>
    </button>
  );
}

export function ForkDelegationAgentsList(props: {
  readonly state: ForkDelegationAgentsState;
  readonly instances: ReadonlyArray<ForkAgentInstanceOption>;
  readonly onSave: AgentAction<{
    readonly previousName: string | undefined;
    readonly agent: ForkAgentDraft;
  }>;
  readonly onRemove: AgentAction<string>;
}) {
  const { state } = props;
  const [editing, setEditing] = useState<Editing | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const agents = state.kind === "ready" ? state.agents : [];
  const editedName = editing?.kind === "edit" ? editing.agent.name : null;
  const open = (next: Editing) => {
    setEditing(next);
    setEditorKey((key) => key + 1);
    setError(null);
  };
  const instanceName = (provider: string | undefined) =>
    provider === undefined
      ? null
      : (props.instances.find((instance) => instance.instanceId === provider)?.displayName ??
        provider);

  return (
    <SettingsSection
      id="fork-delegation-agents"
      title="Delegation agents"
      description="Agents that delegate_task can run as. Each agent is one Markdown file in the agents folder of the server"
      headerAction={
        <Button size="xs" variant="outline" onClick={() => open({ kind: "new" })}>
          <PlusIcon aria-hidden />
          New agent
        </Button>
      }
    >
      {state.kind === "loading" ? (
        <SettingsRow title="Loading agents" />
      ) : state.kind === "failed" ? (
        <SettingsRow
          title="Could not load agents"
          description="Check the connection to the server, then open this page again"
        />
      ) : agents.length === 0 ? (
        <SettingsRow
          title="No agents yet"
          description="Create an agent, or add Markdown files to the agents folder of the server"
        />
      ) : (
        <div className="@container/agents grid gap-2 p-2 sm:p-3">
          <div className="grid gap-2 @xl/agents:grid-cols-2">
            {agents.map((agent) => (
              <ForkAgentCard
                key={agent.name}
                agent={agent}
                instanceName={instanceName(agent.provider)}
                onOpen={() =>
                  agent.broken === true
                    ? setConfirmDelete(agent.name)
                    : open({ kind: "edit", agent })
                }
              />
            ))}
          </div>
        </div>
      )}

      {editing !== null ? (
        <ForkAgentEditorDialog
          key={editorKey}
          open
          initial={editing.kind === "edit" ? forkAgentDraftOf(editing.agent) : null}
          takenNames={agents.map((agent) => agent.name).filter((name) => name !== editedName)}
          roleOwners={forkAgentRoleOwners(agents, editedName)}
          instances={props.instances}
          saving={busy}
          error={error}
          onOpenChange={(next) => {
            if (!next) setEditing(null);
          }}
          onSave={(draft) => {
            setBusy(true);
            void props
              .onSave({ previousName: editedName ?? undefined, agent: draft })
              .then((problem) => {
                setBusy(false);
                setError(problem);
                if (problem === null) setEditing(null);
              });
          }}
          onDelete={editedName === null ? undefined : () => setConfirmDelete(editedName)}
        />
      ) : null}

      <AlertDialog
        open={confirmDelete !== null}
        onOpenChange={(next) => {
          if (next) return;
          setConfirmDelete(null);
          setDeleteError(null);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete agent {confirmDelete}?</AlertDialogTitle>
            <AlertDialogDescription>
              T3 deletes the file {confirmDelete}.md from the agents folder. You cannot undo this in
              T3
            </AlertDialogDescription>
            {deleteError !== null ? (
              <p role="alert" className="text-xs text-destructive">
                {deleteError}
              </p>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" size="sm" />}>
              Cancel
            </AlertDialogClose>
            <Button
              variant="destructive"
              size="sm"
              disabled={busy}
              onClick={() => {
                const name = confirmDelete;
                if (name === null) return;
                setBusy(true);
                void props.onRemove(name).then((problem) => {
                  setBusy(false);
                  setDeleteError(problem);
                  if (problem !== null) return;
                  setConfirmDelete(null);
                  setEditing(null);
                });
              }}
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </SettingsSection>
  );
}

/** The delegation agents of this environment, with an editor for each agent file. */
export function ForkDelegationAgentsSection(props: { readonly environmentId: EnvironmentId }) {
  const listAtom = forkDelegationAgentsList({
    environmentId: props.environmentId,
    input: { includeInstructions: true },
  });
  const result = useAtomValue(listAtom);
  const refresh = useAtomRefresh(listAtom);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(props.environmentId));
  const save = useAtomCommand(forkDelegationAgentSave, { reportFailure: false });
  const remove = useAtomCommand(forkDelegationAgentRemove, { reportFailure: false });
  const settle = (
    outcome: Awaited<ReturnType<typeof save>> | Awaited<ReturnType<typeof remove>>,
  ) => {
    refresh();
    if (outcome._tag !== "Failure") return null;
    const failure = squashAtomCommandFailure(outcome);
    return failure instanceof Error ? failure.message : "The server refused the change";
  };

  return (
    <ForkDelegationAgentsList
      state={
        result._tag === "Success"
          ? { kind: "ready", agents: result.value }
          : result._tag === "Failure"
            ? { kind: "failed" }
            : { kind: "loading" }
      }
      instances={providers.map((provider) => ({
        instanceId: provider.instanceId,
        displayName:
          provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.instanceId,
        driver: provider.driver,
      }))}
      onSave={(input) =>
        save({
          environmentId: props.environmentId,
          input: {
            ...(input.previousName === undefined ? {} : { previousName: input.previousName }),
            agent: input.agent,
          },
        }).then(settle)
      }
      onRemove={(name) =>
        remove({ environmentId: props.environmentId, input: { name } }).then(settle)
      }
    />
  );
}
