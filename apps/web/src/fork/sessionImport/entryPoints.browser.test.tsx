import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { filterCommandPaletteGroups } from "~/components/CommandPalette.logic";
import { render } from "../../../test/render";
import {
  ForkSessionImportSettingsRow,
  forkOpenSessionImport,
  forkSessionImportPaletteItem,
  forkSidebarImportMenuItem,
} from "./entryPoints";

const search = (query: string) => {
  const item = forkSessionImportPaletteItem(() => Promise.resolve());
  return filterCommandPaletteGroups({
    activeGroups: [{ value: "actions", label: "Actions", items: [item] }],
    query,
    isInSubmenu: false,
    projectSearchItems: [],
    threadSearchItems: [],
  }).flatMap((group) => group.items.map((entry) => entry.value));
};

describe("session import entry points", () => {
  it("links the settings row to the import page", async () => {
    await using screen = await render(<ForkSessionImportSettingsRow />);
    await expect
      .element(screen.getByRole("link", { name: "Open" }))
      .toHaveAttribute("href", "/import-sessions");
  });

  it("lists the palette item for an import query", () => {
    expect(search("import sess")).toEqual(["action:fork-import-sessions"]);
    expect(search("chat history")).toEqual(["action:fork-import-sessions"]);
    expect(search("terminal")).toEqual([]);
  });

  it("opens the page with the project of the sidebar menu", async () => {
    const navigate = vi.fn(() => Promise.resolve());
    await forkOpenSessionImport(navigate, "project a");
    expect(forkSidebarImportMenuItem.id).toBe("fork-import-sessions");
    expect(navigate).toHaveBeenCalledWith({ href: "/import-sessions?projectId=project%20a" });
  });
});
