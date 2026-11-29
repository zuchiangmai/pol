import { expect, test } from "vitest";
import { LayoutService } from "../src/index.ts";

const addressOf = (path: string, names: readonly string[] = ["workshop", "settings"]): string => {
  const layout: LayoutService = Object.create(LayoutService.prototype);
  return Object.assign(layout, { oldPath: () => undefined, names: () => new Set(names) }).addressOf(path);
};

test("an app that comes with pol keeps its own address while it is not in the roster", () => {
  expect(addressOf("health/more")).toBe("/health/more");
  expect(addressOf("/health")).toBe("/health");
  expect(addressOf("events/abc?x=1")).toBe("/events/abc?x=1");
});

test("the shell's pages and a person's site keep theirs; an unknown app still leads to the workshop", () => {
  expect(addressOf("settings/apps")).toBe("/settings/apps");
  expect(addressOf("@kant")).toBe("/@kant");
  expect(addressOf("nobody-knows")).toBe("/workshop");
});
