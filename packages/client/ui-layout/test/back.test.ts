import fc from "fast-check";
import { expect, test } from "vitest";
import { arriving, back, backTitle, cameFrom, isChildOrSamePath, leaving, stepUp } from "../src/back.ts";

test("the bar's back button goes back to where the page was opened from, else to the desktop", () => {
  const went: string[] = [];
  const go = (path: string): void => void went.push(`go:${path}`);
  const history = (state: unknown) => ({ state, back: () => void went.push("back") });

  back(go, history(arriving("/app/abc")));
  expect(went).toEqual(["back"]);
  expect(backTitle(arriving("/app/abc"))).toBe("返回");
  back(go, history(null));
  expect(went).toEqual(["back", "go:/"]);
  expect(backTitle(null)).toBe("返回桌面");

  expect(leaving(arriving("/push"), 240)).toEqual({ from: "/push", y: 240 });
  expect(leaving(null, 0)).toEqual({ y: 0 });
  expect(cameFrom({ from: "https://elsewhere.example/" })).toBeUndefined();
});

test("stepUp pops browser history from non-descendant shell callers and replaces to fallback on cold links or child-pushed loops", () => {
  const seg = fc.stringMatching(/^[a-z0-9-]{1,8}$/);
  const pathArb = fc.array(seg, { minLength: 1, maxLength: 4 }).map((parts) => `/${parts.join("/")}`);

  fc.assert(
    fc.property(pathArb, pathArb, seg, (here, parent, childSeg) => {
      const actions: string[] = [];
      const mockHistory = (state: unknown) => ({ state, back: () => void actions.push("back") });
      const replaceTo = (target: string): void => void actions.push(`replace:${target}`);

      actions.length = 0;
      stepUp(here, parent, replaceTo, mockHistory(null));
      expect(actions).toEqual([`replace:${parent}`]);

      const child = `${here}/${childSeg}?tab=1#top`;
      expect(isChildOrSamePath(child, here)).toBe(true);
      expect(isChildOrSamePath(`${here}/`, here)).toBe(true);
      actions.length = 0;
      stepUp(here, parent, replaceTo, mockHistory(arriving(child)));
      expect(actions).toEqual([`replace:${parent}`]);

      if (!isChildOrSamePath(parent, here)) {
        actions.length = 0;
        stepUp(here, parent, replaceTo, mockHistory(arriving(parent)));
        expect(actions).toEqual(["back"]);
      }
    }),
  );
});
