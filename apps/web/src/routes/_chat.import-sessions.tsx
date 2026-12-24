import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute, useSearch } from "@tanstack/react-router";

// fork: session import page
import { ForkSessionImportPage } from "../fork/sessionImport/ForkSessionImportPage";

export const Route = createFileRoute("/_chat/import-sessions")({
  component: ImportSessionsRoute,
});

// A typed search schema here widens the search union that upstream links rely on.
function ImportSessionsRoute() {
  const projectId = (useSearch({ strict: false }) as { readonly projectId?: unknown }).projectId;
  return (
    <ForkSessionImportPage
      presetProjectId={
        typeof projectId === "string" && projectId.trim() !== "" ? ProjectId.make(projectId) : null
      }
    />
  );
}
