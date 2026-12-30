import type {
  ForkMcpServerProviders,
  ForkMcpServerProvidersPatch,
} from "@t3tools/contracts/forkMcpServerProviders";
import type { ServerSettings } from "@t3tools/contracts/settings";

type ServerOwners = Pick<ServerSettings, "mcpServers" | "projectSettingsOverrides">;
type Settings = ServerOwners & Pick<ServerSettings, "forkMcpServerProviders">;

/** Server names per owner: the environment, and each project with servers of its own. */
const namesByOwner = (settings: ServerOwners): ReadonlyMap<string, ReadonlySet<string>> =>
  new Map([
    ["environment", new Set(Object.keys(settings.mcpServers))],
    ...Object.entries(settings.projectSettingsOverrides).map(
      ([projectId, project]) =>
        [
          `project:${projectId}`,
          new Set(
            Object.entries(project.mcpServers ?? {}).flatMap(([name, { transport }]) =>
              transport === undefined ? [] : [name],
            ),
          ),
        ] as const,
    ),
  ]);

const without = (left: ReadonlySet<string> | undefined, right: ReadonlySet<string> | undefined) =>
  [...(left ?? [])].filter((name) => right?.has(name) !== true);

/** One name gone and one new for the same owner in one write is a rename. */
const renames = (before: ServerOwners, after: ServerOwners) => {
  const old = namesByOwner(before);
  return [...namesByOwner(after)].flatMap(([owner, names]) => {
    const removed = without(old.get(owner), names);
    const added = without(names, old.get(owner));
    return removed.length === 1 && added.length === 1 ? [[removed[0]!, added[0]!] as const] : [];
  });
};

/** `next` with the patched choices merged in, moved along a rename, and dropped with the last server. */
export function applyForkMcpServerProviders<Next extends Settings>(
  current: Settings,
  next: Next,
  patch: ForkMcpServerProvidersPatch = {},
): Next {
  const stored = current.forkMcpServerProviders;
  const moved = renames(current, next).flatMap(([from, to]) =>
    Object.hasOwn(stored, from) && !Object.hasOwn(stored, to) ? [[to, stored[from]!] as const] : [],
  );
  const left = new Set([...namesByOwner(next).values()].flatMap((names) => [...names]));
  const gone = new Set(
    [...namesByOwner(current).values()].flatMap((names) => without(names, left)),
  );
  const forkMcpServerProviders: ForkMcpServerProviders = Object.fromEntries(
    Object.entries({ ...stored, ...Object.fromEntries(moved), ...patch }).flatMap(([name, ids]) =>
      ids === null || gone.has(name) ? [] : [[name, ids] as const],
    ),
  );
  return { ...next, forkMcpServerProviders };
}
