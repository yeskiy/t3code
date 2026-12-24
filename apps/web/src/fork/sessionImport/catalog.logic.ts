import type { AgentSessionSource } from "@t3tools/contracts/agentSessions";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkSessionCatalogEvent,
  ForkSessionCut,
  ForkSessionImportItem,
  ForkSessionRow,
} from "@t3tools/contracts/forkSessionImport";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

export interface ForkCatalogState {
  readonly rows: ReadonlyMap<string, ForkSessionRow>;
  readonly progress: { readonly filesFound: number; readonly filesRead: number } | null;
  readonly done: {
    readonly totalRows: number;
    readonly cuts: ReadonlyArray<ForkSessionCut>;
  } | null;
}

export const emptyCatalogState: ForkCatalogState = { rows: new Map(), progress: null, done: null };

export const reduceCatalogEvent = (
  state: ForkCatalogState,
  event: ForkSessionCatalogEvent,
): ForkCatalogState => {
  switch (event.type) {
    case "rows":
      return {
        ...state,
        rows: new Map([...state.rows, ...event.rows.map((row) => [row.key, row] as const)]),
      };
    case "progress":
      return { ...state, progress: { filesFound: event.filesFound, filesRead: event.filesRead } };
    case "done":
      return { ...state, done: { totalRows: event.totalRows, cuts: event.cuts } };
  }
};

export type ForkImportedFilter = "all" | "new" | "imported";

export interface ForkSessionFilters {
  readonly text: string;
  readonly folder: string;
  readonly providers: ReadonlyArray<AgentSessionSource>;
  readonly instances: ReadonlyArray<string>;
  readonly from: string | null;
  readonly to: string | null;
  readonly imported: ForkImportedFilter;
}

export const defaultFilters: ForkSessionFilters = {
  text: "",
  folder: "",
  providers: [],
  instances: [],
  from: null,
  to: null,
  imported: "all",
};

const normalizeFolder = (folder: string) => folder.replaceAll("\\", "/").toLowerCase();

