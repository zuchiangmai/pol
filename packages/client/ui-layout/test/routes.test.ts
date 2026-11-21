// The page's addresses are paths: which page a path is, which links the shell
// keeps to itself, and what an old #/ address becomes.

import { expect, test } from "vitest";
import { documentTitle, keepsInShell, legacyPath, pageFor, scrollOf } from "../src/routes.ts";

const here = new URL("https://polis.exe.xyz/push");
const plain = { button: 0, modified: false, target: "", download: false };
const at = (path: string): URL => new URL(path, here);

test("an old #/ address is the same page at its path", () => {
  expect(legacyPath("#/push")).toBe("/push");
  expect(legacyPath("#/workshop/app/abc")).toBe("/workshop/app/abc");
  expect(legacyPath("#/")).toBe("/");
  expect(legacyPath("")).toBeUndefined();
  expect(legacyPath("#section")).toBeUndefined();
});

test("a path is drawn by its exact page, else by the longest prefix, else by the desktop", () => {
  const exact = { "/": "home", "/push": "push", "/workshop": "workshop" };
  const prefixed = [
    ["/workshop/", "workshop"],
    ["/app/", "app"],
    ["/@", "person"],
  ] as const;
  const page = (path: string): string => pageFor(path, exact, prefixed, "home");
  expect(page("/")).toBe("home");
  expect(page("/push")).toBe("push");
  expect(page("/push/")).toBe("push");
  expect(page("/workshop/app/abc")).toBe("workshop");
  expect(page("/app/abc/notes/1")).toBe("app");
  expect(page("/@alice/hello")).toBe("person");
  expect(page("/nowhere")).toBe("home");
  // Inherited names are not routes.
  expect(page("/constructor")).toBe("home");
  // The longest prefix answers, wherever it is in the list.
  const nested = [
    ["/settings/", "settings"],
    ["/settings/log/", "log"],
  ] as const;
  expect(pageFor("/settings/log/abc", {}, nested, "home")).toBe("log");
  expect(pageFor("/settings/log/abc", {}, [...nested].reverse(), "home")).toBe("log");
  expect(pageFor("/settings/lang", {}, nested, "home")).toBe("settings");
});

test("a plain click on a link to a page of this origin stays in the shell", () => {
  expect(keepsInShell(at("/workshop/app/abc"), here, plain)).toBe(true);
  expect(keepsInShell(at("/@alice"), here, plain)).toBe(true);
  expect(keepsInShell(at("/?x=1"), here, plain)).toBe(true);
});

test("the host's and the directory's paths, other origins, new windows and modified clicks go to the browser", () => {
  expect(keepsInShell(at("/.well-known/zu-svc"), here, plain)).toBe(false);
  expect(keepsInShell(at("/directory/did:zu:x"), here, plain)).toBe(false);
  expect(keepsInShell(new URL("https://example.com/push"), here, plain)).toBe(false);
  expect(keepsInShell(at("/push"), here, { ...plain, target: "_blank" })).toBe(false);
  expect(keepsInShell(at("/push"), here, { ...plain, target: "_self" })).toBe(true);
  expect(keepsInShell(at("/push"), here, { ...plain, modified: true })).toBe(false);
  expect(keepsInShell(at("/push"), here, { ...plain, button: 1 })).toBe(false);
  expect(keepsInShell(at("/push"), here, { ...plain, download: true })).toBe(false);
});

test("the tab says the page and the city; the desktop, the city alone", () => {
  expect(documentTitle("出品", "zutest")).toBe("出品 · zutest");
  expect(documentTitle(undefined, "zutest")).toBe("zutest");
  expect(documentTitle("", "zutest")).toBe("zutest");
  expect(documentTitle("zutest", "zutest")).toBe("zutest");
});

test("going back returns to where the page was scrolled; anything else starts at the top", () => {
  expect(scrollOf({ y: 640 })).toBe(640);
  expect(scrollOf(null)).toBe(0);
  expect(scrollOf({ y: -5 })).toBe(0);
  expect(scrollOf({ y: "640" })).toBe(0);
  expect(scrollOf({ y: Number.NaN })).toBe(0);
});
