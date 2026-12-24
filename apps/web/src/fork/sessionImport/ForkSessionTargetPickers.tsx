/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { CheckIcon, ChevronDownIcon, FolderPlusIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "~/components/ui/combobox";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";

export interface ForkImportProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface ForkImportInstance {
  readonly instanceId: string;
  readonly displayName: string;
}

const NEW_PROJECT = "fork:new-project-from-folder";

interface PickerItem {
  readonly id: string;
  readonly title: string;
  readonly root: string;
}

export function ForkProjectPicker(props: {
  readonly projects: ReadonlyArray<ForkImportProject>;
  readonly value: ProjectId | null;
  readonly label: string;
  readonly placeholder?: string;
  readonly onChange: (projectId: ProjectId) => void;
  readonly onCreateFromFolder: (() => Promise<ProjectId | null>) | null;
}) {
  const [query, setQuery] = useState("");
  const items: ReadonlyArray<PickerItem> = [
    ...props.projects
      .toSorted((left, right) => left.title.localeCompare(right.title))
      .map((project) => ({ id: project.id, title: project.title, root: project.workspaceRoot })),
    ...(props.onCreateFromFolder === null
      ? []
      : [{ id: NEW_PROJECT, title: "New project from folder...", root: "" }]),
  ];
  const filtered = items.filter(
    (item) =>
      item.id === NEW_PROJECT ||
      `${item.title}\n${item.root}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const selected = items.find((item) => item.id === props.value) ?? null;

  return (
    <Combobox
      items={items}
      filteredItems={filtered}
      autoHighlight
      itemToStringLabel={(item: PickerItem) => item.title}
      isItemEqualToValue={(left: PickerItem, right: PickerItem) => left.id === right.id}
      value={selected}
      onOpenChange={(open) => {
        if (!open) setQuery("");
      }}
      onValueChange={(item: PickerItem | null) => {
        if (item === null) return;
        if (item.id !== NEW_PROJECT) {
          props.onChange(item.id as ProjectId);
          return;
        }
        void props.onCreateFromFolder?.().then((projectId) => {
          if (projectId !== null) props.onChange(projectId);
        });
      }}
    >
      <ComboboxTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={props.label}
            className="w-full min-w-0 justify-between"
          />
        }
      >
        <span className={selected === null ? "truncate text-muted-foreground" : "truncate"}>
          {selected?.title ?? props.placeholder ?? "Choose a project"}
        </span>
        <ChevronDownIcon className="shrink-0 opacity-60" />
      </ComboboxTrigger>
      <ComboboxPopup align="start" className="w-80">
        <ComboboxSearchInput
          aria-label="Search projects"
          placeholder="Search projects"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxEmpty>No matching projects</ComboboxEmpty>
        <ComboboxList>
          {(item: PickerItem) => (
            <ComboboxItem key={item.id} value={item}>
              {item.id === NEW_PROJECT ? <FolderPlusIcon className="opacity-70" /> : null}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{item.title}</span>
                {item.root === "" ? null : (
                  <span className="block max-w-[17rem] text-muted-foreground text-xs">
                    <MiddleTruncate value={item.root} />
                  </span>
                )}
              </span>
              {item.id === props.value ? <CheckIcon className="ml-auto" /> : null}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

export function ForkInstanceSelect(props: {
  readonly instanceIds: ReadonlyArray<string>;
  readonly names: ReadonlyMap<string, string>;
  readonly value: string | null;
  readonly label: string;
  readonly placeholder?: string;
  readonly onChange: (instanceId: string) => void;
}) {
  const nameOf = (instanceId: string) => props.names.get(instanceId) ?? instanceId;
  return (
    <Select
      value={props.value}
      disabled={props.instanceIds.length === 0}
      onValueChange={(next: string | null) => {
        if (next !== null) props.onChange(next);
      }}
    >
      <SelectTrigger size="xs" aria-label={props.label}>
        <SelectValue>
          {props.value === null ? (
            <span className="text-muted-foreground">{props.placeholder ?? "Instance"}</span>
          ) : (
            nameOf(props.value)
          )}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {props.instanceIds.map((instanceId) => (
          <SelectItem key={instanceId} value={instanceId}>
            {nameOf(instanceId)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
