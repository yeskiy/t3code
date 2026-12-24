/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { SquareIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Spinner } from "~/components/ui/spinner";
import { useEnvironmentScope } from "~/state/session";
import {
  backgroundTaskItem,
  backgroundTaskLabel,
  backgroundTaskStopRoute,
} from "./backgroundTaskStop.logic";
import { useForkBackgroundTaskStop } from "./useForkBackgroundTaskStop";

/** Mark a row with this group class; its Stop then shows on hover, on focus, and on touch screens. */
export const FORK_TASK_ROW = "group/fork-task";
const FORK_TASK_STOP_REVEAL =
  "inline-flex pointer-events-none opacity-0 group-hover/fork-task:pointer-events-auto group-hover/fork-task:opacity-100 group-has-focus-visible/fork-task:pointer-events-auto group-has-focus-visible/fork-task:opacity-100 data-stopping:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

interface ForkBackgroundTaskStopProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly task: OrchestrationV2PendingBackgroundTask;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly label?: string;
  /** Keeps the column when this task has no Stop, so the statuses line up. */
  readonly reserveSpace?: boolean;
  /** Shows the Stop only while a `FORK_TASK_ROW` row has the pointer or the focus. */
  readonly revealOnHover?: boolean;
}

export function ForkBackgroundTaskStopButton(props: ForkBackgroundTaskStopProps) {
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const stop = useForkBackgroundTaskStop(props.environmentId);
  // The task leaves the list once it ends, so a sent Stop stays pending until then.
  const [stopping, setStopping] = useState(false);
  const route = backgroundTaskStopRoute(props);
  if (!canOperate) return null;
  if (route === null) {
    return props.reserveSpace === true ? <span aria-hidden className="size-7 sm:size-6" /> : null;
  }
  const label =
    props.label ?? backgroundTaskLabel(props.task, backgroundTaskItem(props.task, props.turnItems));
  const button = (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Stop ${label}`}
          disabled={stopping}
          onClick={() => {
            setStopping(true);
            void stop(route, label).then((sent) => setStopping(sent));
          }}
        />
      }
      label={stopping ? "Stopping" : "Stop only this task"}
    >
      {stopping ? (
        <Spinner aria-hidden size="xs" />
      ) : (
        <SquareIcon aria-hidden className="size-3 fill-current text-destructive" />
      )}
    </SharedTooltipTrigger>
  );
  return props.revealOnHover === true ? (
    <span
      data-slot="fork-task-stop"
      data-stopping={stopping || undefined}
      className={FORK_TASK_STOP_REVEAL}
    >
      {button}
    </span>
  ) : (
    button
  );
}

/** Puts the Stop for one task after its status in a Background work row. */
export function ForkBackgroundTaskActions(
  props: ForkBackgroundTaskStopProps & { readonly children: ReactNode },
) {
  const { children, ...stop } = props;
  return (
    <span className="flex shrink-0 items-center gap-2 self-center">
      {children}
      <ForkBackgroundTaskStopButton {...stop} reserveSpace revealOnHover />
    </span>
  );
}
