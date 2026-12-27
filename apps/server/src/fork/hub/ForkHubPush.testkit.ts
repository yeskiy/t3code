import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ForkHubPush } from "./ForkHubPush.ts";

const unused = () => Effect.die("unused");

/** A sender without a hub. A test gives the methods that it needs. */
export const layerTestPush = (methods: Partial<ForkHubPush["Service"]> = {}) =>
  Layer.succeed(ForkHubPush, {
    register: unused,
    unregister: unused,
    notify: unused,
    ...methods,
  });
