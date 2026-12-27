import type { ConnectionCatalogEntry } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";

export const isHubEntry = ({ profile }: ConnectionCatalogEntry) => {
  const saved = Option.getOrNull(profile);
  return saved?._tag === "BearerConnectionProfile" && saved.hub !== undefined;
};

/** The number of the open session of each saved PC, or null while the PC is away. */
export const hubPcsAtom = Atom.make((get): ReadonlyMap<EnvironmentId, number | null> | null => {
  const { isReady, entries } = get(environmentCatalog.catalogValueAtom);
  if (!isReady) return null;
  const next = new Map(
    [...entries]
      .filter(([, entry]) => isHubEntry(entry))
      .map(([id]): [EnvironmentId, number | null] => {
        const state = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);
        return [id, state?.phase === "connected" ? state.generation : null];
      }),
  );
  const last = Option.getOrNull(get.self<ReadonlyMap<EnvironmentId, number | null> | null>());
  const same = last?.size === next.size && [...next].every(([id, value]) => last.get(id) === value);
  return same ? last : next;
}).pipe(Atom.withLabel("fork:hub-pcs"));
