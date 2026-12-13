import { expect, test } from "vitest";
import { addFiles, verdict } from "../src/client/lib/intake.ts";

test.each(["talk.PPT", "talk.key", "talk.gslides"])("Archive accepts presentation %s on the event intake path", (name) => {
  const [item] = addFiles([], [new File(["test"], name)], () => "source");
  if (!item) throw new Error("No uploaded file");
  expect(verdict(item, true)).toBe("");
  expect(verdict(item, false)).toBe("dest");
});
