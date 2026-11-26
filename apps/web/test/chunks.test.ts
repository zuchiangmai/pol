// The page's build, as its chunks import one another. On 2026-11-27 the build of 060bb7fc never started: the
// entry src/main.ts had been put in a shared chunk (boot-ui), it waits at its top level on boot(), and 41 of the
// chunks that boot() imports imported that chunk back, so each waited on the other and the loading page stayed up
// with no error. The real vite.config.ts builds the page here, and its chunks are read as the browser would load them.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { build, parseSync, type Rolldown } from "vite";
import { afterAll, beforeAll, expect, test } from "vitest";

const WEB = join(import.meta.dirname, "..");
const out = mkdtempSync(join(tmpdir(), "pol-web-chunks-"));
let chunks: Rolldown.OutputChunk[] = [];

beforeAll(async () => {
  const mode = process.env.NODE_ENV;
  // As `vite build` runs it: vitest sets NODE_ENV to "test", which would build the page as in development.
  process.env.NODE_ENV = "production";
  try {
    await build({
      configFile: join(WEB, "vite.config.ts"),
      logLevel: "silent",
      build: { outDir: out, emptyOutDir: true },
      plugins: [
        {
          name: "test-chunks",
          writeBundle(_options, bundle) {
            chunks = Object.values(bundle).filter((file): file is Rolldown.OutputChunk => file.type === "chunk");
          },
        },
      ],
    });
  } finally {
    process.env.NODE_ENV = mode;
  }
}, 180_000);

afterAll(() => rmSync(out, { recursive: true, force: true }));

/** Whether the code waits at its top level: an await, or a for await, outside any function. */
function awaitsAtTop(fileName: string, code: string): boolean {
  const scopes = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression", "ClassBody"]);
  const visit = (node: unknown): boolean => {
    if (Array.isArray(node)) return node.some(visit);
    if (node === null || typeof node !== "object") return false;
    const type = "type" in node ? node.type : undefined;
    if (typeof type === "string" && scopes.has(type)) return false;
    if (type === "AwaitExpression" || (type === "ForOfStatement" && "await" in node && node.await === true)) return true;
    return Object.values(node).some(visit);
  };
  return visit(parseSync(fileName, code).program.body);
}

/** The chunks a chunk imports statically, directly or through other chunks: what must run before it does. */
function before(fileName: string): Set<string> {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const seen = new Set<string>();
  const next = [fileName];
  for (let name = next.pop(); name !== undefined; name = next.pop()) {
    for (const imported of byName.get(name)?.imports ?? []) {
      if (!seen.has(imported)) {
        seen.add(imported);
        next.push(imported);
      }
    }
  }
  return seen;
}

test("a chunk that waits at its top level is imported by no chunk but the page's entry", () => {
  const waiting = chunks.filter((chunk) => awaitsAtTop(chunk.fileName, chunk.code)).map((chunk) => chunk.fileName);
  // src/main.ts, at least, waits on the city and on boot().
  const main = chunks.find((chunk) => chunk.moduleIds.some((id) => id.endsWith("/apps/web/src/main.ts")));
  expect(waiting).toContain(main?.fileName);
  const importsBack = chunks
    .filter((chunk) => !chunk.isEntry)
    .flatMap((chunk) => {
      const run = before(chunk.fileName);
      return waiting.filter((name) => run.has(name)).map((name) => `${chunk.fileName} -> ${name}`);
    });
  expect(importsBack).toEqual([]);
  expect(main?.isEntry).toBe(true);
});

test("every file the page loads at its start is kept when the service worker is installed", () => {
  // What sw.js leaves out of its install: the files kept once asked for, and the route chunks kept once the page is idle.
  const sw = readFileSync(join(WEB, "public/sw.js"), "utf8");
  const self = { addEventListener: () => undefined, location: { origin: "https://polis.exe.xyz" } };
  const { ON_DEMAND, DEFERRED_ROUTE } = runInNewContext(`${sw}\n;({ ON_DEMAND, DEFERRED_ROUTE })`, { self, URL }) as {
    ON_DEMAND: RegExp;
    DEFERRED_ROUTE: RegExp;
  };
  const page = readFileSync(join(out, "index.html"), "utf8");
  const named = [...page.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((match) => match[1] ?? "");
  // The files index.html names, and every chunk those import statically.
  const start = new Set([...named, ...named.flatMap((path) => [...before(path.slice(1))].map((name) => `/${name}`))]);
  expect(named.length).toBeGreaterThan(0);
  const listed = new Set(JSON.parse(readFileSync(join(out, "precache.json"), "utf8")) as string[]);
  const notKept = [...start].filter((path) => !listed.has(path) || ON_DEMAND.test(path) || DEFERRED_ROUTE.test(path));
  expect(notKept).toEqual([]);
});
