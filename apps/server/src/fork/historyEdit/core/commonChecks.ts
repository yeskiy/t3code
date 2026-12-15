import type { ExpectedEntry, HistoryEntry, Issue } from "../native/NativeHistoryAdapter.ts";

const CONVERSATION: ReadonlySet<HistoryEntry["kind"]> = new Set(["user", "assistant"]);
const MESSAGE_END: ReadonlySet<HistoryEntry["kind"]> = new Set(["user", "assistant", "tool"]);
const TRAILING: ReadonlySet<HistoryEntry["kind"]> = new Set(["reasoning", "other"]);

const lastMessage = <T extends { readonly kind: HistoryEntry["kind"] }>(
  entries: ReadonlyArray<T>,
) => entries.findLast((entry) => !TRAILING.has(entry.kind));

// Checks that every provider shares. An end on a non-message counts only when the edit made it.
export const commonChecks = (
  before: ReadonlyArray<HistoryEntry>,
  after: ReadonlyArray<ExpectedEntry>,
): ReadonlyArray<Issue> => {
  const afterById = new Map(after.map((entry) => [entry.id, entry] as const));
  const end = lastMessage(after);
  const endedWell = MESSAGE_END.has(lastMessage(before)?.kind ?? "user");
  return [
    ...(after.some((entry) => CONVERSATION.has(entry.kind))
      ? []
      : [
          {
            code: "no-conversation",
            message: "The edit removes every user and assistant message.",
          },
        ]),
    ...(end !== undefined && !MESSAGE_END.has(end.kind) && endedWell
      ? [
          {
            code: "ends-on-non-message",
            message: "The conversation must end with a user or assistant message.",
            entryId: end.id,
          },
        ]
      : []),
    ...before
      .filter((entry) => entry.lock !== null)
      .filter((entry) => {
        const kept = afterById.get(entry.id);
        return (
          kept === undefined ||
          kept.text !== entry.text ||
          kept.textChars !== entry.textChars ||
          kept.outputChars !== (entry.tool?.outputChars ?? null)
        );
      })
      .map((entry) => ({
        code: "locked-changed",
        message: "A read-only entry changed.",
        entryId: entry.id,
      })),
    ...before
      .filter((entry) => entry.textChars > 0 && afterById.get(entry.id)?.textChars === 0)
      .map((entry) => ({
        code: "empty-text",
        message: "An edited message cannot be empty. Delete it instead.",
        entryId: entry.id,
      })),
  ];
};
