import { expect, test } from "vitest";
import { needs } from "../src/ui.ts";

test("the notice for a missing service is said in English, the words the shell translates", () => {
  expect(needs("Files")).toMatchObject({ children: ["Requires the “Files” service from this city."] });
});
