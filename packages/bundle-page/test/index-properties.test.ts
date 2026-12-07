import fc from "fast-check";
import { expect, test } from "vitest";
import { isPolisOrigin } from "../src/index.ts";

const DEVPLC = "https://devplc.zuzalu.ink";
const labelArb = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,8}[a-z0-9])?$/);
const subdomainArb = fc.array(labelArb, { maxLength: 3 }).map((labels) => labels.map((label) => `${label}.`).join(""));
const casedArb = (host: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: host.length, maxLength: host.length })
    .map((ups) => [...host].map((c, i) => (ups[i] ? c.toUpperCase() : c)).join(""));
const hostUnder = (site: string): fc.Arbitrary<string> => subdomainArb.chain((sub) => casedArb(`${sub}${site}`));
const directoryArb = fc.oneof(
  fc.constantFrom(DEVPLC, `${DEVPLC}/`, `${DEVPLC}//`, "https://plc.directory", "https://plc.zuchiangmai.com", ""),
  fc.webUrl(),
);
const slashesArb = fc.constantFrom("", "/", "///");

test("the preview's own interface is offered only on polis.exe.xyz reading the dev directory, or on a developer's own machine: never on zuchiangmai.com or any other site (fix fa550e9d8)", () => {
  const elsewhereArb = fc.oneof(
    fc.domain(),
    fc.constantFrom("localhost", "127.0.0.1", "polis.exe.xyz.evil.example", "notpolis.exe.xyz", "exe.xyz", "zuchiangmai.com.polis.example"),
  );
  fc.assert(
    fc.property(
      hostUnder("zuchiangmai.com"),
      hostUnder("polis.exe.xyz"),
      elsewhereArb,
      directoryArb,
      slashesArb,
      fc.boolean(),
      (production, preview, elsewhere, directory, slashes, dev) => {
        expect(isPolisOrigin(production, directory, dev)).toBe(false);
        expect(isPolisOrigin(production, `${DEVPLC}${slashes}`, dev)).toBe(false);
        expect(isPolisOrigin(preview, `${DEVPLC}${slashes}`, dev)).toBe(true);
        expect(isPolisOrigin(preview, directory, dev)).toBe(directory.replace(/\/+$/, "") === DEVPLC);
        const lower = elsewhere.toLowerCase();
        const onPreview = lower === "polis.exe.xyz" || lower.endsWith(".polis.exe.xyz");
        const local = lower === "localhost" || lower === "127.0.0.1";
        fc.pre(!onPreview);
        expect(isPolisOrigin(elsewhere, `${DEVPLC}${slashes}`, false)).toBe(false);
        expect(isPolisOrigin(elsewhere, directory, dev)).toBe(dev && local);
      },
    ),
    { numRuns: 200 },
  );
});
