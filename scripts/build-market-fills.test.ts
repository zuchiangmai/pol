import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { readClientFills } from "./build-market.ts";

const MARKET = join(import.meta.dirname, "..", "market");

async function appsWithClient(): Promise<{ readonly app: string; readonly src: string }[]> {
  const dirs = (await readdir(MARKET, { withFileTypes: true })).filter(
    (e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules",
  );
  const out: { app: string; src: string }[] = [];
  for (const dir of dirs) {
    const src = await readFile(join(MARKET, dir.name, "src", "client", "index.ts"), "utf8").catch(() => "");
    if (src) out.push({ app: dir.name, src });
  }
  return out;
}

test("an app's fills name every other app whose places its client fills, written one by one or from a table", async () => {
  const all = await appsWithClient();
  const names = new Set(all.map((a) => a.app));
  const missing: string[] = [];
  for (const { app, src } of all) {
    const fills = new Set(await readClientFills(join(MARKET, app)));
    for (const match of src.matchAll(/["']([a-z0-9-]+)\.[a-z0-9-]+["']/g)) {
      const owner = match[1] ?? "";
      if (owner !== app && names.has(owner) && !fills.has(owner)) missing.push(`${app} -> ${owner}`);
    }
  }
  expect([...new Set(missing)]).toEqual([]);
});

test("the apps that fill the events pages from a table of places are woken with events", async () => {
  expect(await readClientFills(join(MARKET, "archive"))).toContain("events");
  expect(await readClientFills(join(MARKET, "live"))).toEqual(["curate", "events"]);
});

const EXPECTED: Readonly<Record<string, readonly string[]>> = {
  archive: ["demos", "desk", "events", "plaza"],
  bulletin: ["desk"],
  card: ["app-hall", "events", "garden"],
  curate: ["desk", "embassy", "events"],
  demos: ["desk"],
  echo: ["events"],
  events: ["card", "curate", "desk", "garden"],
  garden: ["demos", "desk", "garden", "passport", "who"],
  live: ["curate", "events"],
  plaza: ["desk", "events"],
  poap: ["events"],
  podcast: ["events"],
  "podcast-r2": ["podcast"],
  post: ["events"],
  role: ["embassy"],
  sola: ["curate", "desk", "embassy", "events"],
  spaces: ["desk", "events"],
  zutalk: ["events"],
};

test("every market app's fills are exactly the apps whose places its client registers into, and no others", async () => {
  const dirs = (await readdir(MARKET, { withFileTypes: true })).filter(
    (e) => e.isDirectory() && e.name !== "dist" && e.name !== "node_modules",
  );
  const got: Record<string, readonly string[]> = {};
  for (const dir of dirs) {
    const fills = await readClientFills(join(MARKET, dir.name));
    if (fills.length > 0) got[dir.name] = fills;
  }
  expect(got).toEqual(EXPECTED);
});

async function withClient(
  src: string | undefined,
  run: (app: string) => Promise<void>,
  extra: Readonly<Record<string, string>> = {},
): Promise<void> {
  const app = await mkdtemp(join(tmpdir(), "pol-fills-"));
  try {
    if (src !== undefined) {
      await mkdir(join(app, "src", "client"), { recursive: true });
      await writeFile(join(app, "src", "client", "index.ts"), src);
    }
    for (const [name, text] of Object.entries(extra)) {
      await mkdir(dirname(join(app, "src", "client", name)), { recursive: true });
      await writeFile(join(app, "src", "client", name), text);
    }
    await run(app);
  } finally {
    await rm(app, { recursive: true, force: true });
  }
}

const FIXTURE = [
  'import type { Context } from "cordis";',
  'import { A, B, Docs, Fill, Page } from "./parts.tsx";',
  '// ctx.slots.register({ name: "events.strip", id: "demo" }, Fill);',
  '/* ctx.slots.inject("spaces.banner", () => ctx.slots.register({ name: "spaces.banner", id: "demo" }, Fill)); */',
  'export const routes = [["curate.banner", Docs]] as const;',
  "export function apply(ctx: Context): void {",
  '  const label = ["plaza.note", "unrelated"];',
  '  ctx.slots.inject(`archive.materials`, () => ctx.slots.register({ name: `archive.materials`, id: "demo" }, Fill));',
  '  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "demo" }, Page));',
  "  const places = [",
  '    ["live.strip", A],',
  '    ["poap.guest", B],',
  "  ] as const;",
  '  for (const [name, part] of places) ctx.slots.inject(name, () => ctx.slots.register({ name, id: "demo" }, part));',
  "  void label;",
  "}",
].join("\n");

test("fills come from registration calls only: comments and unrelated tuples add none, a static template literal counts", async () => {
  await withClient(FIXTURE, async (app) => {
    const fills = await readClientFills(app);
    expect(fills).toEqual(["archive", "live", "poap"]);
    for (const spurious of ["events", "spaces", "curate", "plaza", "main"]) expect(fills).not.toContain(spurious);
  });
});

test("an app with no client fills nothing", async () => {
  await withClient(undefined, async (app) => {
    expect(await readClientFills(app)).toEqual([]);
  });
});

test("a client that cannot be read for any reason but its absence stops the build", async () => {
  const app = await mkdtemp(join(tmpdir(), "pol-fills-"));
  try {
    await mkdir(join(app, "src", "client", "index.ts"), { recursive: true });
    await expect(readClientFills(app)).rejects.toThrow(/EISDIR/);
  } finally {
    await rm(app, { recursive: true, force: true });
  }
});

test("a registration whose place cannot be read from the source stops the build instead of being left out", async () => {
  const dynamic = [
    "export function apply(ctx: Context, owner: string): void {",
    `  ctx.slots.register({ name: \`\${owner}.strip\`, id: "demo" }, Fill);`,
    "}",
  ].join("\n");
  await withClient(dynamic, async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/index\.ts:2/);
  });
  const unnamed = ["export function apply(ctx: Context, row: object): void {", "  ctx.slots.register(row, Fill);", "}"].join("\n");
  await withClient(unnamed, async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/index\.ts:2/);
  });
  const badOwner = 'export function apply(ctx: Context): void {\n  ctx.slots.register({ name: "Events.strip", id: "demo" }, Fill);\n}';
  await withClient(badOwner, async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/Events/);
  });
});

