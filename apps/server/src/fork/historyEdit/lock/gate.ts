export type GateDecision = "pass" | "hold" | "refuse";

const REFUSED_TYPES: ReadonlySet<string> = new Set([
  "queued-run.start",
  "queue.resume",
  "queued-message.promote-to-steer",
  "prepared-run.retry",
  "run.output.submit",
  "thread.guest-message.submit",
  "runtime-request.respond",
]);

const CLIENT_SOURCES: ReadonlySet<string> = new Set(["web", "mobile"]);

export const LOCKED_DETAIL = "This thread is in history edit mode. Save or cancel the edit first.";

// A client send is refused. Other senders queue a run that starts after the mode closes.
export const decideGate = (input: {
  readonly locked: boolean;
  readonly commandType: string;
  readonly creationSource: string | undefined;
}): GateDecision =>
  !input.locked
    ? "pass"
    : REFUSED_TYPES.has(input.commandType)
      ? "refuse"
      : input.commandType === "message.dispatch"
        ? CLIENT_SOURCES.has(input.creationSource ?? "")
          ? "refuse"
          : "hold"
        : "pass";
