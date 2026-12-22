import { actionErrorOf } from "@pol/contract/outcome";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { LinkError, SERVICE_FULL, ServiceError, sentenceOf, serviceSentenceOf } from "../src/link-error.ts";

const WORDS = [
  "offline",
  "timeout",
  "busy",
  "stale",
  "conflict",
  "full",
  "big",
  "auth",
  "unregistered",
  "registering",
  "bad",
  "deny",
  "closed",
  "none",
  "broken",
] as const;

const KNOWN: ReadonlySet<string> = new Set(WORDS);

const INHERITED = Object.getOwnPropertyNames(Object.prototype);

const knownArb = fc.constantFrom<string>(...WORDS);
const inheritedArb = fc.constantFrom(...INHERITED);
const lowercaseArb = fc.stringMatching(/^[a-z]{1,12}$/);

const wordArb = fc.oneof(
  { weight: 3, arbitrary: knownArb },
  { weight: 1, arbitrary: lowercaseArb },
  { weight: 1, arbitrary: inheritedArb },
);
const unknownArb = fc.oneof(inheritedArb, lowercaseArb, fc.string({ maxLength: 12 })).filter((word) => !KNOWN.has(word));
const outcomeWordArb = fc.oneof(
  { weight: 3, arbitrary: knownArb },
  { weight: 1, arbitrary: lowercaseArb.filter((word) => !(word in Object.prototype)) },
);
const nameArb = fc.stringMatching(/^[a-z]{1,8}$/);
const statusArb = fc.constantFrom(0, 400, 403, 413, 429, 500, 507);

describe("what a person reads when a city service fails", () => {
  test("a service's failure says one sentence for every word, an inherited object member name included, and only a service that is full says its allowance is used up where the city says the person's storage is (fix cb1ecc3fc, fix 56b20b4d7)", () => {
    fc.assert(
      fc.property(nameArb, nameArb, wordArb, statusArb, fc.string({ maxLength: 20 }), (service, call, word, status, detail) => {
        const failure = new ServiceError(service, call, word, status, detail);
        expect(typeof failure.message).toBe("string");
        expect(failure.message).toBe(serviceSentenceOf(word));
        expect(failure.message === sentenceOf("full")).toBe(false);
        expect(failure.message === SERVICE_FULL).toBe(word === "full");
        const plain = new LinkError(word, status, detail);
        expect(typeof plain.message).toBe("string");
        expect(plain.message).toBe(sentenceOf(word));
      }),
      { numRuns: 200 },
    );
  });

  test("a word that is not one of the city's words is said as a refusal, whether or not an object inherits a member of that name", () => {
    fc.assert(
      fc.property(nameArb, nameArb, unknownArb, statusArb, fc.string({ maxLength: 20 }), (service, call, word, status, detail) => {
        const refused = sentenceOf("deny");
        expect(sentenceOf(word)).toBe(refused);
        expect(serviceSentenceOf(word)).toBe(refused);
        expect(new LinkError(word, status, detail).message).toBe(refused);
        expect(new ServiceError(service, call, word, status, detail).message).toBe(refused);
      }),
      { numRuns: 200 },
    );
  });

  test("every inherited object member name is said as a refusal", () => {
    for (const word of INHERITED) {
      expect(sentenceOf(word)).toBe(sentenceOf("deny"));
      expect(serviceSentenceOf(word)).toBe(sentenceOf("deny"));
    }
  });

  test("the action outcome made from a failure says the failure's sentence (fix cb1ecc3fc, fix 56b20b4d7)", () => {
    fc.assert(
      fc.property(nameArb, nameArb, outcomeWordArb, statusArb, fc.string({ maxLength: 20 }), (service, call, word, status, detail) => {
        const failure = new ServiceError(service, call, word, status, detail);
        expect(actionErrorOf(failure).messageKey).toBe(failure.message);
        const plain = new LinkError(word, status, detail);
        expect(actionErrorOf(plain).messageKey).toBe(sentenceOf(word));
      }),
      { numRuns: 200 },
    );
  });
});
