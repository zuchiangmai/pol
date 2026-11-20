// check:ui (check-ui.ts) on a made-up repository: an interface plugin that
// breaks the standard fails it; listed, it passes; an entry that breaks
// nothing any more fails, and so does one main's list does not have.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { check, type Exempt } from "./check-ui.ts";

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function repo(files: Record<string, string>, exempt: Exempt[]): string {
  root = mkdtempSync(join(tmpdir(), "check-ui-"));
  for (const [path, text] of Object.entries({ ...files, "scripts/check-ui-exempt.json": JSON.stringify(exempt) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const PAGE = "market/board/src/client/page.tsx";
const CLEAN = `export function Page({ useBoard }) { return <p>{useBoard((b) => b.text)}</p>; }`;
const QUERY = `export function Page() { return <p>{document.querySelector(".x")?.textContent}</p>; }`;
const SUBSCRIBES = `export function Page({ source }) { useEffect(() => source.subscribe(() => {}), [source]); return null; }`;
const FETCHES = `export function Page() { useEffect(() => { fetch("/x"); }, []); return null; }`;

test("an interface plugin that keeps the standard passes", () => {
  expect(check(repo({ [PAGE]: CLEAN, "market/board/src/index.ts": "export const name = 'board';" }, []), [])).toEqual([]);
});

test("a component that queries the page, subscribes itself, or fetches fails, naming the file, the rule and the item", () => {
  expect(check(repo({ [PAGE]: QUERY }, []), [])).toEqual([
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx: dom-query \(standard 6\)/),
  ]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: SUBSCRIBES }, []), [])[0]).toMatch(/self-subscribe \(standard 7\)/);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: FETCHES }, []), [])[0]).toMatch(/browser-in-component \(standard 6\)/);
});

test("an object layer that imports React, a .js file in an interface, and dsh outside @pol/ui fail", () => {
  const found = check(
    repo(
      {
        "market/board/src/index.ts": `import { useState } from "react";`,
        "market/board/src/client/old.js": "export const x = 1;",
        "packages/x/src/a.ts": `import { createSlotRenderer } from "@deepseek-ai/dsh-client-ui-renderer";`,
      },
      [],
    ),
    [],
  );
  expect(found.map((p) => p.split(" ")[1])).toEqual(expect.arrayContaining(["react-in-object", "js-in-client", "dsh-import"]));
});

test("what is listed passes; an entry that breaks nothing any more, or one main's list does not have, fails", () => {
  const listed: Exempt = { file: PAGE, rule: "dom-query", why: "not rewritten yet" };
  expect(check(repo({ [PAGE]: QUERY }, [listed]), [listed])).toEqual([]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: CLEAN }, [listed]), [listed])).toEqual([expect.stringContaining("breaks it no more")]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: QUERY }, [listed]), [])).toEqual([expect.stringContaining("the list only shrinks")]);
  rmSync(root, { recursive: true, force: true });
  // A folder's entry covers what is in it.
  const folder: Exempt = { file: "market/board/src/client/", rule: "dom-query", why: "not rewritten yet" };
  expect(check(repo({ [PAGE]: QUERY }, [folder]), [folder])).toEqual([]);
});
