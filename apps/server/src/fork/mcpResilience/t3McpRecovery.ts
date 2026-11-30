import * as Effect from "effect/Effect";

export interface T3McpServerStatus {
  readonly name: string;
  readonly status: "connected" | "failed" | "needs-auth" | "pending" | "disabled";
  readonly error?: string;
}

export interface T3McpRecoveryQuery<E> {
  readonly mcpServerStatus: Effect.Effect<ReadonlyArray<T3McpServerStatus>, E>;
  readonly reconnectMcpServer: (server: string) => Effect.Effect<void, E>;
}

export type T3McpRecoveryOutcome =
  | { readonly status: "connected" }
  | { readonly status: "pending" }
  | { readonly status: "recovered"; readonly attempts: number }
  | { readonly status: "unavailable"; readonly reason: string };

const PENDING_CHECKS = 10;
const PENDING_CHECK_DELAY = "500 millis";
const RECONNECT_ATTEMPTS = 3;
const RECONNECT_DELAY = "1 second";
const RECONNECT_TIMEOUT = "10 seconds";

export const t3McpInitStatus = (
  servers: ReadonlyArray<{ readonly name: string; readonly status: string }> | undefined,
  server: string,
) => servers?.find((entry) => entry.name === server)?.status;

const errorText = (error: unknown): string =>
  error instanceof Error && error.cause !== undefined
    ? errorText(error.cause)
    : error instanceof Error
      ? error.message
      : String(error);

const readStatus = <E>(query: T3McpRecoveryQuery<E>, server: string) =>
  query.mcpServerStatus.pipe(
    Effect.map((statuses) => statuses.find((entry) => entry.name === server)),
    Effect.orElseSucceed(() => undefined),
  );

const settlePending = <E>(
  query: T3McpRecoveryQuery<E>,
  server: string,
  checksLeft: number,
): Effect.Effect<T3McpServerStatus | undefined> =>
  readStatus(query, server).pipe(
    Effect.filterOrElse(
      (status) => status?.status !== "pending" || checksLeft <= 1,
      () =>
        Effect.sleep(PENDING_CHECK_DELAY).pipe(
          Effect.andThen(settlePending(query, server, checksLeft - 1)),
        ),
    ),
  );

const reconnect = <E>(
  query: T3McpRecoveryQuery<E>,
  server: string,
  attempt: number,
): Effect.Effect<T3McpRecoveryOutcome> =>
  query.reconnectMcpServer(server).pipe(
    Effect.timeout(RECONNECT_TIMEOUT),
    Effect.andThen(readStatus(query, server)),
    Effect.map((status) =>
      status?.status === "connected"
        ? ({ status: "recovered", attempts: attempt } as const)
        : ({
            status: "unavailable",
            reason: status?.error ?? `${server} reports ${status?.status ?? "no status"}`,
          } as const),
    ),
    Effect.catch((error) =>
      readStatus(query, server).pipe(
        Effect.map(
          (status) =>
            ({ status: "unavailable", reason: status?.error ?? errorText(error) }) as const,
        ),
      ),
    ),
    Effect.filterOrElse(
      (outcome) => outcome.status !== "unavailable" || attempt >= RECONNECT_ATTEMPTS,
      () =>
        Effect.sleep(RECONNECT_DELAY).pipe(Effect.andThen(reconnect(query, server, attempt + 1))),
    ),
  );

const t3McpUnavailableNotice = (reason: string) =>
  `T3 tools are not available in this session: ${reason.replace(/\.$/, "")}. Send the message again to retry.`;

const recovering = new WeakSet<object>();

/** Runs one recovery per live query at a time, logs the outcome, and reports a lasting failure. */
export const recoverT3McpAfterInit = <E, E2, R>(input: {
  readonly query: T3McpRecoveryQuery<E>;
  readonly server: string;
  readonly servers: ReadonlyArray<{ readonly name: string; readonly status: string }> | undefined;
  readonly onUnavailable: (notice: string) => Effect.Effect<void, E2, R>;
}): Effect.Effect<void, never, R> =>
  Effect.suspend(() => {
    const initStatus = t3McpInitStatus(input.servers, input.server);
    if ((initStatus !== "failed" && initStatus !== "pending") || recovering.has(input.query)) {
      return Effect.void;
    }
    recovering.add(input.query);
    return recoverT3McpServer({ query: input.query, server: input.server, initStatus }).pipe(
      Effect.tap((outcome) =>
        outcome.status === "connected" || outcome.status === "pending"
          ? Effect.void
          : Effect.logWarning("fork.t3-mcp-recovery", { initStatus, ...outcome }),
      ),
      Effect.flatMap((outcome) =>
        outcome.status === "unavailable"
          ? input.onUnavailable(t3McpUnavailableNotice(outcome.reason))
          : Effect.void,
      ),
      Effect.catchCause((cause) => Effect.logWarning("fork.t3-mcp-recovery-notice", { cause })),
      Effect.ensuring(Effect.sync(() => recovering.delete(input.query))),
    );
  });

/** Reconnects the T3 MCP server when Claude's init reports it failed, or pending and then failed. */
export const recoverT3McpServer = <E>(input: {
  readonly query: T3McpRecoveryQuery<E>;
  readonly server: string;
  readonly initStatus: string | undefined;
}): Effect.Effect<T3McpRecoveryOutcome> =>
  input.initStatus !== "failed" && input.initStatus !== "pending"
    ? Effect.succeed({ status: "connected" })
    : // Claude Code redials a failed server on its own, so read the status before a reconnect.
      settlePending(input.query, input.server, PENDING_CHECKS).pipe(
        Effect.map((status) => status?.status ?? input.initStatus),
        Effect.flatMap((status) =>
          status === "failed"
            ? reconnect(input.query, input.server, 1)
            : Effect.succeed<T3McpRecoveryOutcome>(
                status === "pending" ? { status: "pending" } : { status: "connected" },
              ),
        ),
      );
