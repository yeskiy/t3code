import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

import { HASHED_USER_VERSION } from "./hubAlerts.ts";
import { MAX_CLEAR_BYTES } from "./hubSeal.ts";
import { androidRecipientData } from "./t3AlertRules.ts";

export const MESSAGE_MAX_CHARACTERS = 600;
export const MESSAGE_TITLE_MAX_CHARACTERS = 120;
/** `postAlert` in the app cuts at these UTF-16 lengths, also inside of an emoji. */
const PHONE_TITLE_LENGTH = 120;
const PHONE_BODY_LENGTH = 608;

const LIMIT_COUNT = 5;
const LIMIT_MINUTES = 10;

const REASONS = {
  "no-hub": "this PC uses no hub. The user adds one in Settings > Sharing & access.",
  "no-phone":
    "no phone has alerts on. The user turns them on in the phone app, in Settings > Notifications.",
  limit: `this thread sent ${LIMIT_COUNT} messages in the last ${LIMIT_MINUTES} minutes.`,
  "not-sent": "the hub did not confirm the message. T3 Code does not send it later.",
};

/** Has a closed list of reasons, so it can never carry the text of a message. */
export class HubMessageError extends Schema.TaggedError<HubMessageError>()("HubMessageError", {
  reason: Schema.Literals(["no-hub", "no-phone", "limit", "not-sent"]),
}) {
  override get message(): string {
    return `Not sent: ${REASONS[this.reason]}`;
  }
}

const characters = new Intl.Segmenter();
const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Cuts between two whole characters. Half of an emoji in the input becomes U+FFFD. */
const fitText = (input: string, maxLength: number, maxBytes: number) => {
  const text = input.toWellFormed();
  // The two quotes of the JSON text are not part of the budget.
  const fits = (value: string) => value.length <= maxLength && jsonBytes(value) - 2 <= maxBytes;
  if (fits(text)) return text;
  const end = [...characters.segment(text)].findLast(({ index }) =>
    fits(`${text.slice(0, index)}...`),
  );
  return `${text.slice(0, end?.index ?? 0)}...`;
};

/** The clear fields of a message. Without `alert_group` and `active`, it replaces nothing. */
export const messageData = (input: {
  readonly alertId: string;
  readonly recipient: {
    readonly userId: string;
    readonly deviceId: string;
    readonly source: string;
  };
  readonly threadId: string;
  readonly title: string;
  readonly message: string;
  readonly nowMs: number;
}): Readonly<Record<string, string>> => {
  const { deviceId, source, userId } = input.recipient;
  const data = {
    t3_kind: "agent_activity",
    ...androidRecipientData(userId, deviceId, HASHED_USER_VERSION),
    source,
    updated_at: String(input.nowMs),
    alert_id: input.alertId,
    alert_title: fitText(input.title, PHONE_TITLE_LENGTH, MAX_CLEAR_BYTES),
    alert_body: "",
    alert_path: `/threads/${encodeURIComponent(source)}/${encodeURIComponent(input.threadId)}`,
  };
  return {
    ...data,
    alert_body: fitText(input.message, PHONE_BODY_LENGTH, MAX_CLEAR_BYTES - jsonBytes(data)),
  };
};

/** Counts the messages of each thread since the start of the server. */
export const makeMessageLimit = () => {
  const taken = new Map<ThreadId, ReadonlyArray<{ readonly at: number }>>();
  return {
    /** Takes a place and gives the function that frees it, or null when no place is free. */
    take: (threadId: ThreadId, now: number) => {
      taken.forEach((places, id) => {
        const recent = places.filter(({ at }) => now - at < LIMIT_MINUTES * 60_000);
        if (recent.length === 0) taken.delete(id);
        else taken.set(id, recent);
      });
      const places = taken.get(threadId) ?? [];
      if (places.length >= LIMIT_COUNT) return null;
      const place = { at: now };
      taken.set(threadId, [...places, place]);
      return () => {
        taken.set(
          threadId,
          (taken.get(threadId) ?? []).filter((other) => other !== place),
        );
      };
    },
  };
};
