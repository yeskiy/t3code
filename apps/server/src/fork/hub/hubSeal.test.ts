import { assert, describe, it } from "@effect/vitest";

import { encryptRfc8291, MAX_CLEAR_BYTES, SealError, sealForPhone } from "./hubSeal.ts";
import { makePushKeys, openSealed } from "./hubSeal.testkit.ts";
import fixture from "./testdata/hub-sealed-v1.json" with { type: "json" };

const bytes = (value: string) => Buffer.from(value.replace(/\s/g, ""), "base64url");

/** Text whose JSON form has exactly this number of bytes. */
const dataOf = (size: number) => ({ a: "x".repeat(size - JSON.stringify({ a: "" }).length) });

const failure = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return assert.fail("The call did not fail.");
};

describe("sealed alert", () => {
  it("makes the message of RFC 8291, appendix A", () => {
    const body = encryptRfc8291({
      payload: bytes("V2hlbiBJIGdyb3cgdXAsIEkgd2FudCB0byBiZSBhIHdhdGVybWVsb24"),
      publicKey: bytes(`BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8
        pZGH6SRpkNtoIAiw4`),
      authSecret: bytes("BTBZMqHH6r4Tts7J_aSIgg"),
      senderPrivateKey: bytes("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      salt: bytes("DGv6ra1nlYgDCS1FRnbzlw"),
    });
    // The RFC lists the header and the encrypted text on their own.
    const header = bytes(`DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z 9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml
      mlMoZIIgDll6e3vCYLocInmYWAmS6Tlz AC8wEqKK6PBru3jl7A8`);
    const encrypted = bytes(`8pfeW0KbunFT06SuDKoJH9Ql87S1QUrd irN6GcG7sFz1y1sqLgVi1VhjVkHsUoEs
      bI_0LpXMuGvnzQ`);
    assert.equal(
      Buffer.from(body).toString("hex"),
      Buffer.concat([header, encrypted]).toString("hex"),
    );
  });

  it("opens only without a change, and only for the phone that it is for", () => {
    const keys = makePushKeys();
    const sealed = sealForPhone({ data: { alert_title: "Перевірка" }, ...keys });
    assert.equal(openSealed(sealed, keys), '{"alert_title":"Перевірка"}');
    assert.throws(() => openSealed(sealed, makePushKeys()));
    assert.throws(() => openSealed(sealed, { ...keys, authSecret: makePushKeys().authSecret }));
    [0, 16, 20, 21, 50, 86, bytes(sealed).length - 1].forEach((index) => {
      const changed = bytes(sealed);
      changed[index]! ^= 1;
      assert.instanceOf(
        failure(() => openSealed(changed.toString("base64url"), keys)),
        Error,
        `byte ${index}`,
      );
    });
  });

  it("fits the largest text in one FCM message and refuses one more byte", () => {
    const keys = makePushKeys();
    const sealed = sealForPhone({ data: dataOf(MAX_CLEAR_BYTES), ...keys });
    assert.equal(sealed.length, 3738);
    assert.isBelow(JSON.stringify({ t3_kind: "hub_sealed", v: "1", s: sealed }).length, 4096);
    assert.deepEqual(
      failure(() => sealForPhone({ data: dataOf(MAX_CLEAR_BYTES + 1), ...keys })),
      new SealError({ reason: "size" }),
    );
  });

  it("refuses a wrong key with an error that holds no input", () => {
    const keys = makePushKeys();
    const offCurve = Buffer.concat([Uint8Array.of(4), Buffer.alloc(64, 7)]).toString("base64url");
    [
      { publicKey: offCurve },
      { publicKey: keys.publicKey.slice(0, 43) },
      { authSecret: keys.authSecret.slice(0, 10) },
    ].forEach((wrong) => {
      const error = failure(() =>
        sealForPhone({ data: { alert_title: "Private title" }, ...keys, ...wrong }),
      );
      assert.instanceOf(error, SealError);
      assert.isUndefined((error as SealError).cause);
      assert.equal(`${error}`, "SealError: The alert could not be encrypted: key.");
    });
  });

  it("opens the message that the Kotlin test of the app reads", () => {
    assert.equal(
      openSealed(fixture.sealed, {
        publicKey: fixture.testOnlyReceiverPublicKey,
        privateKey: fixture.testOnlyReceiverPrivateKey,
        authSecret: fixture.testOnlyAuthSecret,
      }),
      fixture.clear,
    );
  });
});
