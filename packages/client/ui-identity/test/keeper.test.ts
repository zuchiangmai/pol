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

test("while work waits for the host and the storage is not kept, the browser is asked again, once, and the page told", async () => {
  const asked: string[] = [];
  let grant = false;
  const keeper = storageKeeper({
    persisted: async () => false,
    persist: async () => {
      asked.push("persist");
      return grant;
    },
  });
  const unsent = { persisted: false, unsentRecords: 2, unsentFiles: 0, atRisk: true };
  expect(await keeper.unsent({ ...unsent, unsentRecords: 0, atRisk: false })).toBe("fine");
  expect(await keeper.unsent(unsent)).toBe("at-risk");
  expect(await keeper.unsent(unsent)).toBe("at-risk");
  expect(asked).toEqual(["persist"]);
  grant = true;
  expect(await keeper.unsent({ ...unsent, persisted: true })).toBe("kept");
  expect(await storageKeeper(null).unsent(unsent)).toBe("at-risk");
});
