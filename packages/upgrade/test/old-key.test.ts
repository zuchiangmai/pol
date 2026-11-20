// The recovery key a V0.2 person holds (oldKey.ts): read with or without its
// prefix and with the spaces a printed sheet has; a wrong character is told
// from something that is no such key; person-os's backup code is the same
// seed. What comes out is the identity a keyring of version 1 holds, so a
// person who never changed their key continues as the same did:zu by either
// way in. Made-up keys only.

import type { HeldRecord } from "@pol/device";
import { Cid, DRISL, type Header, randomSecretKey, secretKeySigner, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { continueAs, keysOf, type OldIdentity, zuPubOf } from "../src/identity.ts";
import { OLD_KEY_PREFIX, parseOldKey } from "../src/oldKey.ts";
import { FROM_TYPE } from "../src/records.ts";
import { identityOf } from "../src/v02.ts";
import { keyStringOf, personOsOf } from "./key-text.ts";

const SEED = new Uint8Array(32).map((_, i) => (i * 7 + 3) % 256);
const ID = identityOf(`did:key:${secretKeySigner(SEED).pub}`);
const KEY = keyStringOf(SEED);

test("a key is read with its prefix, without it, and with the spaces and line breaks it was printed with", () => {
  const whole = parseOldKey(KEY);
  expect(whole).toEqual({ old: { id: ID, privateKey: { type: "seed", seed: SEED } } });
  const bare = KEY.slice(OLD_KEY_PREFIX.length);
  expect(parseOldKey(bare)).toEqual(whole);
  const grouped = `  ${OLD_KEY_PREFIX} ${bare.match(/.{1,4}/g)?.join(" ")}\n`;
  expect(parseOldKey(grouped)).toEqual(whole);
  expect(parseOldKey(bare.match(/.{1,4}/g)?.join("\t\n") ?? "")).toEqual(whole);
});

test("one wrong character is a checksum that does not fit, not another person", () => {
  const bare = KEY.slice(OLD_KEY_PREFIX.length);
  for (const at of [7, 20, bare.length - 1]) {
    const other = bare[at] === "2" ? "3" : "2";
    const typo = `${bare.slice(0, at)}${other}${bare.slice(at + 1)}`;
    expect(parseOldKey(typo)).toEqual({ reason: "checksum" });
    expect(parseOldKey(OLD_KEY_PREFIX + typo)).toEqual({ reason: "checksum" });
  }
});

test("nothing typed, and what is no old key: other characters, another length, a V0.3 recovery key, a far too long text", () => {
  expect(parseOldKey("")).toEqual({ reason: "empty" });
  expect(parseOldKey(" \n\t ")).toEqual({ reason: "empty" });
  for (const text of [
    OLD_KEY_PREFIX,
    "hello world",
    "p256:zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169",
    // 0, O, I and l are not base58 characters.
    `${KEY.slice(0, -1)}0`,
    KEY.slice(0, -3),
    `${KEY}22`,
    "2".repeat(129),
    "did:zu:n6rrcqlj6ehzh24virng764t",
  ]) {
    expect(parseOldKey(text), text).toEqual({ reason: "not-old-key" });
  }
});

test("person-os's backup code is the same seed; one wrong character in it is a checksum too", () => {
  const code = personOsOf(SEED);
  expect(code).toMatch(/^PC[1-9A-HJ-NP-Za-km-z]{50}$/);
  const whole = { old: { id: ID, privateKey: { type: "seed", seed: SEED } } };
  expect(parseOldKey(code)).toEqual(whole);
  // The recovery page put V0.2's prefix before whatever was pasted: with it in front the code is read all the same.
  expect(parseOldKey(OLD_KEY_PREFIX + code)).toEqual(whole);
  expect(parseOldKey(`${code.slice(0, 26)} ${code.slice(26)}`)).toEqual(whole);
  const typo = `${code.slice(0, 20)}${code[20] === "2" ? "3" : "2"}${code.slice(21)}`;
  expect(parseOldKey(typo)).toEqual({ reason: "checksum" });
});

test("the recovery key of someone who never changed their key gives what their keyring of version 1 gives, and the same did:zu", async () => {
  const seed = randomSecretKey();
  const id = identityOf(`did:key:${secretKeySigner(seed).pub}`);
  // V0.2's keyring of version 1 keeps the key whose seed is the recovery secret.
  const keyring: OldIdentity = { id, privateKey: { type: "seed", seed } };
  const parsed = parseOldKey(keyStringOf(seed));
  if (!("old" in parsed)) throw new Error(parsed.reason);
  expect(parsed.old).toEqual(keyring);
  // The statement is signed by the key the identity began with, and the did:zu signs with K1 derived from it, either way.
  const [a, b] = [await keysOf(keyring), await keysOf(parsed.old)];
  expect(b.statement.pub).toBe(a.statement.pub);
  expect(b.zuSeed).toEqual(a.zuSeed);
  expect(await zuPubOf(parsed.old)).toBe(await zuPubOf(keyring));
  expect(await zuPubOf(parsed.old)).not.toBe(secretKeySigner(seed).pub);
  // A device with the keyring upgraded first: its link names a DID with that key, and the recovery key takes the same one.
  const first = await continueAs(keyring);
  const header = {
    $type: "record",
    v: 1,
    by: first.did,
    to: "did:zu:city",
    type: FROM_TYPE,
    key: id,
    at: 5,
    prev: [],
    body: null,
    pub: await zuPubOf(keyring),
  } as unknown as Header;
  const known: HeldRecord[] = [{ cid: Cid.of(DRISL, utf8("link")), header, body: undefined }];
  const again = await continueAs(parsed.old, known);
  expect(again.did).toBe(first.did);
  expect(again.secret).toEqual(first.secret);
  expect(again.genesis).toBeUndefined();
  expect(again.rotation).toBeUndefined();
});
