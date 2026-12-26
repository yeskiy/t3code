// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's crypto modules have no ECDH, HKDF or AES-GCM.
import * as NodeCrypto from "node:crypto";

/** The push keys of a test phone. */
export const makePushKeys = () => {
  const pair = NodeCrypto.createECDH("prime256v1");
  return {
    publicKey: pair.generateKeys("base64url"),
    privateKey: pair.getPrivateKey("base64url"),
    authSecret: NodeCrypto.randomBytes(16).toString("base64url"),
  };
};
export type PushKeys = ReturnType<typeof makePushKeys>;

/** Opens an RFC 8291 message as the phone does. Throws for a changed message. */
export const openSealed = (sealed: string, keys: PushKeys): string => {
  const body = Buffer.from(sealed, "base64url");
  const [salt, senderKey] = [body.subarray(0, 16), body.subarray(21, 86)];
  if (body.readUInt32BE(16) !== 4096 || body[20] !== 65) throw new Error("Wrong header.");
  const receiver = NodeCrypto.createECDH("prime256v1");
  receiver.setPrivateKey(keys.privateKey, "base64url");
  const derive = (key: Uint8Array, from: Uint8Array, info: string | Uint8Array, length: number) =>
    Buffer.from(NodeCrypto.hkdfSync("sha256", key, from, info, length));
  const ikm = derive(
    receiver.computeSecret(senderKey),
    Buffer.from(keys.authSecret, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), receiver.getPublicKey(), senderKey]),
    32,
  );
  const decipher = NodeCrypto.createDecipheriv(
    "aes-128-gcm",
    derive(ikm, salt, "Content-Encoding: aes128gcm\0", 16),
    derive(ikm, salt, "Content-Encoding: nonce\0", 12),
  );
  decipher.setAuthTag(body.subarray(-16));
  const clear = Buffer.concat([decipher.update(body.subarray(86, -16)), decipher.final()]);
  if (clear.at(-1) !== 2) throw new Error("Wrong last byte.");
  return clear.subarray(0, -1).toString();
};
