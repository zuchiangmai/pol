import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { envOf, isFramed } from "../src/client/env.ts";

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const AND = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const arbUa = fc
  .tuple(
    fc.constantFrom(IOS, AND, MAC),
    fc.constantFrom(
      "",
      " MicroMessenger/8.0.49",
      " wxwork/4.1.22",
      " [FBAN/FBIOS;FBAV/465.0]",
      " Instagram 330.0",
      " Line/14.5.0",
      " DingTalk/7.5.0",
    ),
    fc.string({ maxLength: 12 }),
  )
  .map(([base, app, tail]) => `${base}${app}${tail}`);
const arbSearch = fc.constantFrom("", "?via=escape", "?via=other", "?x=1&via=escape", "?v=3");

describe("the environment the health page opens in, over generated browsers", () => {
  it("gates a page embedded in a frame whatever the browser, the home-screen mode or the escape link (fix a36e00a9d)", () => {
    fc.assert(
      fc.property(arbUa, fc.boolean(), arbSearch, (ua, standalone, search) => {
        expect(envOf(ua, { standalone, search, framed: true })).toEqual({ kind: "framed" });
        expect(envOf(ua, { standalone, search, framed: false })).toEqual(envOf(ua, { standalone, search }));
        expect(envOf(ua, { standalone, search }).kind).not.toBe("framed");
      }),
      { numRuns: 200 },
    );
  });

  it("takes a window as framed exactly when its top is another window or can't be read (fix a36e00a9d)", () => {
    fc.assert(
      fc.property(fc.constantFrom("same", "other", "blocked"), fc.anything(), (top, thrown) => {
        const self = {};
        const win = {
          self,
          get top(): unknown {
            if (top === "blocked") throw thrown;
            return top === "same" ? self : {};
          },
        };
        expect(isFramed(win)).toBe(top !== "same");
      }),
      { numRuns: 100 },
    );
    expect(isFramed(undefined)).toBe(false);
  });
});
