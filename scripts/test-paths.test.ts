import { expect, it } from "vitest";
import { scanPaths } from "./test-paths.ts";

it("finds the paths a script opens, and narrows a variable only when every value is a literal", () => {
  const uses = (code: string): string[] =>
    scanPaths(`const ROOT = join(import.meta.dirname, "..");\n${code}`, "scripts/a.test.ts", { cwd: true }).uses.map(
      (use) => `${use.path}${use.open ? "/*" : ""}`,
    );
  expect(uses('readFileSync(join(ROOT, "deploy/a.conf"));')).toEqual(["deploy/a.conf"]);
  expect(uses("readFileSync(`${ROOT}/deploy/a.conf`);")).toEqual(["deploy/a.conf"]);
  expect(uses("check(ROOT);")).toEqual([""]);
  expect(uses("readFileSync(join(ROOT, file));")).toEqual(["/*"]);
  expect(uses('for (const file of ["a.md", "b.md"]) read(join(ROOT, file));')).toEqual(["a.md", "b.md"]);
  expect(uses('const FILES = ["a.md", "b.md"] as const;\nFILES.map((file) => read(join(ROOT, file)));')).toEqual(["a.md", "b.md"]);
  expect(uses('test.each(["a.md"])("%s", (file) => { read(join(ROOT, file)); });')).toEqual(["a.md"]);
  expect(uses('const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");\nread("a.md");')).toEqual(["a.md"]);
  expect(uses('const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");\nread("a.md");\nread(other);')).toEqual([
    "/*",
  ]);
  expect(uses('const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");\nread("a.md");\nlist.map(read);')).toEqual([
    "/*",
  ]);
  expect(uses("let FILES = ['a.md'];\nfor (const file of FILES) read(join(ROOT, file));")).toEqual(["/*"]);
});
