import { expect, test } from "vitest";
import { arriving, back, backTitle, cameFrom, leaving } from "../src/back.ts";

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
