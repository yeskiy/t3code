import type { HubStreamRequest } from "@t3tools/fork-hub-transport/node";
import { describe, expect, it } from "@effect/vitest";
import * as Base64Url from "effect/encoding/Base64Url";

import { decideAccess, dpopThumbprint, keepPairedPhones } from "./hubAccess.ts";

const proof = (header: unknown) => `${Base64Url.encode(JSON.stringify(header))}.e30.signature`;
const jwk = { kty: "EC", crv: "P-256", x: "eA", y: "eQ" };
const PROOF = proof({ typ: "dpop+jwt", alg: "ES256", jwk });

const access = (
  line: string,
  state: { readonly paired?: boolean; readonly pairingOpen?: boolean; readonly dpop?: null } = {},
) => {
  const [method = "", path = ""] = line.split(" ");
  const request: HubStreamRequest = {
    phone: "phone",
    type: path.startsWith("/ws") ? "websocket" : "http",
    method,
    path,
    dpop: state.dpop === null ? null : PROOF,
  };
  return decideAccess({
    request,
    paired: state.paired ?? false,
    pairingOpen: state.pairingOpen ?? false,
  });
};

const PAIRING = ["GET /.well-known/t3/environment", "POST /oauth/token"];
const PAIRED = [
  "GET /ws?wsTicket=a&dpop=b",
  "GET /ws/voice",
  "GET /api/projects",
  "POST /api/projects/mutate",
  "GET /api/auth/session",
  "POST /api/auth/websocket-ticket/rpc",
  "GET /api/orchestration/threads/thread-1/bounded?limit=5",
  "POST /api/pull-requests/diff",
  "GET /api/preview/tunnel?port=1",
  "GET /api/preview-stream/tab",
  "GET /api/voice/status",
  "GET /api/assets/token.signature/a%20..%20100%25%20%23b.png",
  "POST /api/attachments/upload/token.signature",
  "GET /api/device-hub/vendor/serve-sim/api/screenshot?device=../x",
];
const REFUSED = [
  "GET /",
  "GET /index.html",
  "POST /mcp",
  "GET /wss",
  "POST /oauth/mcp/register",
  "GET /oauth/token",
  "POST /oauth/token/",
  "POST /oauth/token;a",
  "POST /api/hooks/a/b",
  "POST /api/guest/redeem",
  "GET /api/links/thread/stream",
  "POST /api/peer-link/client-pairing",
  "POST /api/connect/link-proof",
  "POST /api/observability/v1/traces",
  "GET /api/preview-streams",
  "GET /api/assets/../hooks/a/b",
  "GET /api/assets/%2e%2e/hooks/a/b",
  "GET /api/assets/.%2E/hooks/a/b",
  "GET /api/assets/..%2fhooks/a/b",
  "GET /api/assets/..%5chooks/a/b",
  "GET /api/assets/a%5cb",
  "GET /api/assets/a\\b",
  "GET /api/assets/%252e%252e/hooks/a/b",
  "GET /api/assets/a%252fb",
  "GET /api/assets/%25252e%25252e/hooks",
  "GET /api/assets/./a",
  "GET /api//hooks",
  "GET /api/assets//hooks",
  "GET /api/assets/a%2f%2fb",
  "GET /api%2fassets/a/b",
  "GET /%61pi/assets/a/b",
  "GET /API/assets/a/b",
  "GET /api/assets/%zz",
  "GET /api/assets/%ff",
  "GET /api/assets/a%00b",
  "GET /api/assets/a#b",
];

describe("hub gate", () => {
  it.each([...PAIRING, ...PAIRED])("lets a paired phone call %s", (line) => {
    expect(access(line, { paired: true })).toBe(200);
  });

  it.each(REFUSED)("refuses %s for each phone", (line) => {
    expect(access(line, { paired: true, pairingOpen: true })).toBe(403);
    expect(access(line, { pairingOpen: true })).toBe(403);
  });

  it("lets an unknown phone only pair, and only while a link is open", () => {
    expect(PAIRING.map((line) => access(line, { pairingOpen: true }))).toEqual([200, 200]);
    expect(PAIRED.map((line) => access(line, { pairingOpen: true }))).toEqual(
      PAIRED.map(() => 403),
    );
    expect([...PAIRING, ...PAIRED].map((line) => access(line))).toEqual(
      [...PAIRING, ...PAIRED].map(() => 403),
    );
  });

  it("asks for a proof before the one-time code reaches the server", () => {
    expect(access("POST /oauth/token", { paired: true, dpop: null })).toBe(400);
    expect(access("POST /oauth/token", { pairingOpen: true, dpop: null })).toBe(400);
    expect(access("POST /oauth/token", { dpop: null })).toBe(403);
  });
});

describe("dpopThumbprint", () => {
  it("reads only the public P-256 key of a proof", () => {
    expect(dpopThumbprint(PROOF)).toMatch(/^[\w-]{43}$/);
    expect(
      [
        null,
        "",
        "%.a.b",
        `${PROOF}, ${PROOF}`,
        proof({ jwk }),
        proof({ typ: "dpop+jwt", alg: "ES256", jwk: { ...jwk, crv: "P-384" } }),
      ].map(dpopThumbprint),
    ).toEqual([null, null, null, null, null, null]);
  });
});

it("keeps each phone that has a session and no other", () => {
  const phones = [
    { phone: "a", thumbprint: "1" },
    { phone: "a", thumbprint: "2" },
    { phone: "b", thumbprint: "3" },
  ];
  expect(keepPairedPhones(phones, new Set(["2", "4"]))).toEqual([phones[1]]);
});