const applying = (...lines: string[]): string => ["export function apply(ctx: Context): void {", ...lines, "}"].join("\n");

test("a registration in any client file is read, not only in index.ts", async () => {
  const entry = 'import { more } from "./more.tsx";\nexport function apply(ctx: Context): void {\n  more(ctx);\n}';
  await withClient(
    entry,
    async (app) => {
      expect(await readClientFills(app)).toEqual(["events", "live"]);
    },
    {
      "more.tsx": 'export function more(ctx: Context): void {\n  ctx.slots.register({ name: "events.strip", id: "a" }, () => <b />);\n}',
      "deep/fill.ts": 'export function fill(ctx: Context): void {\n  ctx.slots.register({ name: "live.strip", id: "a" }, X);\n}',
    },
  );
  await withClient(
    entry,
    async (app) => {
      await expect(readClientFills(app)).rejects.toThrow(/more\.ts:2/);
    },
    { "more.ts": 'export function more(ctx: Context, owner: string): void {\n  ctx.slots.register({ name: owner + ".strip" }, X);\n}' },
  );
});

test.each([
  ["an alias of register", ["  const reg = ctx.slots.register;", '  reg({ name: "events.strip" }, X);']],
  ["register bound to its registry", ['  ctx.slots.register.bind(ctx.slots)({ name: "events.strip" }, X);']],
  ["register taken out of the registry", ["  const { register } = ctx.slots;", '  register({ name: "events.strip" }, X);']],
  ["register taken out of the context", ["  const { slots: { register } } = ctx;", '  register({ name: "events.strip" }, X);']],
  ["register handed to another function", ['  each(["events.strip"], ctx.slots.register);']],
])("%s stops the build", async (_name, lines) => {
  await withClient(applying(...lines), async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/index\.ts:\d+: slots\.register/);
  });
});

test("a table of places that is changed or handed on after it is written stops the build", async () => {
  for (const use of ['  rows.push(["live.strip", Y]);', "  grow(rows);", '  rows[0] = ["live.strip", Y];']) {
    const src = applying(
      '  const rows = [["events.strip", X]];',
      use,
      "  for (const [name, part] of rows) ctx.slots.register({ name }, part);",
    );
    await withClient(src, async (app) => {
      await expect(readClientFills(app), use).rejects.toThrow(/rows/);
    });
  }
});

test("a name is read from the binding in scope where it is used", async () => {
  const param = [
    'const name = "events.strip";',
    "export function put(ctx: Context, name: string): void {",
    "  ctx.slots.register({ name }, X);",
    "}",
  ];
  await withClient(param.join("\n"), async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/index\.ts:3/);
  });
  const block = applying(
    '  const name = "events.strip";',
    '  { const name = "live.strip"; ctx.slots.register({ name }, X); }',
    "  void name;",
  );
  await withClient(block, async (app) => {
    expect(await readClientFills(app)).toEqual(["live"]);
  });
  const other = [
    'export function a(): void { const name = "events.strip"; void name; }',
    "export function b(ctx: Context): void { ctx.slots.register({ name }, X); }",
  ];
  await withClient(other.join("\n"), async (app) => {
    await expect(readClientFills(app)).rejects.toThrow(/index\.ts:2/);
  });
  const loops = applying(
    '  for (const name of ["events.strip"]) ctx.slots.register({ name }, X);',
    '  for (const name of ["live.strip"]) ctx.slots.register({ name }, X);',
  );
  await withClient(loops, async (app) => {
    expect(await readClientFills(app)).toEqual(["events", "live"]);
  });
});
