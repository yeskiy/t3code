import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { McpServerName } from "./agentTools.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const isProviderInstanceId = Schema.is(ProviderInstanceId);

/** An unreadable entry becomes an empty list, so a damaged choice gives the server to no provider. */
const readChoices = (raw: unknown): Readonly<Record<string, ReadonlyArray<ProviderInstanceId>>> =>
  raw === null || typeof raw !== "object" || Array.isArray(raw)
    ? {}
    : Object.fromEntries(
        Object.entries(raw).map(([name, ids]) => [
          name,
          Array.isArray(ids) ? [...new Set(ids.filter(isProviderInstanceId))] : [],
        ]),
      );

/** Server name to the instances that get it. No entry: every provider. Empty list: no provider. */
export const ForkMcpServerProviders = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Record(Schema.String, Schema.Array(Schema.toType(ProviderInstanceId))),
    SchemaTransformation.transform<
      Readonly<Record<string, ReadonlyArray<ProviderInstanceId>>>,
      unknown
    >({ decode: readChoices, encode: (choices) => choices }),
  ),
  Schema.withDecodingDefault(Effect.succeed({})),
);
export type ForkMcpServerProviders = typeof ForkMcpServerProviders.Type;

/** Merges per server; `null` removes the entry, so every provider gets the server. */
export const ForkMcpServerProvidersPatch = Schema.Record(
  McpServerName,
  Schema.NullOr(Schema.Array(ProviderInstanceId)),
);
export type ForkMcpServerProvidersPatch = typeof ForkMcpServerProvidersPatch.Type;

interface WithChoices {
  readonly forkMcpServerProviders: ForkMcpServerProviders;
}

/** The stored choice of a server, or undefined when every provider gets it. */
export const forkMcpServerChoice = (
  { forkMcpServerProviders }: WithChoices,
  name: string,
): ReadonlyArray<ProviderInstanceId> | undefined =>
  Object.hasOwn(forkMcpServerProviders, name) ? forkMcpServerProviders[name] : undefined;

/** Whether the instance gets the server. An unknown instance gets only servers without a choice. */
export const forkMcpServerReaches = (
  settings: WithChoices,
  name: string,
  instanceId: ProviderInstanceId | undefined,
): boolean => {
  const choice = forkMcpServerChoice(settings, name);
  return choice === undefined || (instanceId !== undefined && choice.includes(instanceId));
};
