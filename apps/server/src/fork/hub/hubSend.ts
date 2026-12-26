import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

/** Less than the 10 seconds that T3's publisher waits for one update. */
const SEND_TIMEOUT = "8 seconds";
/** A longer answer is not from a hub. */
const MAX_ANSWER_CHARS = 200;

export type SendOutcome =
  | "sent"
  /** Firebase does not know the phone any more. */
  | "unregistered"
  /** The hub does not accept the secret of this PC. */
  | "refused"
  /** The hub never accepts this message, so a repeat does not help. */
  | "dropped"
  | "retry";

const decodeAnswer = Schema.decodeOption(
  Schema.fromJsonString(Schema.Struct({ status: Schema.Literals(["sent", "unregistered"]) })),
);

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const readAnswer = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  text = "",
): Promise<string> => {
  const { done, value } = await reader.read();
  if (done || text.length > MAX_ANSWER_CHARS) return text;
  return readAnswer(reader, text + Buffer.from(value).toString("latin1"));
};

const outcomeOf = async (response: Response): Promise<SendOutcome> => {
  const { status, body } = response;
  if (status === 401) return "refused";
  if (status === 429 || status >= 500) return "retry";
  if (status !== 200) return "dropped";
  const answer = decodeAnswer(body ? await readAnswer(body.getReader()) : "");
  return Option.match(answer, { onNone: () => "retry", onSome: (value) => value.status });
};

/**
 * Gives one sealed message to the hub. It never fails.
 * It uses `fetch` without the HTTP client of Effect, so no request span exists.
 */
export const sendToHub = Effect.fnUntraced(function* (input: {
  readonly hubUrl: string;
  readonly secret: Redacted.Redacted;
  readonly token: Redacted.Redacted;
  readonly package: string;
  readonly kind: "alert" | "activity";
  readonly collapse: string;
  readonly sealed: string;
}): Effect.fn.Return<{ readonly outcome: SendOutcome; readonly status: number | null }> {
  const fetch = yield* FetchHttpClient.Fetch;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const request = new AbortController();
      try {
        const response = await fetch(new URL("/v1/push", input.hubUrl), {
          method: "POST",
          headers: {
            authorization: `Bearer ${Redacted.value(input.secret)}`,
            "content-type": "application/json",
          },
          body: encodeJson({
            v: 1,
            token: Redacted.value(input.token),
            package: input.package,
            kind: input.kind,
            sealed: input.sealed,
            ...(input.kind === "activity" ? { collapse: input.collapse } : {}),
          }),
          // The secret goes only to the saved address.
          redirect: "manual",
          signal: AbortSignal.any([signal, request.signal]),
        });
        return { outcome: await outcomeOf(response), status: response.status };
      } finally {
        // Ends an answer that nobody reads to its end.
        request.abort();
      }
    },
    // The error can hold the address and the headers, so nothing of it leaves this function.
    catch: () => null,
  }).pipe(
    Effect.timeoutOrElse({ duration: SEND_TIMEOUT, orElse: () => Effect.fail(null) }),
    Effect.orElseSucceed(() => ({ outcome: "retry" as const, status: null })),
  );
});
