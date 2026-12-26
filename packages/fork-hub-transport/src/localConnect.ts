// oxlint-disable effecttsgo/node-builtin-import -- The PC connector dials the local server without `fetch`.
// oxlint-disable effecttsgo/global-date -- This callback of Node runs outside Effect.
// oxlint-disable effecttsgo/global-timers -- The wait between two attempts belongs to one socket.
import * as NodeNet from "node:net";
import type * as NodeStream from "node:stream";

const RETRY_WINDOW = 3_000;
const RETRY_DELAY = 50;
const RETRY_CODES = new Set(["ETIMEDOUT", "ECONNREFUSED"]);

type Done = (error: Error | null, socket: NodeStream.Duplex) => void;

/**
 * Gives a `createConnection` that dials again when the local connection fails before it opens.
 * A busy PC drops new loopback connections at times, and no byte of the request was sent then.
 */
export const localConnection =
  (connect: (options: NodeNet.NetConnectOpts) => NodeNet.Socket = NodeNet.connect) =>
  (options: object, done?: Done): undefined => {
    const deadline = Date.now() + RETRY_WINDOW;
    const attempt = () => {
      // An HTTP path in the options would name a local pipe here.
      const socket = connect({ ...options, path: undefined } as unknown as NodeNet.NetConnectOpts);
      const fail = (error: NodeJS.ErrnoException) => {
        if (RETRY_CODES.has(error.code ?? "") && Date.now() < deadline)
          setTimeout(attempt, RETRY_DELAY);
        else done?.(error, socket);
      };
      socket.once("error", fail);
      socket.once("connect", () => {
        socket.off("error", fail);
        done?.(null, socket);
      });
    };
    attempt();
  };
