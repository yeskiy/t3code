/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { LegendList } from "@legendapp/list/react";
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ForkSessionRow } from "@t3tools/contracts/forkSessionImport";

import { Badge } from "~/components/ui/badge";
import { Checkbox } from "~/components/ui/checkbox";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { type ForkRowTarget, isImported } from "./catalog.logic";
import {
  type ForkImportProject,
  ForkInstanceSelect,
  ForkProjectPicker,
} from "./ForkSessionTargetPickers";

export const FORK_PROVIDER_LABELS: Record<AgentSessionSource, string> = {
  claudeAgent: "Claude",
  codex: "Codex",
  pi: "Pi",
};

const forkFormatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : bytes >= 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${bytes} B`;

// Fork UI copy is English, so dates and counts use one English format.
export const forkCount = (value: number) => value.toLocaleString("en-US");

const dateFormat = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
});

export interface ForkSessionListProps {
  readonly rows: ReadonlyArray<ForkSessionRow>;
  readonly selected: ReadonlySet<string>;
  readonly targetOf: (row: ForkSessionRow) => ForkRowTarget;
  readonly projects: ReadonlyArray<ForkImportProject>;
  readonly instanceNames: ReadonlyMap<string, string>;
  readonly onToggle: (key: string) => void;
  readonly onTarget: (key: string, patch: Partial<ForkRowTarget>) => void;
  readonly onCreateFromFolder: (() => Promise<ProjectId | null>) | null;
}

function ForkSessionListRow(props: ForkSessionListProps & { readonly row: ForkSessionRow }) {
  const { row } = props;
  const target = props.targetOf(row);
  const title = row.title.trim() || row.firstPrompt.trim() || row.sessionId;
  const importedInto = row.imported
    .filter((thread) => !thread.deleted)
    .map(
      (thread) =>
        props.projects.find((project) => project.id === thread.projectId)?.title ??
        thread.projectId,
    );
  const meta = [
    row.lastActiveAt === null ? null : dateFormat.format(new Date(row.lastActiveAt)),
    forkFormatBytes(row.sizeBytes),
    row.messageCount === null ? null : `${forkCount(row.messageCount)} messages`,
  ].filter((part) => part !== null);
  return (
    <div
      className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-b px-3 py-2.5 @3xl/session-list:grid-cols-[auto_minmax(0,1fr)_minmax(0,22rem)]"
      data-selected={props.selected.has(row.key) || undefined}
    >
      <Checkbox
        checked={props.selected.has(row.key)}
        onCheckedChange={() => props.onToggle(row.key)}
        aria-label={`Select ${title}`}
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate font-medium text-sm">{title}</span>
          {isImported(row) ? (
            <Badge variant="success" className="shrink-0">
              Imported into {importedInto.join(", ")}
            </Badge>
          ) : null}
          {row.detail.type === "read" ? null : (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Badge
                    variant={row.detail.type === "unreadable" ? "error" : "warning"}
                    className="shrink-0"
                  />
                }
              >
                {row.detail.type === "unreadable" ? "Unreadable" : "Partial details"}
              </TooltipTrigger>
              <TooltipPopup side="bottom">{row.detail.reason}</TooltipPopup>
            </Tooltip>
          )}
        </div>
        {row.firstPrompt.trim() !== "" && row.firstPrompt.trim() !== title ? (
          <span className="truncate text-muted-foreground text-xs">{row.firstPrompt}</span>
        ) : null}
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs">
          <Badge variant="outline" className="shrink-0">
            {FORK_PROVIDER_LABELS[row.provider]}
          </Badge>
          <MiddleTruncate
            value={row.cwd ?? "Folder unknown"}
            className="min-w-0 max-w-[28rem] flex-1"
          />
          <span className="shrink-0 tabular-nums">{meta.join(" · ")}</span>
        </div>
      </div>
      <div className="col-start-2 grid grid-cols-[minmax(0,1fr)_minmax(0,10rem)] gap-2 @3xl/session-list:col-start-3">
        <ForkProjectPicker
          projects={props.projects}
          value={target.projectId}
          label={`Target project for ${title}`}
          onChange={(projectId) => props.onTarget(row.key, { projectId })}
          onCreateFromFolder={props.onCreateFromFolder}
        />
        <ForkInstanceSelect
          instanceIds={row.instances.map((instance) => instance.instanceId)}
          names={props.instanceNames}
          value={target.instanceId}
          label={`Instance for ${title}`}
          onChange={(instanceId) => props.onTarget(row.key, { instanceId })}
        />
      </div>
    </div>
  );
}

export function ForkSessionList(props: ForkSessionListProps) {
  return (
    <div className="@container/session-list flex min-h-0 flex-1 flex-col">
      <LegendList<ForkSessionRow>
        data={[...props.rows]}
        keyExtractor={(row) => row.key}
        renderItem={({ item }) => <ForkSessionListRow {...props} row={item} />}
        extraData={props}
        estimatedItemSize={79}
        drawDistance={800}
        recycleItems={false}
        className="min-h-0 flex-1 overflow-x-hidden"
      />
    </div>
  );
}
