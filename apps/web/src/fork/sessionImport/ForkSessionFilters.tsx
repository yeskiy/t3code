/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import { ChevronDownIcon, SearchIcon } from "lucide-react";

import {
  Autocomplete,
  AutocompleteEmpty,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "~/components/ui/autocomplete";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "~/components/ui/input-group";
import { MiddleTruncate } from "~/components/ui/middle-truncate";
import { Menu, MenuCheckboxItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import {
  type ForkImportedFilter,
  type ForkSessionFilters,
  type ForkSortKey,
  defaultFilters,
} from "./catalog.logic";
import { FORK_PROVIDER_LABELS } from "./ForkSessionList";

const SORT_LABELS: Record<ForkSortKey, string> = {
  lastActive: "Last active",
  size: "Size",
  messages: "Messages",
  title: "Title",
};

const IMPORTED_LABELS: Record<ForkImportedFilter, string> = {
  all: "All",
  new: "New",
  imported: "Imported",
};

const MAX_FOLDER_OPTIONS = 200;

function ForkMultiFilter<Value extends string>(props: {
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly value: Value; readonly label: string }>;
  readonly value: ReadonlyArray<Value>;
  readonly onChange: (value: ReadonlyArray<Value>) => void;
}) {
  const picked = props.options.filter((option) => props.value.includes(option.value));
  return (
    <Menu>
      <MenuTrigger
        render={<Button type="button" variant="outline" size="sm" aria-label={props.label} />}
      >
        <span className="text-muted-foreground">{props.label}:</span>
        <span className="max-w-40 truncate">
          {picked.length === 0 ? "All" : picked.map((option) => option.label).join(", ")}
        </span>
        <ChevronDownIcon className="opacity-60" />
      </MenuTrigger>
      <MenuPopup align="start">
        {props.options.map((option) => (
          <MenuCheckboxItem
            key={option.value}
            checked={props.value.includes(option.value)}
            closeOnClick={false}
            onCheckedChange={(checked) =>
              props.onChange(
                checked
                  ? [...props.value, option.value]
                  : props.value.filter((value) => value !== option.value),
              )
            }
          >
            {option.label}
          </MenuCheckboxItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

export function ForkSessionFiltersBar(props: {
  readonly filters: ForkSessionFilters;
  readonly sort: ForkSortKey;
  readonly folders: ReadonlyArray<{ readonly folder: string; readonly count: number }>;
  readonly providers: ReadonlyArray<AgentSessionSource>;
  readonly instances: ReadonlyArray<{ readonly instanceId: string; readonly displayName: string }>;
  readonly onFilters: (filters: ForkSessionFilters) => void;
  readonly onSort: (sort: ForkSortKey) => void;
}) {
  const { filters } = props;
  const update = (patch: Partial<ForkSessionFilters>) => props.onFilters({ ...filters, ...patch });
  const folderItems = props.folders.slice(0, MAX_FOLDER_OPTIONS).map((option) => option.folder);
  const changed = JSON.stringify(filters) !== JSON.stringify(defaultFilters);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="min-w-56 flex-[2_1_18rem]">
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            size="sm"
            value={filters.text}
            onChange={(event) => update({ text: event.target.value })}
            aria-label="Search sessions"
            placeholder="Search title, first prompt, or session ID"
          />
        </InputGroup>
        <div className="min-w-48 flex-[1_1_14rem]">
          <Autocomplete
            items={folderItems}
            value={filters.folder}
            onValueChange={(folder: string) => update({ folder })}
          >
            <AutocompleteInput
              size="sm"
              aria-label="Folder"
              placeholder="Folder contains"
              showClear={filters.folder !== ""}
            />
            <AutocompletePopup align="end" className="w-[min(36rem,calc(100vw-2rem))]">
              <AutocompleteEmpty>No matching folders</AutocompleteEmpty>
              <AutocompleteList>
                {(folder: string) => (
                  <AutocompleteItem key={folder} value={folder}>
                    <MiddleTruncate
                      value={folder}
                      className="min-w-0 max-w-[min(31rem,calc(100vw-7rem))] flex-1"
                    />
                    <span className="ml-auto text-muted-foreground text-xs tabular-nums">
                      {props.folders.find((option) => option.folder === folder)?.count}
                    </span>
                  </AutocompleteItem>
                )}
              </AutocompleteList>
            </AutocompletePopup>
          </Autocomplete>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ForkMultiFilter
          label="Provider"
          options={props.providers.map((provider) => ({
            value: provider,
            label: FORK_PROVIDER_LABELS[provider],
          }))}
          value={filters.providers}
          onChange={(providers) => update({ providers })}
        />
        <ForkMultiFilter
          label="Instance"
          options={props.instances.map((instance) => ({
            value: instance.instanceId,
            label: instance.displayName,
          }))}
          value={filters.instances}
          onChange={(instances) => update({ instances })}
        />
        <div className="flex items-center gap-1.5 text-muted-foreground text-sm">
          <label htmlFor="fork-session-from">From</label>
          <Input
            id="fork-session-from"
            type="date"
            size="sm"
            value={filters.from ?? ""}
            max={filters.to ?? undefined}
            onChange={(event) => update({ from: event.target.value || null })}
            className="w-36"
          />
          <label htmlFor="fork-session-to">to</label>
          <Input
            id="fork-session-to"
            type="date"
            size="sm"
            value={filters.to ?? ""}
            min={filters.from ?? undefined}
            onChange={(event) => update({ to: event.target.value || null })}
            className="w-36"
          />
        </div>
        <ToggleGroup
          aria-label="Import state"
          value={[filters.imported]}
          onValueChange={(next) => {
            const value = next[0];
            if (value === "all" || value === "new" || value === "imported") {
              update({ imported: value });
            }
          }}
        >
          {(Object.keys(IMPORTED_LABELS) as ReadonlyArray<ForkImportedFilter>).map((value) => (
            <Toggle key={value} value={value}>
              {IMPORTED_LABELS[value]}
            </Toggle>
          ))}
        </ToggleGroup>
        <div className="ml-auto flex items-center gap-2">
          {changed ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="sm"
              onClick={() => props.onFilters(defaultFilters)}
            >
              Clear filters
            </Button>
          ) : null}
          <Select
            value={props.sort}
            onValueChange={(next: ForkSortKey | null) => {
              if (next !== null) props.onSort(next);
            }}
          >
            <SelectTrigger size="sm" aria-label="Sort sessions" className="w-40">
              <SelectValue>Sort: {SORT_LABELS[props.sort]}</SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {(Object.keys(SORT_LABELS) as ReadonlyArray<ForkSortKey>).map((key) => (
                <SelectItem key={key} value={key}>
                  {SORT_LABELS[key]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        </div>
      </div>
    </div>
  );
}
