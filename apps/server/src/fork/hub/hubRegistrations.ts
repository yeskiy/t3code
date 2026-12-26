import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { ForkHubError, ForkHubPushRegisterInput } from "@t3tools/contracts/forkHub";
import {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
} from "@t3tools/contracts/relay";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ServerSecretStore from "../../auth/ServerSecretStore.ts";

const REGISTRATIONS_SECRET = "fork-hub-push";
const PROGRESS_SECRET = "fork-hub-push-state";
export const MAX_REGISTRATIONS = 20;

/** One phone that gets alerts. It belongs to the session that registered it. */
const Registration = Schema.Struct({
  sessionId: AuthSessionId,
  ...ForkHubPushRegisterInput.fields,
});
export type Registration = typeof Registration.Type;

const Registrations = Schema.Struct({
  /** An opaque name of this PC. The phone keeps only the newest card message with this name. */
  collapse: Schema.String,
  phones: Schema.Array(Registration),
});
type Registrations = typeof Registrations.Type;

/** The last state of one thread that a phone got. `text` is a hash of the whole state. */
const Taken = Schema.Struct({ event: Schema.String, text: Schema.String });

const PhoneMemory = Schema.Struct({
  baseline: Schema.NullOr(RelayAgentActivityAggregateState),
  delivered: Schema.Boolean,
  taken: Schema.Record(Schema.String, Taken),
});
export type PhoneMemory = typeof PhoneMemory.Type;

const Progress = Schema.Struct({
  rows: Schema.Array(RelayAgentActivityState),
  phones: Schema.Record(Schema.String, PhoneMemory),
});
type Progress = typeof Progress.Type;

const RegistrationsJson = Schema.fromJsonString(Registrations);
const ProgressJson = Schema.fromJsonString(Progress);
const decodeRegistrations = Schema.decodeOption(RegistrationsJson);
const encodeRegistrations = Schema.encodeEffect(RegistrationsJson);
const decodeProgress = Schema.decodeOption(ProgressJson);
const encodeProgress = Schema.encodeEffect(ProgressJson);

/**
 * The registrations and what each phone already got, in the secret store of this server.
 * The second file keeps a restart from a repeat of old alerts.
 */
export const makePushStore = (secrets: ServerSecretStore.ServerSecretStore["Service"]) => {
  const read = <A>(name: string, decode: (text: string) => Option.Option<A>) =>
    secrets.get(name).pipe(
      Effect.map(Option.flatMap((bytes) => decode(new TextDecoder().decode(bytes)))),
      // An unreadable file is as good as no file: each phone registers again when it connects.
      Effect.orElseSucceed(Option.none<A>),
      Effect.map(Option.getOrUndefined),
    );
  const write = (name: string, text: Effect.Effect<string, Schema.SchemaError>) =>
    text.pipe(
      Effect.flatMap((value) => secrets.set(name, new TextEncoder().encode(value))),
      // oxlint-disable-next-line t3code/require-error-cause -- A decode error can hold a token, and this error reaches the client.
      Effect.mapError(() => new ForkHubError({ reason: "storage" })),
    );
  return {
    load: read(REGISTRATIONS_SECRET, decodeRegistrations),
    save: (value: Registrations) => write(REGISTRATIONS_SECRET, encodeRegistrations(value)),
    loadProgress: read(PROGRESS_SECRET, decodeProgress),
    saveProgress: (value: Progress) => write(PROGRESS_SECRET, encodeProgress(value)),
  };
};
