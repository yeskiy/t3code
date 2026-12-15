import type { ProviderDriverKind } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { claudeHistoryAdapter } from "./claude/ClaudeHistoryAdapter.ts";

import type { NativeHistoryAdapter } from "./NativeHistoryAdapter.ts";

// Hides the adapter state type, so one list holds adapters of every provider.
export interface PackedAdapter {
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly use: <R>(f: <S>(adapter: NativeHistoryAdapter<S>) => R) => R;
}

export const pack = <S>(adapter: NativeHistoryAdapter<S>): PackedAdapter => ({
  driver: adapter.driver,
  label: adapter.label,
  use: (f) => f(adapter),
});

const LABELS: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  pi: "Pi",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  cursor: "Cursor",
  muse: "Muse",
  kiro: "Kiro",
};

export const providerLabel = (driver: ProviderDriverKind): string => LABELS[driver] ?? driver;

export const unsupportedReason = (driver: ProviderDriverKind): string =>
  `History editing is not available for ${providerLabel(driver)} yet.`;

export class NativeHistoryAdapters extends Context.Service<
  NativeHistoryAdapters,
  { readonly forDriver: (driver: ProviderDriverKind) => PackedAdapter | undefined }
>()("t3/fork/historyEdit/native/registry/NativeHistoryAdapters") {}

export const makeAdapters = (adapters: ReadonlyArray<PackedAdapter>) =>
  NativeHistoryAdapters.of({
    forDriver: (driver) => adapters.find((adapter) => adapter.driver === driver),
  });

export const layer = Layer.effect(
  NativeHistoryAdapters,
  Effect.map(claudeHistoryAdapter, (claude) => makeAdapters([pack(claude)])),
);
