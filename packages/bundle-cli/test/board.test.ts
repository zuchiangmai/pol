import { expect, test } from "vitest";
import { APP_CATALOG, findAppMeta, loadAppSchema } from "../src/catalog.ts";

test("the city board requires the current coordinator role even with a warm schema cache", async () => {
  expect(APP_CATALOG.some((item) => item.app === "board")).toBe(false);
  expect(findAppMeta("board")).toBeUndefined();
  expect(await loadAppSchema("board")).toBeUndefined();
  expect(await loadAppSchema("board", true)).toMatchObject({
    app: "board",
    commands: { snapshot: { effect: "read" }, enable: { effect: "write", confirm: true } },
  });
  expect(await loadAppSchema("board")).toBeUndefined();
});
