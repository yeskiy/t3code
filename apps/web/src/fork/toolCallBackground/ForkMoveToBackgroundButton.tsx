/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import { useAtomValue } from "@effect/atom-react";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import type { TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { use, useState } from "react";

import {
  TimelineRowActivityCtx,
  TimelineRowCtx,
  type TimelineRowActivityState,
  type TimelineRowSharedState,
} from "~/components/chat/timelineRowContext";
import { Button } from "~/components/ui/button";
import type { WorkLogEntry } from "~/session-logic";
import { environmentThreadDetails } from "~/state/threads";
import type { ForkMoveTarget } from "./foregroundToolContext";
import { isMovableToolCall, isMovableTurnItem } from "./runningToolCall.logic";
import { useForkMoveToolCall, useForkToolBackgroundEnabled } from "./useForkForegroundToolTracker";

/** Only Move to background: the Background work details own the Stop for one item. */
function MoveToBackgroundButton(props: { readonly target: ForkMoveTarget }) {
  const move = useForkMoveToolCall();
  const [pending, setPending] = useState(false);
  return (
    <Button
      variant="ghost-muted"
      size="micro"
      title="Move to background (Ctrl+B)"
      aria-keyshortcuts="Control+B"
      disabled={pending}
      onClick={(event) => {
        event.stopPropagation();
        setPending(true);
        void move(props.target).finally(() => setPending(false));
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      Move to background
    </Button>
  );
}

function SubagentActionButtons(props: {
  readonly threadRef: ScopedThreadRef;
  readonly item: OrchestrationV2TurnItem;
  readonly isWorking: boolean;
  readonly enabled: boolean;
}) {
  const turnWaitingOnly = useAtomValue(
    environmentThreadDetails.threadAtom(props.threadRef),
    (thread) =>
      thread != null && deriveThreadStructureRuntime(thread.projection)?.status === "waiting",
  );
  if (
    !isMovableTurnItem(props.item, {
      runLive: props.isWorking,
      enabled: props.enabled,
      turnWaitingOnly,
    })
  ) {
    return null;
  }
  return (
    <MoveToBackgroundButton
      target={{
        environmentId: props.threadRef.environmentId,
        threadId: props.threadRef.threadId,
        itemId: props.item.id as TurnItemId,
      }}
    />
  );
}

type ForkMoveToBackgroundButtonProps =
  | { readonly entry: WorkLogEntry; readonly item?: undefined }
  | { readonly entry?: undefined; readonly item: OrchestrationV2TurnItem };

export function ForkMoveToBackgroundButton(props: ForkMoveToBackgroundButtonProps) {
  // A row rendered outside a timeline has no row context.
  const row = use(TimelineRowCtx) as TimelineRowSharedState | null;
  const activity = use(TimelineRowActivityCtx) as TimelineRowActivityState | null;
  const [enabled] = useForkToolBackgroundEnabled();
  if (row === null || activity === null || row.threadRef === null || !row.canOperateThread) {
    return null;
  }
  const { threadRef } = row;
  const { isWorking } = activity;
  if (props.entry === undefined && props.item.type === "subagent") {
    return (
      <SubagentActionButtons
        threadRef={threadRef}
        item={props.item}
        isWorking={isWorking}
        enabled={enabled}
      />
    );
  }
  const input = { runLive: isWorking, enabled };
  const movable =
    props.entry !== undefined
      ? isMovableToolCall(props.entry, input)
      : isMovableTurnItem(props.item, input);
  if (!movable) return null;
  return (
    <MoveToBackgroundButton
      target={{
        environmentId: threadRef.environmentId,
        threadId: threadRef.threadId,
        itemId: (props.entry !== undefined ? props.entry.id : props.item.id) as TurnItemId,
      }}
    />
  );
}
