// The key a person seals their own records with (self-key.ts, zumind 0163):
// every device that holds the same signing key derives the same one, nobody
// else opens what it sealed, and what is sealed says little from outside.

import { fromHex, isKey, utf8 } from "@pol/zu";
import { expect, test } from "vitest";
import { selfKey } from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const ALICE = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");
const BOB = fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb");
const HERE = utf8("did:zu:alice\nid/sealed\nslot");

test("another device with the same signing key opens what this one sealed, and names the slot the same", async () => {
  const phone = selfKey(ALICE);
  const laptop = selfKey(ALICE);
  const sealed = await phone.seal(utf8("three apps"), HERE);
  expect(await laptop.open(sealed, HERE)).toEqual(utf8("three apps"));
  expect(await laptop.slot("apps")).toBe(await phone.slot("apps"));
});

test("another person's key does not open it, nor does it open at another path, nor after a change", async () => {
  const mine = selfKey(ALICE);
  const sealed = await mine.seal(utf8("three apps"), HERE);
  expect(await selfKey(BOB).open(sealed, HERE)).toBeUndefined();
  expect(await mine.open(sealed, utf8("did:zu:alice\nid/sealed\nother"))).toBeUndefined();
  const changed = sealed.slice();
  changed[changed.length - 1] = (changed[changed.length - 1] ?? 0) ^ 1;
  expect(await mine.open(changed, HERE)).toBeUndefined();
  expect(await mine.open(sealed.slice(0, 20), HERE)).toBeUndefined();
});

test("the same bytes are sealed differently each time, and nothing sealed is shorter than a kibibyte", async () => {
  const mine = selfKey(ALICE);
  const once = await mine.seal(utf8("x"), HERE);
  const again = await mine.seal(utf8("x"), HERE);
  expect(once).not.toEqual(again);
  // nonce, one kibibyte, tag: one app and a dozen apps give the same length
  expect(once.length).toBe(12 + 1024 + 16);
  expect((await mine.seal(new Uint8Array(900), HERE)).length).toBe(once.length);
  expect((await mine.seal(new Uint8Array(1100), HERE)).length).toBe(12 + 2048 + 16);
  expect(await mine.open(await mine.seal(new Uint8Array(0), HERE), HERE)).toEqual(new Uint8Array(0));
});

test("a slot's record key is a key, differs by name and by person, and does not hold the name", async () => {
  const mine = selfKey(ALICE);
  const apps = await mine.slot("apps");
  expect(isKey(apps)).toBe(true);
  expect(apps).toHaveLength(26);
  expect(apps).not.toContain("apps");
  expect(await mine.slot("names")).not.toBe(apps);
  expect(await selfKey(BOB).slot("apps")).not.toBe(apps);
});
