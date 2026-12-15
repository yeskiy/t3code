import {
  type ForkSessionCatalogEvent,
  ForkSessionImportError,
  type ForkSessionImportItem,
  type ForkSessionResolveResult,
  type ForkSessionRunInput,
  type ForkSessionRunResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";

import { makeForkSessionCatalog } from "./catalog.ts";

export interface ForkSessionImportShape {
  readonly catalog: (input: {
    readonly refresh?: boolean | undefined;
  }) => Stream.Stream<ForkSessionCatalogEvent, ForkSessionImportError>;
  readonly resolve: (input: {
    readonly items: ReadonlyArray<ForkSessionImportItem>;
  }) => Effect.Effect<ForkSessionResolveResult, ForkSessionImportError>;
  readonly run: (
    input: ForkSessionRunInput,
  ) => Effect.Effect<ForkSessionRunResult, ForkSessionImportError>;
}

export class ForkSessionImport extends Context.Service<ForkSessionImport, ForkSessionImportShape>()(
  "t3/fork/sessionImport/ForkSessionImport",
) {}

const notReady = Effect.fail(new ForkSessionImportError({ message: "Not ready" }));

export const make = Effect.gen(function* () {
  const sessionCatalog = yield* makeForkSessionCatalog;
  return ForkSessionImport.of({
    catalog: sessionCatalog.catalog,
    resolve: Effect.fn("ForkSessionImport.resolve")(function* () {
      return yield* notReady;
    }),
    run: Effect.fn("ForkSessionImport.run")(function* () {
      return yield* notReady;
    }),
  });
});

export const layer = Layer.effect(ForkSessionImport, make);
