import { authorize, bodyCid, multikeyToDidKey, NonceStore, randomSecretKey, secretKeySigner } from "@pol/zu";
import { describe, expect, it } from "vitest";
import { memberOf } from "../src/member-request.ts";

const URL_ = "https://city.example/pol-demos/threads/list";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bwvi7nxzyoun6zhxrhs64oiz";
const alice = secretKeySigner(randomSecretKey());
const bob = secretKeySigner(randomSecretKey());

function setup() {
  const keys = { isCurrentKey: (by: string, pub: string) => (by === ALICE && pub === alice.pub) || (by === BOB && pub === bob.pub) };
  const statements = { keys, nonces: new NonceStore(), dev: false };
  return (authorization?: string) =>
    memberOf(
      new Request(URL_, authorization ? { headers: { authorization } } : {}),
      statements,
      ["https://alias.example"],
      (did) => did === ALICE,
    );
}

describe("who a request to the Bots comes from", () => {
  it("is the member who signed it, for this host and once", async () => {
    const asks = setup();
    const signed = await authorize(ALICE, URL_, alice);
    expect(await asks(signed)).toBe(ALICE);
    expect(await asks(signed)).toBeUndefined();
    expect(await asks(await authorize(ALICE, "https://alias.example/x", alice))).toBe(ALICE);
  });

  it("is nobody without a statement, with another's key, for another host, too old, for a pass, or from outside", async () => {
    const asks = setup();
    expect(await asks()).toBeUndefined();
    expect(await asks(`Bearer ${ALICE}`)).toBeUndefined();
    expect(await asks(await authorize(ALICE, URL_, bob))).toBeUndefined();
    expect(await asks(await authorize(ALICE, "https://other.example/x", alice))).toBeUndefined();
    expect(await asks(await authorize(ALICE, URL_, alice, { now: Date.now() - 3_600_000 }))).toBeUndefined();
    const cap = bodyCid({ pass: 1 });
    expect(await asks(await authorize(ALICE, URL_, alice, { cap }))).toBeUndefined();
    expect(await asks(await authorize(multikeyToDidKey(alice.pub), URL_, alice, { cap }))).toBeUndefined();
    expect(await asks(await authorize(BOB, URL_, bob))).toBeUndefined();
  });
});
