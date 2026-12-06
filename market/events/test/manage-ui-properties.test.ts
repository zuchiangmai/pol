import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { errorText, type Kit } from "../src/client/kit.ts";
import { undone } from "../src/client/manage/ui.tsx";
import type { ActionError, BatchGuestsOutcome, BatchPersonResult } from "../src/model.ts";

const CODES = ["invalid", "forbidden", "not_found", "conflict", "offline", "unavailable"] as const;

const errorArb: fc.Arbitrary<ActionError> = fc.record({
  code: fc.constantFrom(...CODES),
  retryable: fc.boolean(),
  messageKey: fc.stringMatching(/^Reason [a-z]{4,10}\.$/),
});

const outcomeArb: fc.Arbitrary<BatchGuestsOutcome> = fc
  .uniqueArray(fc.stringMatching(/^did:zu:[a-z]{6}$/), { maxLength: 8 })
  .chain((whos) =>
    fc.tuple(
      ...whos.map((who) =>
        fc
          .option(errorArb, { nil: undefined })
          .map((error): BatchPersonResult => (error === undefined ? { who, status: "ok" } : { who, status: "failed", error })),
      ),
    ),
  )
  .map((items) => ({ items }));

function told(out: BatchGuestsOutcome): { readonly left: ReturnType<typeof undone>; readonly toasts: [string, boolean | undefined][] } {
  const toasts: [string, boolean | undefined][] = [];
  const held: Pick<Kit, "toast"> = { toast: (text, bad) => void toasts.push([text, bad]) };
  const k = held as Kit;
  return { left: undone(k, out), toasts };
}

const failures = (out: BatchGuestsOutcome): { readonly who: string; readonly error: ActionError }[] =>
  out.items.flatMap((x) => (x.status === "failed" ? [{ who: x.who, error: x.error }] : []));

describe("who a batch left undone", () => {
  test("each failed guest is named once, in order, with their own reason, and only a batch about one person is told at once (fix df4e73327)", () => {
    fc.assert(
      fc.property(outcomeArb, (out) => {
        const { left, toasts } = told(out);
        const failed = failures(out);
        expect(left.map((x) => [x.who, x.why])).toEqual(failed.map((x) => [x.who, errorText(x.error)]));
        const [only] = failed;
        expect(toasts).toEqual(only && out.items.length === 1 ? [[errorText(only.error), true]] : []);
      }),
      { numRuns: 200 },
    );
  });

  test("a guest is marked worth trying again exactly when their own failure may go through later (fix 58841b9cd)", () => {
    fc.assert(
      fc.property(outcomeArb, (out) => {
        expect(told(out).left.map((x) => [x.who, x.retryable])).toEqual(failures(out).map((x) => [x.who, x.error.retryable]));
      }),
      { numRuns: 200 },
    );
  });
});
