import { actionErrorOf } from "@pol/contract/outcome";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { LinkError, SERVICE_FULL, ServiceError, sentenceOf, serviceSentenceOf } from "../src/link-error.ts";

const WORDS = [
  "offline",
  "timeout",
  "busy",
  "stale",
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

const wordArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<string>(...WORDS) },
  { weight: 1, arbitrary: fc.stringMatching(/^[a-z]{1,12}$/).filter((word) => !(word in Object.prototype)) },
);
const nameArb = fc.stringMatching(/^[a-z]{1,8}$/);
const statusArb = fc.constantFrom(0, 400, 403, 413, 429, 500, 507);

describe("what a person reads when a city service fails", () => {
  test("a service's failure and the action outcome made from it say the same sentence for every word, and only a service that is full says its allowance is used up where the city says the person's storage is (fix cb1ecc3fc, fix 56b20b4d7)", () => {
    fc.assert(
      fc.property(nameArb, nameArb, wordArb, statusArb, fc.string({ maxLength: 20 }), (service, call, word, status, detail) => {
        const failure = new ServiceError(service, call, word, status, detail);
        expect(failure.message).toBe(serviceSentenceOf(word));
        expect(actionErrorOf(failure).messageKey).toBe(failure.message);
        expect(failure.message === sentenceOf("full")).toBe(false);
        expect(failure.message === SERVICE_FULL).toBe(word === "full");
        const plain = new LinkError(word, status, detail);
        expect(plain.message).toBe(sentenceOf(word));
        expect(actionErrorOf(plain).messageKey).toBe(sentenceOf(word));
      }),
      { numRuns: 200 },
    );
  });
});
