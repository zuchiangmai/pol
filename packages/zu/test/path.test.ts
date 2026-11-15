import { describe, expect, test } from "vitest";
import { formatZuUri, isAcceptedDid, isDid, isHandle, isKey, isType, parseZuUri, randomKey } from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("path.json");

describe("zu:// URIs", () => {
  for (const c of v.uri.valid) {
    test(`valid: ${c.uri}`, () => {
      const { uri, ...parts } = c;
      expect(parseZuUri(uri)).toEqual(parts);
      expect(formatZuUri(parts)).toBe(uri);
    });
  }
  for (const c of v.uri.invalid) {
    test(`invalid: ${c.uri} (${c.why})`, () => {
      expect(() => parseZuUri(c.uri)).toThrow();
    });
  }
});

describe("keys, types, DIDs, handles", () => {
  test.each(v.key.valid as string[])("key valid: %s", (k) => expect(isKey(k)).toBe(true));
  test.each(v.key.invalid as string[])("key invalid: %s", (k) => expect(isKey(k)).toBe(false));
  test.each(v.type.valid as string[])("type valid: %s", (t) => expect(isType(t)).toBe(true));
  test.each(v.type.invalid as string[])("type invalid: %s", (t) => expect(isType(t)).toBe(false));
  test.each(v.did.accepted as string[])("DID accepted: %s", (d) => {
    expect(isDid(d)).toBe(true);
    expect(isAcceptedDid(d)).toBe(true);
  });
  test.each(v.did.syntax_only as string[])("DID syntax only: %s", (d) => {
    expect(isDid(d)).toBe(true);
    expect(isAcceptedDid(d)).toBe(false);
  });
  test.each(v.did.invalid as string[])("DID invalid: %s", (d) => expect(isDid(d)).toBe(false));
  test.each(v.did.not_accepted_by_zu_rules as string[])("DID not accepted: %s", (d) => expect(isAcceptedDid(d)).toBe(false));
  test.each(v.handle.valid as string[])("handle valid: %s", (h) => expect(isHandle(h)).toBe(true));
  test.each(v.handle.invalid as string[])("handle invalid: %s", (h) => expect(isHandle(h)).toBe(false));
});

test("did:web:localhost only in development", () => {
  expect(isAcceptedDid("did:web:localhost%3A8080")).toBe(false);
  expect(isAcceptedDid("did:web:localhost%3A8080", { dev: true })).toBe(true);
});

test("random keys are 16 characters of a-z and 2-7, and valid keys", () => {
  for (let i = 0; i < 50; i++) {
    const k = randomKey();
    expect(k).toMatch(/^[a-z2-7]{16}$/);
    expect(isKey(k)).toBe(true);
  }
});
