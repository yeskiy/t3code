/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkSessionResolvedItem,
  ForkSessionRow,
  ForkSessionRunOutcome,
} from "@t3tools/contracts/forkSessionImport";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import type { ForkImportProject } from "./ForkSessionTargetPickers";

export type ForkReviewPhase =
  | { readonly type: "resolving" }
  | { readonly type: "review"; readonly items: ReadonlyArray<ForkSessionResolvedItem> }
  | { readonly type: "running"; readonly items: ReadonlyArray<ForkSessionResolvedItem> }
  | { readonly type: "result"; readonly outcomes: ReadonlyArray<ForkSessionRunOutcome> }
  | { readonly type: "error"; readonly message: string };

const STATUS_LABELS: Record<
  ForkSessionRunOutcome["status"],
  { readonly label: string; readonly variant: "success" | "info" | "error" | "warning" }
> = {
  imported: { label: "Imported", variant: "success" },
  already_imported: { label: "Already imported", variant: "info" },
  refused: { label: "Refused", variant: "error" },
  failed: { label: "Failed", variant: "error" },
};

export const forkCanImport = (item: ForkSessionResolvedItem) =>
  item.guard.type === "allowed" && !item.blocked;

export interface ForkSessionImportReviewProps {
  readonly phase: ForkReviewPhase | null;
  readonly rows: ReadonlyMap<string, ForkSessionRow>;
  readonly projects: ReadonlyArray<ForkImportProject>;
  readonly instanceNames: ReadonlyMap<string, string>;
  readonly onImport: (items: ReadonlyArray<ForkSessionResolvedItem>) => void;
  readonly onOpenThread: (threadId: ThreadId) => void;
  readonly onClose: (imported: boolean) => void;
}

export function ForkSessionImportReview(props: ForkSessionImportReviewProps) {
  const phase = props.phase ?? { type: "resolving" };
  const titleOf = (key: string) =>
    ((row) =>
      row === undefined ? key : row.title.trim() || row.firstPrompt.trim() || row.sessionId)(
      props.rows.get(key),
    );
  const projectTitle = (item: ForkSessionResolvedItem) =>
    item.projectId === null
      ? "No project"
      : (props.projects.find((project) => project.id === item.projectId)?.title ?? item.projectId);
  const importable =
    phase.type === "review" || phase.type === "running" ? phase.items.filter(forkCanImport) : [];
  const finished = phase.type === "result";

  return (
    <Dialog
      open={props.phase !== null}
      onOpenChange={(next) => {
        if (!next && phase.type !== "running") props.onClose(finished);
      }}
    >
      <DialogPopup className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>{finished ? "Import result" : "Review import"}</DialogTitle>
          <DialogDescription>
            {finished
              ? "Each session shows what the import did. The original files did not change."
              : "Check the target of each session. Refused and blocked sessions stay out of the import."}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {phase.type === "resolving" ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner /> Checking targets and workspace rules
            </div>
          ) : null}
          {phase.type === "error" ? (
            <p className="text-destructive-foreground text-sm">{phase.message}</p>
          ) : null}
          {phase.type === "review" || phase.type === "running" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Session</TableHead>
                  <TableHead>Target</TableHead>
                  <TableHead>Mode</TableHead>
                  <TableHead>Check</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {phase.items.map((item) => (
                  <TableRow key={item.key}>
                    <TableCell className="max-w-64">
                      <span className="block truncate font-medium">{titleOf(item.key)}</span>
                    </TableCell>
                    <TableCell className="max-w-56">
                      <span className="block truncate">{projectTitle(item)}</span>
                      <span className="block truncate text-muted-foreground text-xs">
                        {props.instanceNames.get(item.instanceId) ?? item.instanceId}
                      </span>
                    </TableCell>
                    <TableCell className="max-w-64">
                      {item.mode === "copy" ? (
                        "Copy to project folder"
                      ) : item.mode === "in-place" ? (
                        "In place"
                      ) : (
                        <span className="text-muted-foreground">None</span>
                      )}
                    </TableCell>
                    <TableCell className="w-96 max-w-96 whitespace-normal">
                      {item.guard.type === "refused" ? (
                        <>
                          <Badge variant="error">Refused</Badge>
                          <span className="mt-1 block wrap-anywhere text-destructive-foreground text-xs">
                            {item.guard.message}
                          </span>
                        </>
                      ) : (
                        <Badge variant={item.blocked ? "error" : "success"}>
                          {item.blocked ? "Blocked" : "Allowed"}
                        </Badge>
                      )}
                      {item.problems.map((problem) => (
                        <span
                          key={problem}
                          className={
                            item.blocked
                              ? "mt-1 block text-destructive-foreground text-xs"
                              : "mt-1 block text-muted-foreground text-xs"
                          }
                        >
                          {problem}
                        </span>
                      ))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
          {phase.type === "result" ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Session</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {phase.outcomes.map((outcome) => (
                  <TableRow key={outcome.key}>
                    <TableCell className="max-w-64">
                      <span className="block truncate font-medium">{titleOf(outcome.key)}</span>
                    </TableCell>
                    <TableCell>
                      <Badge variant={STATUS_LABELS[outcome.status].variant}>
                        {STATUS_LABELS[outcome.status].label}
                      </Badge>
                    </TableCell>
                    <TableCell className="max-w-96 whitespace-normal">
                      {outcome.threadId === null ? null : (
                        <Button
                          type="button"
                          variant="link"
                          size="xs"
                          onClick={() => props.onOpenThread(outcome.threadId!)}
                        >
                          Open thread
                        </Button>
                      )}
                      {outcome.copiedTo === null ? null : (
                        <span className="block break-all text-muted-foreground text-xs">
                          Copy: {outcome.copiedTo}
                        </span>
                      )}
                      {outcome.message === null ? null : (
                        <span
                          className={
                            outcome.status === "refused" || outcome.status === "failed"
                              ? "block text-destructive-foreground text-xs"
                              : "block text-muted-foreground text-xs"
                          }
                        >
                          {outcome.message}
                        </span>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {finished ? (
            <DialogClose render={<Button type="button" />}>Done</DialogClose>
          ) : (
            <>
              <DialogClose
                render={
                  <Button type="button" variant="ghost" disabled={phase.type === "running"} />
                }
              >
                Cancel
              </DialogClose>
              <Button
                type="button"
                disabled={phase.type !== "review" || importable.length === 0}
                onClick={() => {
                  if (phase.type === "review") props.onImport(phase.items);
                }}
              >
                {phase.type === "running" ? <Spinner /> : null}
                {importable.length === 1
                  ? "Import 1 session"
                  : `Import ${importable.length} sessions`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
