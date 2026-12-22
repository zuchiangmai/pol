import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { stepOf } from "../src/link.ts";
import { actionErrorOf } from "../src/outcome.ts";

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
  "needs_approval",
  "outcome_unknown",
] as const;

const CODES: ReadonlySet<unknown> = new Set([
  "invalid",
  "forbidden",
  "not_found",
  "conflict",
  "offline",
  "unavailable",
  "external_failed",
  "outcome_unknown",
  "needs_approval",
]);

const KNOWN: ReadonlySet<string> = new Set(WORDS);

const STEPS: ReadonlySet<unknown> = new Set(["wait", "again", "you", "no", "bug"]);

const INHERITED = Object.getOwnPropertyNames(Object.prototype);

const REFUSED = "The city doesn’t accept this entry.";

const inheritedArb = fc.constantFrom(...INHERITED);
const anyWordArb = fc.oneof(fc.stringMatching(/^[a-z_]{1,12}$/), fc.string({ minLength: 1, maxLength: 12 }));
const wordArb = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom<string>(...WORDS) },
  { weight: 1, arbitrary: anyWordArb },
  { weight: 1, arbitrary: inheritedArb },
);
const unknownArb = fc.oneof(inheritedArb, anyWordArb).filter((word) => !KNOWN.has(word));
const serviceArb = fc.option(fc.stringMatching(/^[a-z]{1,8}$/), { nil: undefined });
const nextStepArb = fc.option(fc.stringMatching(/^[a-z ]{1,16}$/), { nil: undefined });

const thrown = (word: string, service: string | undefined, nextStep: string | undefined): Error =>
  Object.assign(new Error("raw host text"), { word }, service === undefined ? {} : { service }, nextStep === undefined ? {} : { nextStep });

describe("the action error made from a host's word", () => {
  test("every word, an inherited object member name included, gives a known code and a sentence that survive being sent as JSON", () => {
    fc.assert(
      fc.property(wordArb, serviceArb, nextStepArb, (word, service, nextStep) => {
        const error = actionErrorOf(thrown(word, service, nextStep));
        expect(CODES.has(error.code)).toBe(true);
        expect(typeof error.messageKey).toBe("string");
        expect(typeof error.retryable).toBe("boolean");
        expect(JSON.parse(JSON.stringify(error))).toEqual(error);
      }),
      { numRuns: 200 },
    );
  });

  test("a word the software does not know is read as a refusal, whether or not an object inherits a member of that name", () => {
    fc.assert(
      fc.property(unknownArb, serviceArb, nextStepArb, (word, service, nextStep) => {
        expect(actionErrorOf(thrown(word, service, nextStep))).toEqual({
          code: "forbidden",
          retryable: false,
          messageKey: REFUSED,
          ...(nextStep === undefined ? {} : { nextStep }),
        });
      }),
      { numRuns: 200 },
    );
  });

  test("every inherited object member name is read as a refusal", () => {
    for (const word of INHERITED) {
      expect(actionErrorOf({ word })).toEqual({ code: "forbidden", retryable: false, messageKey: REFUSED });
    }
  });

  test("what happens next after any word is one of the five steps, and after a word the software does not know it is no", () => {
    fc.assert(
      fc.property(wordArb, (word) => {
        expect(STEPS.has(stepOf(word))).toBe(true);
      }),
      { numRuns: 200 },
    );
    fc.assert(
      fc.property(unknownArb, (word) => {
        expect(stepOf(word)).toBe("no");
      }),
      { numRuns: 200 },
    );
  });
});
