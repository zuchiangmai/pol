import { expect, test } from "vitest";
import { moduleFiles } from "../release-assets.ts";

test("static release dependencies reject missing transitive CSS and terminate on cycles", () => {
  const graph = new Map([
    ["view.js", ["controls.js"]],
    ["controls.js", ["view.js", "tag.css"]],
  ]);
  expect(() => moduleFiles(graph, "demos", "view.js")).toThrow(/demos.*tag.css/);
  graph.set("tag.css", ["icon.svg"]);
  expect(() => moduleFiles(graph, "demos", "view.js")).toThrow(/demos.*icon.svg/);
  graph.set("icon.svg", []);
  expect(moduleFiles(graph, "demos", "view.js")).toEqual(["/view.js", "/controls.js", "/icon.svg", "/tag.css"]);
});
