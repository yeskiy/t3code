import type { HubStreamRequest } from "@t3tools/fork-hub-transport/node";
import { computeDpopJwkThumbprint, DpopPublicJwk } from "@t3tools/shared/dpop";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** A phone key and the key of one of its sessions. A phone can have several sessions. */
export const PairedPhone = Schema.Struct({ phone: Schema.String, thumbprint: Schema.String });
export type PairedPhone = typeof PairedPhone.Type;

const TOKEN_REQUEST = "POST /oauth/token";
const PAIRING_REQUESTS = new Set(["GET /.well-known/t3/environment", TOKEN_REQUEST]);
const PAIRED_PATHS = new Set(["/ws", "/ws/voice", "/api/projects", "/api/projects/mutate"]);
const PAIRED_PREFIXES = [
  "/api/auth/",
  "/api/orchestration/",
  "/api/pull-requests/",
  "/api/preview/",
  "/api/preview-stream/",
  "/api/voice/",
  "/api/assets/",
  "/api/attachments/",
  "/api/device-hub/",
];

export const isTokenRequest = (request: HubStreamRequest) =>
  `${request.method} ${request.path.split("?", 1)[0]}` === TOKEN_REQUEST;

function decodeOnce(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

// The router decodes some escapes later, so a separator or a dot may not hide in a second layer.
const HIDDEN = /\\|\/\/|%(?:2e|2f|5c|25)/i;

function isPlainPath(path: string): boolean {
  const decoded = decodeOnce(path);
  return (
    decoded !== null &&
    !path.includes("#") &&
    !decoded.includes("\0") &&
    !HIDDEN.test(decoded) &&
    !decoded.split("/").some((part) => part === "." || part === "..")
  );
}

/** Decides if a phone may send this request to the local server. */
export function decideAccess(input: {
  readonly request: HubStreamRequest;
  readonly paired: boolean;
  readonly pairingOpen: boolean;
}): 200 | 400 | 403 {
  const { request, paired, pairingOpen } = input;
  const path = request.path.split("?", 1)[0] ?? "";
  const pairing = PAIRING_REQUESTS.has(`${request.method} ${path}`);
  const known = PAIRED_PATHS.has(path) || PAIRED_PREFIXES.some((prefix) => path.startsWith(prefix));
  const allowed = paired ? pairing || known : pairing && pairingOpen;
  if (!allowed || !isPlainPath(path)) return 403;
  return isTokenRequest(request) && dpopThumbprint(request.dpop) === null ? 400 : 200;
}

const decodeProofHeader = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      typ: Schema.Literal("dpop+jwt"),
      alg: Schema.Literal("ES256"),
      jwk: DpopPublicJwk,
    }),
  ),
);

/** The thumbprint of the key in a proof. The server checks the signature of the proof. */
export function dpopThumbprint(proof: string | null): string | null {
  const [header = "", ...rest] = (proof ?? "").split(".");
  if (rest.length !== 2) return null;
  return Option.getSuccess(Base64Url.decodeString(header)).pipe(
    Option.flatMap(decodeProofHeader),
    Option.map(({ jwk }) => computeDpopJwkThumbprint(jwk)),
    Option.getOrNull,
  );
}

export const keepPairedPhones = (
  phones: ReadonlyArray<PairedPhone>,
  active: ReadonlySet<string>,
): ReadonlyArray<PairedPhone> => phones.filter(({ thumbprint }) => active.has(thumbprint));
