// The browser is asked to keep this origin's storage once an identity is here (keeper.ts).

import { expect, test } from "vitest";
import { storageKeeper } from "../src/keeper.ts";

test("the browser is asked once to keep the storage, when an identity is first here", async () => {
  const asked: string[] = [];
  const keeper = storageKeeper({
    persisted: async () => {
      asked.push("persisted");
      return false;
    },
    persist: async () => {
      asked.push("persist");
      return true;
    },
  });
  keeper.held(false);
  expect(keeper.asked()).toBe(false);
  keeper.held(true);
  keeper.held(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(asked).toEqual(["persisted", "persist"]);
  expect(keeper.asked()).toBe(true);
  // A browser with no such question asks nothing.
  expect(storageKeeper(null).asked()).toBe(true);
});
