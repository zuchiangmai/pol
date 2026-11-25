// Where an app's own os.go(path) leads (LayoutService addressOf), on a device whose roster does not have that app:
// not on it yet, or not read yet as the page opens. An app that comes with pol keeps its address, so it opens on
// demand in place (leadOf) instead of falling to the workshop, whose list would then send the person back there once
// the roster arrived (zuchiangmai.com 2026-11-25: 添加应用 jumped to 健康).

import { expect, test } from "vitest";
import { LayoutService } from "../src/index.ts";

/** The layout with no installed app and no V0.2 page for `path`, and the shell's own pages `names`. */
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
