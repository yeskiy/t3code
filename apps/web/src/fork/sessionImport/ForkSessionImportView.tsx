/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkSessionImportItem,
  ForkSessionResolvedItem,
  ForkSessionResolveResult,
  ForkSessionRow,
  ForkSessionRunInput,
  ForkSessionRunOutcome,
  ForkSessionRunResult,
} from "@t3tools/contracts/forkSessionImport";
import { AlertTriangleIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Spinner } from "~/components/ui/spinner";
import {
  type ForkCatalogState,
  type ForkRowTarget,
  type ForkSessionFilters,
  type ForkSortKey,
  type ForkTargets,
  commonInstances,
  defaultFilters,
  filterRows,
  folderOptions,
  importItems,
  selectAllMatching,
  setTargetForSelection,
  sortRows,
  targetOf,
} from "./catalog.logic";
import { ForkSessionFiltersBar } from "./ForkSessionFilters";
import {
  type ForkReviewPhase,
  ForkSessionImportReview,
  forkCanImport,
} from "./ForkSessionImportReview";
import { FORK_PROVIDER_LABELS, ForkSessionList, forkCount } from "./ForkSessionList";
import {
  type ForkImportInstance,
  type ForkImportProject,
  ForkInstanceSelect,
  ForkProjectPicker,
} from "./ForkSessionTargetPickers";

export interface ForkSessionImportViewProps {
  readonly catalog: ForkCatalogState | null;
  readonly catalogError: string | null;
  readonly projects: ReadonlyArray<ForkImportProject>;
  readonly instances: ReadonlyArray<ForkImportInstance>;
  readonly presetProjectId: ProjectId | null;
  readonly resolve: (
    items: ReadonlyArray<ForkSessionImportItem>,
  ) => Promise<ForkSessionResolveResult | string>;
  readonly run: (input: ForkSessionRunInput) => Promise<ForkSessionRunResult | string>;
  readonly createProjectFromFolder: (() => Promise<ProjectId | null>) | null;
  readonly onRefresh: () => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
}

const plural = (count: number, one: string, many: string) =>
  `${forkCount(count)} ${count === 1 ? one : many}`;

