import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { expect, test } from "vitest";
import { readClientFills } from "./build-market.ts";

const FILES = ["index.ts", "more.tsx", "deep/fill.ts"] as const;
const FORMS = ["literal", "template", "bound", "loop", "table"] as const;
const DECOYS = ["line comment", "block comment", "tuple", "string", "own place"] as const;

interface Fill {
  readonly owner: string;
  readonly tail: string;
  readonly form: (typeof FORMS)[number];
  readonly file: (typeof FILES)[number];
}

interface Decoy {
  readonly owner: string;
  readonly tail: string;
  readonly kind: (typeof DECOYS)[number];
  readonly file: (typeof FILES)[number];
}

const tailArb = fc.stringMatching(/^[a-z][a-z0-9-]{0,7}$/);
const fillArb: fc.Arbitrary<Fill> = fc.record({
  owner: fc.stringMatching(/^[a-y][a-z0-9-]{0,7}$/).filter((owner) => owner !== "main" && owner !== "shell"),
  tail: tailArb,
  form: fc.constantFrom(...FORMS),
  file: fc.constantFrom(...FILES),
});
const decoyArb: fc.Arbitrary<Decoy> = fc.record({
  owner: fc.stringMatching(/^zz[a-z0-9]{0,6}$/),
  tail: tailArb,
  kind: fc.constantFrom(...DECOYS),
  file: fc.constantFrom(...FILES),
});

function fillLines(fill: Fill, n: number): readonly string[] {
  const place = `${fill.owner}.${fill.tail}`;
  if (fill.form === "literal") return [`  ctx.slots.register({ name: "${place}", id: "demo" }, Part);`];
  if (fill.form === "template") return [`  ctx.slots.register({ name: \`${place}\`, id: "demo" }, Part);`];
  if (fill.form === "bound")
    return [`  { const name = "${place}"; ctx.slots.inject(name, () => ctx.slots.register({ name, id: "demo" }, Part)); }`];
  if (fill.form === "loop") return [`  for (const name of ["${place}"]) ctx.slots.register({ name, id: "demo" }, Part);`];
  return [
    `  const rows${n} = [["${place}", Part]] as const;`,
    `  for (const [name, part] of rows${n}) ctx.slots.inject(name, () => ctx.slots.register({ name, id: "demo" }, part));`,
  ];
}

function decoyLines(decoy: Decoy, n: number): readonly string[] {
  const place = `${decoy.owner}.${decoy.tail}`;
  if (decoy.kind === "line comment")
    return [`  // ctx.slots.inject("${place}", () => ctx.slots.register({ name: "${place}", id: "demo" }, Part));`];
  if (decoy.kind === "block comment")
    return [`  /* ctx.slots.inject("${place}", () => ctx.slots.register({ name: "${place}" }, Part)); */`];
  if (decoy.kind === "tuple") return [`  const routes${n} = [["${place}", Part]] as const;`, `  void routes${n};`];
  if (decoy.kind === "string") return [`  const label${n} = 'ctx.slots.inject("${place}", Part)';`, `  void label${n};`];
  return [`  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "${decoy.owner}" }, Part));`];
}

function sourceOf(file: string, fills: readonly Fill[], decoys: readonly Decoy[]): string {
  const lines = [
    ...fills.flatMap((fill, n) => (fill.file === file ? fillLines(fill, n) : [])),
    ...decoys.flatMap((decoy, n) => (decoy.file === file ? decoyLines(decoy, n) : [])),
  ];
  return ['import type { Context } from "cordis";', "export function apply(ctx: Context): void {", ...lines, "}", ""].join("\n");
}

test("an app's fills are exactly the owners of the places its client registers into, in any client file and however the place is written, and nothing a comment, a string or another table names (fixes 87bcf73aa, a3244ffce)", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(fillArb, { maxLength: 6 }), fc.array(decoyArb, { maxLength: 4 }), async (fills, decoys) => {
      const app = await mkdtemp(join(tmpdir(), "pol-fills-prop-"));
      try {
        for (const file of FILES) {
          const path = join(app, "src", "client", file);
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, sourceOf(file, fills, decoys));
        }
        expect(await readClientFills(app)).toEqual([...new Set(fills.map((fill) => fill.owner))].sort());
      } finally {
        await rm(app, { recursive: true, force: true });
      }
    }),
    { numRuns: 60 },
  );
});
