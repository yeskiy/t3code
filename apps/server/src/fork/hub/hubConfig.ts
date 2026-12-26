// Adapted from njzydark/t3code (MIT). See packages/fork-hub-transport/NOTICE.md.
import { FORK_HUB_SECRET_PATTERN, ForkHubError } from "@t3tools/contracts/forkHub";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import { PairedPhone } from "./hubAccess.ts";

const CONFIG_SECRET = "fork-hub-config";
const IDENTITY_SECRET = "fork-hub-identity";
const PHONES_SECRET = "fork-hub-phones";

const HubConfig = Schema.Struct({
  hubUrl: Schema.String,
  enabled: Schema.Boolean,
  secret: Schema.String.check(Schema.isPattern(FORK_HUB_SECRET_PATTERN)),
});
export type HubConfig = typeof HubConfig.Type;

const HubIdentity = Schema.Struct({
  version: Schema.Literal(1),
  privateKey: Schema.String,
  peerId: Schema.String,
});
export type HubIdentity = typeof HubIdentity.Type;

const ConfigJson = Schema.fromJsonString(HubConfig);
const IdentityJson = Schema.fromJsonString(HubIdentity);
const PhonesJson = Schema.fromJsonString(Schema.Array(PairedPhone));
const decodeConfig = Schema.decodeEffect(ConfigJson);
const encodeConfig = Schema.encodeEffect(ConfigJson);
const decodeIdentity = Schema.decodeEffect(IdentityJson);
const encodeIdentity = Schema.encodeEffect(IdentityJson);
const decodePhones = Schema.decodeOption(PhonesJson);
const encodePhones = Schema.encodeEffect(PhonesJson);

// oxlint-disable-next-line t3code/require-error-cause -- A decode error can hold a part of a secret, and this error reaches the client.
const asStorageError = Effect.mapError(() => new ForkHubError({ reason: "storage" }));

/** The hub files in the secret store of this server. */
export const makeHubStore = (secrets: ServerSecretStore.ServerSecretStore["Service"]) => {
  const read = (name: string) =>
    secrets
      .get(name)
      .pipe(Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))), asStorageError);
  const write = (name: string, text: Effect.Effect<string, Schema.SchemaError>) =>
    text.pipe(
      Effect.flatMap((value) => secrets.set(name, new TextEncoder().encode(value))),
      asStorageError,
    );
  const loadIdentity = read(IDENTITY_SECRET).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeedNone,
        onSome: (text) => decodeIdentity(text).pipe(Effect.asSome, asStorageError),
      }),
    ),
  );
  const createIdentity = Effect.gen(function* () {
    const keys = yield* Effect.promise(async () =>
      (await import("@t3tools/fork-hub-transport/secure")).generateIdentity(),
    );
    const text = yield* encodeIdentity({ version: 1, ...keys });
    // A second server can create the key first. Then its key counts.
    yield* secrets
      .create(IDENTITY_SECRET, new TextEncoder().encode(text))
      .pipe(Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () => Effect.void));
  }).pipe(asStorageError);

  return {
    loadConfig: read(CONFIG_SECRET).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.undefined,
          onSome: (text) => decodeConfig(text).pipe(asStorageError),
        }),
      ),
    ),
    saveConfig: (config: HubConfig) => write(CONFIG_SECRET, encodeConfig(config)),
    removeConfig: secrets.remove(CONFIG_SECRET).pipe(asStorageError),
    /** The key pair of this PC. The first call creates it. */
    identity: Effect.gen(function* () {
      const found = yield* loadIdentity;
      if (Option.isSome(found)) return found.value;
      yield* createIdentity;
      return yield* loadIdentity.pipe(Effect.flatMap(Effect.fromOption), asStorageError);
    }),
    loadPhones: read(PHONES_SECRET).pipe(
      Effect.map((text) => Option.getOrElse(Option.flatMap(text, decodePhones), () => [])),
    ),
    savePhones: (phones: ReadonlyArray<PairedPhone>) => write(PHONES_SECRET, encodePhones(phones)),
  };
};
