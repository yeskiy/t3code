/* oxlint-disable t3code/no-untranslated-copy -- fork-only English copy */
import {
  type ForkWorkspaceGuardConfig,
  normalizeForkGuardPath,
} from "@t3tools/contracts/forkWorkspaceGuard";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";

export type ForkGuardList = "allow" | "deny";

export type ForkGuardRootResult =
  | { readonly kind: "ok"; readonly guard: ForkWorkspaceGuardConfig }
  | { readonly kind: "error"; readonly message: string };

const WINDOWS_DRIVE = /^[a-zA-Z]:([\\/]|$)/;
const UNC = /^[\\/]{2}[^\\/]/;

/** An absolute path with `.` and `..` resolved and no trailing separator, in its own case and style. */
export function cleanForkGuardRoot(raw: string): string | null {
  const value = raw.trim();
  if (normalizeForkGuardPath(value) === null) return null;
  const unc = UNC.test(value);
  const windows = unc || WINDOWS_DRIVE.test(value);
  const floor = unc ? 2 : windows ? 1 : 0;
  const segments = value
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
    .reduce<ReadonlyArray<string>>(
      (kept, segment) =>
        segment === ".." ? (kept.length > floor ? kept.slice(0, -1) : kept) : kept.concat(segment),
      [],
    )
    .map((segment, index) => (windows && !unc && index === 0 ? segment.toUpperCase() : segment));
  return unc
    ? `\\\\${segments.join("\\")}`
    : windows
      ? segments.length === 1
        ? `${segments[0]}\\`
        : segments.join("\\")
      : `/${segments.join("/")}`;
}

const sameRoot = (a: string, b: string) => normalizeForkGuardPath(a) === normalizeForkGuardPath(b);

const LIST_NAMES: Record<ForkGuardList, string> = { allow: "Allow", deny: "Deny" };

export function addForkGuardRoot(
  guard: ForkWorkspaceGuardConfig | undefined,
  list: ForkGuardList,
  raw: string,
): ForkGuardRootResult {
  const root = cleanForkGuardRoot(raw);
  if (root === null) {
    return { kind: "error", message: "Enter an absolute folder path, for example C:\\Projects" };
  }
  const other: ForkGuardList = list === "allow" ? "deny" : "allow";
  if ((guard?.[list] ?? []).some((existing) => sameRoot(existing, root))) {
    return { kind: "error", message: `This folder is already in the ${LIST_NAMES[list]} list` };
  }
  if ((guard?.[other] ?? []).some((existing) => sameRoot(existing, root))) {
    return {
      kind: "error",
      message: `This folder is in the ${LIST_NAMES[other]} list. Remove it there first`,
    };
  }
  return { kind: "ok", guard: { ...guard, [list]: [...(guard?.[list] ?? []), root] } };
}

/** Removes one root. A list that becomes empty is dropped, so the rule turns off. */
export function removeForkGuardRoot(
  guard: ForkWorkspaceGuardConfig | undefined,
  list: ForkGuardList,
  root: string,
): ForkWorkspaceGuardConfig | undefined {
  const next = (guard?.[list] ?? []).filter((existing) => existing !== root);
  const result: ForkWorkspaceGuardConfig = {
    ...(list === "allow" || guard?.allow === undefined ? {} : { allow: guard.allow }),
    ...(list === "deny" || guard?.deny === undefined ? {} : { deny: guard.deny }),
    ...(next.length === 0 ? {} : { [list]: next }),
  };
  return result.allow === undefined && result.deny === undefined ? undefined : result;
}

export function withForkWorkspaceGuard(
  instance: ProviderInstanceConfig,
  guard: ForkWorkspaceGuardConfig | undefined,
): ProviderInstanceConfig {
  const { workspaceGuard: _omit, ...rest } = instance;
  return guard === undefined
    ? (rest as ProviderInstanceConfig)
    : ({ ...rest, workspaceGuard: guard } as ProviderInstanceConfig);
}

export function forkGuardExceptionThreadIds(
  exceptions: Readonly<Record<string, ReadonlyArray<string> | null | undefined>> | undefined,
  instanceId: string,
): ReadonlyArray<string> {
  return Object.entries(exceptions ?? {})
    .filter(([, instances]) => instances?.includes(instanceId) ?? false)
    .map(([threadId]) => threadId);
}

/** The parent folder of an absolute path, or null at a root. */
export function forkGuardParentFolder(path: string): string | null {
  const clean = cleanForkGuardRoot(path);
  if (clean === null) return null;
  const parent = cleanForkGuardRoot(`${clean.replace(/[\\/]$/, "")}/..`);
  return parent === null || parent === clean ? null : parent;
}
