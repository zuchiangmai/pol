import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { INTERNAL_ROUTE_MAX, type InternalRoute, isSafeInternalRoute, readSafeFrom, withFrom } from "../src/routes.ts";

const HIDDEN = ["​", "‍", "‎", "‏", "‪", "‮", "⁦", "⁩", "؜", "﻿"] as const;

const wordArb = fc.stringMatching(/^[a-z0-9_~-]{1,8}$/);

const dotArb = fc.constantFrom(".", "..", "%2e", "%2E%2e", ".%2E", "%2e.");

const hiddenArb = fc
  .tuple(wordArb, fc.constantFrom(...HIDDEN), fc.boolean(), wordArb)
  .map(([head, char, encoded, tail]) => `${head}${encoded ? encodeURIComponent(char) : char}${tail}`);

interface Piece {
  readonly text: string;
  readonly plain: boolean;
}

const pieceArb: fc.Arbitrary<Piece> = fc.oneof(
  { weight: 6, arbitrary: wordArb.map((text) => ({ text, plain: true })) },
  { weight: 1, arbitrary: dotArb.map((text) => ({ text, plain: false })) },
  { weight: 1, arbitrary: hiddenArb.map((text) => ({ text, plain: false })) },
  { weight: 1, arbitrary: fc.constant({ text: "", plain: false }) },
);

const tailArb = fc.constantFrom("", "?tab=all", "?q=a%20b&page=2", "#top", "?tab=all#top");

const longRouteArb = (max: number): fc.Arbitrary<InternalRoute> =>
  fc
    .tuple(
      fc.constantFrom("events", "archive", "live", "a"),
      fc.oneof(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 1, max }), fc.integer({ min: max - 80, max })),
    )
    .map(([head, length]) => `/${head}/${"a".repeat(length)}` as InternalRoute);

describe("safe internal return routes hold over generated addresses", () => {
  test("a route is safe exactly when every path segment is a plain word: no dot segment, no empty segment and no zero-width or bidi character, written or percent-encoded (fix 2a056697d)", () => {
    fc.assert(
      fc.property(fc.array(pieceArb, { minLength: 1, maxLength: 6 }), tailArb, (pieces, tail) => {
        const route = `/${pieces.map((piece) => piece.text).join("/")}${tail}`;
        const everyPlain = pieces.every((piece, i) => piece.plain || (piece.text === "" && i === pieces.length - 1));
        expect(isSafeInternalRoute(route)).toBe(everyPlain);
      }),
      { numRuns: 200 },
    );
  });

  test("withFrom on a safe target always gives a safe address within the route limit that keeps the target's path, and its return point reads back whole or not at all (fix aad62f842)", () => {
    fc.assert(
      fc.property(
        longRouteArb(1000),
        fc.constantFrom("", "?tab=all", "?from=%2Fold", "?tab=all&from=%2Fold"),
        fc.constantFrom("", "#top"),
        longRouteArb(INTERNAL_ROUTE_MAX - 10),
        (path, query, hash, from) => {
          const target = `${path}${query}${hash}` as InternalRoute;
          const out = withFrom(target, from);
          expect(isSafeInternalRoute(out)).toBe(true);
          expect(out.length).toBeLessThanOrEqual(INTERNAL_ROUTE_MAX);
          expect(out.startsWith(path)).toBe(true);
          const queryAt = out.indexOf("?");
          const search = queryAt < 0 ? "" : out.slice(queryAt).split("#")[0];
          expect([from, "/none"]).toContain(readSafeFrom(search ?? "", "/none"));
        },
      ),
      { numRuns: 200 },
    );
  });
});
