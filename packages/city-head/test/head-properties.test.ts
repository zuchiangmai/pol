import fc from "fast-check";
import { expect, test } from "vitest";
import { allowsFraming } from "../src/head.ts";

const cleanArb = fc.stringMatching(/^[A-Za-z0-9_~-]{1,8}$/);
const trickArb = fc.constantFrom(".", "..", "%2e", "%2E%2e", "a%2fb", "a%2Fb", "%5c", "x%5Cy", ".%2e");
const dottedArb = fc.constantFrom("a.b", "report.pdf", "...", ".well-known", "v1.2", "%20", "%25");
const segmentArb = fc.oneof({ weight: 5, arbitrary: cleanArb }, { weight: 2, arbitrary: dottedArb }, { weight: 2, arbitrary: trickArb });
const headArb = fc.constantFrom("/health", "/healthy", "/Health", "/app", "/@ada", "", "/health-desk", "/x/health");
const tailArb = fc.array(segmentArb, { maxLength: 4 }).map((parts) => parts.map((part) => `/${part}`).join(""));

test("only /health and what is under it may be framed, and never by a path with a dot segment or an encoded dot, slash or backslash (fix 4923c0bfe)", () => {
  fc.assert(
    fc.property(headArb, tailArb, fc.boolean(), (head, tail, slash) => {
      const path = `${head}${tail}${slash ? "/" : ""}`;
      const parts = path.split("/");
      const standalone = parts[0] === "" && parts[1] === "health";
      const tricky = parts.some((part) => part === "." || part === "..") || /%(?:2e|2f|5c)/i.test(path);
      expect(allowsFraming(path)).toBe(standalone && !tricky);
      expect(allowsFraming(undefined)).toBe(false);
    }),
    { numRuns: 200 },
  );
});
