/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ArrowUpIcon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { filesystemEnvironment, useFilesystemReadAccess } from "~/state/filesystem";
import { useEnvironmentQuery } from "~/state/query";
import { cleanForkGuardRoot, forkGuardParentFolder } from "./workspaceGuardSettings.logic";

/** Browses the folders of the environment host, so it also works for a remote server. */
export function ForkGuardFolderDialog({
  environmentId,
  open,
  title,
  onOpenChange,
  onPick,
}: {
  readonly environmentId: EnvironmentId;
  readonly open: boolean;
  readonly title: string;
  readonly onOpenChange: (open: boolean) => void;
  /** Returns an error message, or null when the folder was added. */
  readonly onPick: (path: string) => string | null;
}) {
  const [folder, setFolder] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const access = useFilesystemReadAccess(environmentId);
  const browse = useEnvironmentQuery(
    open && access.canReadFiles
      ? filesystemEnvironment.browse({
          environmentId,
          input: { partialPath: folder === null ? "~" : `${folder}/` },
        })
      : null,
  );
  const current = browse.data?.parentPath ?? folder;
  const parent = current === null ? null : forkGuardParentFolder(current);
  const target = draft.trim() || current || "";
  const goTo = (path: string) => {
    setFolder(path);
    setDraft(path);
    setError(null);
  };
  const pick = () => {
    const problem = onPick(target);
    setError(problem);
    if (problem === null) close();
  };
  const close = () => {
    setFolder(null);
    setDraft("");
    setError(null);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Open a folder below, or enter its absolute path</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="flex gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const clean = cleanForkGuardRoot(draft);
              if (clean === null)
                setError("Enter an absolute folder path, for example C:\\Projects");
              else goTo(clean);
            }}
          >
            <Input
              aria-label="Folder path"
              size="sm"
              value={draft || (current ?? "")}
              placeholder="C:\Projects"
              spellCheck={false}
              aria-invalid={error !== null || undefined}
              onChange={(event) => {
                setDraft(event.target.value);
                setError(null);
              }}
            />
            <Button type="submit" size="sm" variant="outline">
              Open
            </Button>
          </form>
          {error !== null ? <p className="mt-1.5 text-xs text-destructive">{error}</p> : null}
          <div className="mt-3 h-64 overflow-y-auto rounded-lg border border-border/70">
            {!access.canReadFiles && !access.isPending ? (
              <p className="p-3 text-xs text-muted-foreground">
                {access.error ?? "This connection cannot browse host folders"}
              </p>
            ) : browse.error !== null ? (
              <p className="p-3 text-xs text-destructive">{browse.error}</p>
            ) : (
              <ul aria-label="Folders" className="divide-y divide-border/50">
                {parent !== null ? (
                  <li>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm text-muted-foreground hover:bg-accent/50"
                      onClick={() => goTo(parent)}
                    >
                      <ArrowUpIcon aria-hidden className="size-3.5" />
                      Parent folder
                    </button>
                  </li>
                ) : null}
                {(browse.data?.entries ?? []).map((entry) => (
                  <li key={entry.fullPath}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-start text-sm hover:bg-accent/50"
                      onClick={() => goTo(entry.fullPath)}
                    >
                      <FolderIcon aria-hidden className="size-3.5 text-muted-foreground" />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />}>Cancel</DialogClose>
          <Button disabled={target === ""} onClick={pick}>
            Add this folder
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