/** The local calendar day of an ISO time, as `YYYY-MM-DD`. */
const localDay = (iso: string): string =>
  ((date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`)(
    new Date(iso),
  );

export const isImported = (row: ForkSessionRow) => row.imported.some((thread) => !thread.deleted);

const matchesText = (row: ForkSessionRow, text: string) =>
  ((haystack) =>
    text
      .toLowerCase()
      .split(/\s+/)
      .filter((term) => term !== "")
      .every((term) => haystack.includes(term)))(
    `${row.title}\n${row.firstPrompt}\n${row.sessionId}`.toLowerCase(),
  );

const matchesDate = (row: ForkSessionRow, from: string | null, to: string | null) =>
  (from === null && to === null) ||
  (row.lastActiveAt !== null &&
    ((day) => (from === null || day >= from) && (to === null || day <= to))(
      localDay(row.lastActiveAt),
    ));

export const filterRows = (
  rows: Iterable<ForkSessionRow>,
  filters: ForkSessionFilters,
): ReadonlyArray<ForkSessionRow> =>
  [...rows].filter(
    (row) =>
      matchesText(row, filters.text) &&
      (filters.folder.trim() === "" ||
        (row.cwd !== null &&
          normalizeFolder(row.cwd).includes(normalizeFolder(filters.folder.trim())))) &&
      (filters.providers.length === 0 || filters.providers.includes(row.provider)) &&
      (filters.instances.length === 0 ||
        row.instances.some((instance) => filters.instances.includes(instance.instanceId))) &&
      matchesDate(row, filters.from, filters.to) &&
      (filters.imported === "all" || (filters.imported === "imported") === isImported(row)),
  );

export type ForkSortKey = "lastActive" | "size" | "messages" | "title";

const sortValue: Record<Exclude<ForkSortKey, "title">, (row: ForkSessionRow) => number> = {
  lastActive: (row) => (row.lastActiveAt === null ? -Infinity : Date.parse(row.lastActiveAt)),
  size: (row) => row.sizeBytes,
  messages: (row) => row.messageCount ?? -1,
};

export const sortRows = (
  rows: ReadonlyArray<ForkSessionRow>,
  key: ForkSortKey,
): ReadonlyArray<ForkSessionRow> =>
  rows.toSorted((left, right) =>
    key === "title"
      ? (left.title || left.firstPrompt).localeCompare(right.title || right.firstPrompt)
      : sortValue[key](right) - sortValue[key](left),
  );

export const folderOptions = (
  rows: Iterable<ForkSessionRow>,
): ReadonlyArray<{ readonly folder: string; readonly count: number }> =>
  [
    ...[...rows]
      .flatMap((row) => (row.cwd === null ? [] : [row.cwd]))
      .reduce(
        (counts, folder) => counts.set(folder, (counts.get(folder) ?? 0) + 1),
        new Map<string, number>(),
      ),
  ]
    .map(([folder, count]) => ({ folder, count }))
    .toSorted((left, right) => right.count - left.count || left.folder.localeCompare(right.folder));

export interface ForkRowTarget {
  readonly projectId: ProjectId | null;
  readonly instanceId: string;
}
export type ForkTargets = ReadonlyMap<string, ForkRowTarget>;

/** The server puts the suggested instance first in `row.instances`. */
export const defaultTarget = (
  row: ForkSessionRow,
  presetProjectId: ProjectId | null = null,
): ForkRowTarget => ({
  projectId: presetProjectId ?? row.suggestedProjectId,
  instanceId: row.instances[0]?.instanceId ?? row.provider,
});

export const targetOf = (
  row: ForkSessionRow,
  targets: ForkTargets,
  presetProjectId: ProjectId | null = null,
): ForkRowTarget => targets.get(row.key) ?? defaultTarget(row, presetProjectId);

export const selectAllMatching = (
  selected: ReadonlySet<string>,
  visible: ReadonlyArray<ForkSessionRow>,
): ReadonlySet<string> => new Set([...selected, ...visible.map((row) => row.key)]);

export const setTargetForSelection = (
  targets: ForkTargets,
  selected: ReadonlySet<string>,
  rows: ReadonlyMap<string, ForkSessionRow>,
  patch: Partial<ForkRowTarget>,
  presetProjectId: ProjectId | null = null,
): ForkTargets =>
  new Map([
    ...targets,
    ...[...selected].flatMap((key) => {
      const row = rows.get(key);
      return row === undefined ||
        (patch.instanceId !== undefined &&
          !row.instances.some((instance) => instance.instanceId === patch.instanceId))
        ? []
        : [[key, { ...targetOf(row, targets, presetProjectId), ...patch }] as const];
    }),
  ]);

/** Instances that every selected row can use, in the order of the first row. */
export const commonInstances = (
  selected: ReadonlySet<string>,
  rows: ReadonlyMap<string, ForkSessionRow>,
): ReadonlyArray<string> =>
  ((picked) =>
    picked.length === 0
      ? []
      : picked[0]!.instances
          .map((instance) => instance.instanceId as string)
          .filter((id) =>
            picked.every((row) => row.instances.some((instance) => instance.instanceId === id)),
          ))([...selected].flatMap((key) => (rows.has(key) ? [rows.get(key)!] : [])));

export const importItems = (
  selected: ReadonlySet<string>,
  rows: ReadonlyMap<string, ForkSessionRow>,
  targets: ForkTargets,
  presetProjectId: ProjectId | null = null,
): ReadonlyArray<ForkSessionImportItem> =>
  [...selected].flatMap((key) => {
    const row = rows.get(key);
    if (row === undefined) return [];
    const target = targetOf(row, targets, presetProjectId);
    return [
      { key, instanceId: ProviderInstanceId.make(target.instanceId), projectId: target.projectId },
    ];
  });
