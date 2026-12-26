// Adapted from bur4kbey/t3code (MIT). See packages/fork-hub-transport/NOTICE.md.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's crypto modules have no ECDH, HKDF or AES-GCM.
import * as NodeCrypto from "node:crypto";

import * as Schema from "effect/Schema";

/** The encrypted form of this text fits in one FCM message of 4,096 bytes. */
export const MAX_CLEAR_BYTES = 2_700;
const RECORD_SIZE = 4_096;
const POINT_BYTES = 65;
const SECRET_BYTES = 16;

/** Holds no input text and no cause, because both can carry alert text or a key. */
export class SealError extends Schema.TaggedError<SealError>()("SealError", {
  reason: Schema.Literals(["size", "key"]),
}) {
  override get message(): string {
    return `The alert could not be encrypted: ${this.reason}.`;
  }
}

/** RFC 8291 encryption as one `aes128gcm` record. Only tests give the sender key and the salt. */
export function encryptRfc8291(input: {
  readonly payload: Uint8Array;
  /** The P-256 key of the phone as an uncompressed point. */
  readonly publicKey: Uint8Array;
  readonly authSecret: Uint8Array;
  readonly senderPrivateKey?: Uint8Array;
  readonly salt?: Uint8Array;
}): Uint8Array {
  const sender = NodeCrypto.createECDH("prime256v1");
  if (input.senderPrivateKey) sender.setPrivateKey(input.senderPrivateKey);
  else sender.generateKeys();
  const senderPublicKey = sender.getPublicKey();
  const salt = input.salt ?? NodeCrypto.randomBytes(16);
  const derive = (key: Uint8Array, from: Uint8Array, info: string | Uint8Array, length: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", key, from, info, length));
  const ikm = derive(
    sender.computeSecret(input.publicKey),
    input.authSecret,
    Buffer.concat([Buffer.from("WebPush: info\0"), input.publicKey, senderPublicKey]),
    32,
  );
  const cipher = NodeCrypto.createCipheriv(
    "aes-128-gcm",
    derive(ikm, salt, "Content-Encoding: aes128gcm\0", 16),
    derive(ikm, salt, "Content-Encoding: nonce\0", 12),
  );
  const header = Buffer.alloc(5);
  header.writeUInt32BE(RECORD_SIZE);
  header.writeUInt8(senderPublicKey.length, 4);
  return Buffer.concat([
    salt,
    header,
    senderPublicKey,
    cipher.update(input.payload),
    // The byte 2 marks the last record.
    cipher.update(Uint8Array.of(2)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

/** Encrypts the text for one phone as base64url. Throws `SealError`. */
export function sealForPhone(input: {
  readonly data: Readonly<Record<string, string>>;
  readonly publicKey: string;
  readonly authSecret: string;
}): string {
  const payload = Buffer.from(JSON.stringify(input.data));
  if (payload.length > MAX_CLEAR_BYTES) throw new SealError({ reason: "size" });
  const publicKey = Buffer.from(input.publicKey, "base64url");
  const authSecret = Buffer.from(input.authSecret, "base64url");
  if (publicKey.length !== POINT_BYTES || authSecret.length !== SECRET_BYTES)
    throw new SealError({ reason: "key" });
  try {
    return Buffer.from(encryptRfc8291({ payload, publicKey, authSecret })).toString("base64url");
  } catch {
    // The cause can name the key, so the error has none.
    throw new SealError({ reason: "key" });
  }
}
