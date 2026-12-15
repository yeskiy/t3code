/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { AnyRouter } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";
import { HistoryIcon } from "lucide-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "~/components/CommandPalette.logic";
import { SettingsRow, SettingsSection } from "~/components/settings/settingsLayout";
import { Button } from "~/components/ui/button";

export const FORK_SESSION_IMPORT_PATH = "/import-sessions";

type Navigate = AnyRouter["navigate"];

export const forkOpenSessionImport = (navigate: Navigate, projectId?: string): Promise<void> =>
  projectId === undefined
    ? navigate({ to: FORK_SESSION_IMPORT_PATH })
    : navigate({ href: `${FORK_SESSION_IMPORT_PATH}?projectId=${encodeURIComponent(projectId)}` });

export const forkSidebarImportMenuItem = {
  id: "fork-import-sessions",
  label: "Import sessions into this project",
} as const;

export const forkSessionImportPaletteItem = (navigate: Navigate): CommandPaletteActionItem => ({
  kind: "action",
  value: "action:fork-import-sessions",
  searchTerms: ["import sessions", "agent sessions", "session history", "import chat history"],
  title: "Import agent sessions",
  description: "Pick Claude, Codex, and Pi sessions and import them into projects",
  icon: <HistoryIcon className={ITEM_ICON_CLASS} />,
  run: () => forkOpenSessionImport(navigate),
});

export function ForkSessionImportSettingsRow() {
  return (
    <SettingsSection title="Import agent sessions" hideTitle>
      <SettingsRow
        title="Import agent sessions"
        description="Pick sessions one by one and choose a project and an instance for each"
        control={
          <Button size="sm" variant="outline" render={<Link to={FORK_SESSION_IMPORT_PATH} />}>
            Open
          </Button>
        }
      />
    </SettingsSection>
  );
}