export function ForkSessionImportView(props: ForkSessionImportViewProps) {
  const [filters, setFilters] = useState<ForkSessionFilters>(defaultFilters);
  const [sort, setSort] = useState<ForkSortKey>("lastActive");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [targets, setTargets] = useState<ForkTargets>(new Map());
  const [review, setReview] = useState<ForkReviewPhase | null>(null);
  const rows = props.catalog?.rows ?? new Map<string, ForkSessionRow>();
  const visible = sortRows(filterRows(rows.values(), filters), sort);
  const preset = props.presetProjectId;
  const instanceNames = new Map(
    props.instances.map((instance) => [instance.instanceId, instance.displayName]),
  );
  const providers = [...new Set([...rows.values()].map((row) => row.provider))].toSorted(
    (left, right) => FORK_PROVIDER_LABELS[left].localeCompare(FORK_PROVIDER_LABELS[right]),
  ) as ReadonlyArray<AgentSessionSource>;
  const seenInstances = new Set(
    [...rows.values()].flatMap((row) => row.instances.map((instance) => instance.instanceId)),
  );
  const filterInstances = [...seenInstances].map((instanceId) => ({
    instanceId,
    displayName: instanceNames.get(instanceId) ?? instanceId,
  }));
  const shared = commonInstances(selected, rows);
  const allVisibleSelected = visible.every((row) => selected.has(row.key));
  const progress = props.catalog?.progress ?? null;
  const done = props.catalog?.done ?? null;
  const presetTitle =
    preset === null
      ? null
      : (props.projects.find((project) => project.id === preset)?.title ?? null);
  const patchSelection = (patch: Partial<ForkRowTarget>) =>
    setTargets((current) => setTargetForSelection(current, selected, rows, patch, preset));
  const toggle = (key: string) =>
    setSelected((current) =>
      current.has(key)
        ? new Set([...current].filter((entry) => entry !== key))
        : new Set([...current, key]),
    );
  const openReview = () => {
    setReview({ type: "resolving" });
    void props
      .resolve(importItems(selected, rows, targets, preset))
      .then((result) =>
        setReview((current) =>
          current?.type !== "resolving"
            ? current
            : typeof result === "string"
              ? { type: "error", message: result }
              : { type: "review", items: result.items },
        ),
      );
  };
  const startImport = (resolved: ReadonlyArray<ForkSessionResolvedItem>) => {
    const items: ReadonlyArray<ForkSessionImportItem> = resolved
      .filter(forkCanImport)
      .map(({ key, instanceId, projectId }) => ({ key, instanceId, projectId }));
    setReview({ type: "running", items: resolved });
    void props
      .run({
        items,
        expectedRoots: Object.fromEntries(
          props.projects
            .filter((project) => items.some((item) => item.projectId === project.id))
            .map((project) => [project.id, project.workspaceRoot]),
        ),
      })
      .then((result) =>
        setReview(
          typeof result === "string"
            ? { type: "error", message: result }
            : {
                type: "result",
                outcomes: [
                  ...result.outcomes,
                  ...resolved
                    .filter((item) => !forkCanImport(item))
                    .map((item): ForkSessionRunOutcome => ({
                      key: item.key,
                      status: item.guard.type === "refused" ? "refused" : "failed",
                      threadId: null,
                      copiedTo: null,
                      message:
                        item.guard.type === "refused"
                          ? item.guard.message
                          : item.problems.join(" "),
                    })),
                ],
              },
        ),
      );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="min-w-0 flex-1 text-muted-foreground text-sm">
          Each session file shows once. The original file never changes.
          {presetTitle === null ? null : ` New targets go to ${presetTitle}.`}
        </p>
        <span className="flex items-center gap-2 text-muted-foreground text-sm tabular-nums">
          {done === null ? <Spinner /> : null}
          {done === null
            ? progress === null
              ? "Finding session files"
              : `Reading ${forkCount(progress.filesRead)} of ${forkCount(progress.filesFound)} files`
            : plural(done.totalRows, "session", "sessions")}
        </span>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={done === null && props.catalogError === null}
          onClick={props.onRefresh}
        >
          <RefreshCwIcon />
          Refresh
        </Button>
      </div>

      {props.catalogError === null ? null : (
        <Alert variant="error">
          <AlertTriangleIcon />
          <AlertTitle>The session list cannot load</AlertTitle>
          <AlertDescription>{props.catalogError}</AlertDescription>
        </Alert>
      )}
      {done === null || done.cuts.length === 0 ? null : (
        <Alert variant="warning">
          <AlertTriangleIcon />
          <AlertTitle>Some session files are not in the list</AlertTitle>
          <AlertDescription>
            <ul className="list-disc ps-4">
              {done.cuts.map((cut) => (
                <li key={`${cut.instanceId}:${cut.reason}`}>
                  {FORK_PROVIDER_LABELS[cut.provider]},{" "}
                  {instanceNames.get(cut.instanceId) ?? cut.instanceId}:{" "}
                  {plural(cut.count, "file", "files")}. {cut.reason}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      <ForkSessionFiltersBar
        filters={filters}
        sort={sort}
        folders={folderOptions(rows.values())}
        providers={providers}
        instances={filterInstances}
        onFilters={setFilters}
        onSort={setSort}
      />

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-card">
        <div className="flex min-h-10 items-center gap-3 border-b px-3 text-muted-foreground text-sm">
          <span className="tabular-nums">
            {visible.length === rows.size
              ? plural(rows.size, "session", "sessions")
              : `${forkCount(visible.length)} of ${plural(rows.size, "session", "sessions")}`}
          </span>
          {visible.length === 0 || allVisibleSelected ? null : (
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={() => setSelected(selectAllMatching(selected, visible))}
            >
              Select all {forkCount(visible.length)} matching
            </Button>
          )}
        </div>
        {visible.length > 0 ? (
          <ForkSessionList
            rows={visible}
            selected={selected}
            targetOf={(row) => targetOf(row, targets, preset)}
            projects={props.projects}
            instanceNames={instanceNames}
            onToggle={toggle}
            onTarget={(key, patch) =>
              setTargets((current) =>
                setTargetForSelection(current, new Set([key]), rows, patch, preset),
              )
            }
            onCreateFromFolder={props.createProjectFromFolder}
          />
        ) : (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>
                {done === null
                  ? "Looking for sessions"
                  : rows.size === 0
                    ? "No agent sessions found"
                    : "No sessions match the filters"}
              </EmptyTitle>
              <EmptyDescription>
                {done === null
                  ? "Sessions show here as the server reads them."
                  : rows.size === 0
                    ? "Claude, Codex, and Pi sessions of the enabled instances show here."
                    : "Change the search or the filters to see more sessions."}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {selected.size === 0 ? null : (
          <div
            className="flex flex-wrap items-center gap-2 border-t bg-muted/60 px-3 py-2"
            role="toolbar"
            aria-label="Selection"
          >
            <span className="font-medium text-sm tabular-nums">
              {forkCount(selected.size)} selected
            </span>
            <Button
              type="button"
              variant="ghost-muted"
              size="xs"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </Button>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="w-56">
                <ForkProjectPicker
                  projects={props.projects}
                  value={null}
                  label="Set project for selection"
                  placeholder="Set project for selection"
                  onChange={(projectId) => patchSelection({ projectId })}
                  onCreateFromFolder={props.createProjectFromFolder}
                />
              </div>
              <div className="w-44">
                <ForkInstanceSelect
                  instanceIds={shared}
                  names={instanceNames}
                  value={null}
                  label="Set instance for selection"
                  placeholder={shared.length === 0 ? "Mixed instances" : "Set instance"}
                  onChange={(instanceId) => patchSelection({ instanceId })}
                />
              </div>
              <Button type="button" size="sm" onClick={openReview}>
                Review import
              </Button>
            </div>
          </div>
        )}
      </div>

      <ForkSessionImportReview
        phase={review}
        rows={rows}
        projects={props.projects}
        instanceNames={instanceNames}
        onImport={startImport}
        onOpenThread={props.onOpenThread}
        onClose={(imported) => {
          setReview(null);
          if (!imported) return;
          setSelected(new Set());
          props.onRefresh();
        }}
      />
    </div>
  );
}
