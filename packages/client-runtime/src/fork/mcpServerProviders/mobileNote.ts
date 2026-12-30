import { forkMcpServerChoice } from "@t3tools/contracts/forkMcpServerProviders";
import type { ServerSettings } from "@t3tools/contracts/settings";

import type { McpServerFormMode } from "../../mcpServerForm.ts";

/** The note of the mobile server form while a provider choice limits the server, else null. */
export const forkMcpServerMobileNote = (
  mode: McpServerFormMode,
  listed: ReadonlyArray<{ readonly environment: { readonly settings: ServerSettings | null } }>,
): string | null =>
  mode.kind === "edit" &&
  listed.some(
    ({ environment: { settings } }) =>
      settings !== null && forkMcpServerChoice(settings, mode.name) !== undefined,
  )
    ? "Only some providers get it. Change this in the web or desktop app"
    : null;
