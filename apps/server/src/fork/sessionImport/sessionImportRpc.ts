import { FORK_SESSION_IMPORT_WS_METHODS } from "@t3tools/contracts/forkSessionImport";

import type { ForkSessionImport } from "./ForkSessionImport.ts";

export const forkSessionImportRpcHandlers = (service: ForkSessionImport["Service"]) => ({
  [FORK_SESSION_IMPORT_WS_METHODS.catalog]: service.catalog,
  [FORK_SESSION_IMPORT_WS_METHODS.resolve]: service.resolve,
  [FORK_SESSION_IMPORT_WS_METHODS.run]: service.run,
});
