import { expect, it } from "vitest";
import { dropOldModels } from "../src/client/deps.ts";

it("deletes the cache of the on-device reading models earlier versions kept", async () => {
  const gone: string[] = [];
  expect(
    await dropOldModels({
      delete: async (name) => {
        gone.push(name);
        return true;
      },
    }),
  ).toBe(true);
  expect(gone).toEqual(["health-models-v1"]);
  expect(await dropOldModels({ delete: async () => Promise.reject(new Error("blocked")) })).toBe(false);
});
