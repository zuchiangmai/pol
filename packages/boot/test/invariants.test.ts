import { equalExceptVolatile, evaluate, interpolate, isJsExpr } from "@cordisjs/spec";
import { Context, deepEqual, isVolatile, type Volatile } from "cordis";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConfigIssue, field, fields, liveConfig, readLive } from "../src/config.ts";
import { grantedList, grantOf } from "../src/grant.ts";
import {
  type App,
  boot,
  type Composition,
  ConfigError,
  compose,
  type Layer,
  type ModuleTable,
  type Patch,
  PolLoader,
  parseLayer,
  REQUIRED,
  type Row,
  validateRow,
} from "../src/index.ts";
import { appSurface, facade, SandboxError } from "../src/sandbox/index.ts";

const ODD_NAMES = ["__proto__", "constructor", "toString", "then", "valueOf", "hasOwnProperty"] as const;

const arbKey = fc.oneof(fc.constantFrom("a", "b", "list", ...ODD_NAMES), fc.string({ maxLength: 4 }));

const arbJson: fc.Arbitrary<unknown> = fc.letrec<{ v: unknown }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: -5, max: 5 }),
    fc.double(),
    fc.string({ maxLength: 6 }),
    fc.constantFrom(...ODD_NAMES),
    fc.array(tie("v"), { maxLength: 3 }),
    fc.array(fc.tuple(arbKey, tie("v")), { maxLength: 3 }).map((entries) => Object.fromEntries(entries)),
  ),
})).v;

type RowJson = Exclude<Row["config"], undefined>;

const PLAIN_IDS = ["a", "b", "c", "d", "e", "f"] as const;
const GROUP_IDS = ["g", "h"] as const;
const arbId = fc.constantFrom(...PLAIN_IDS, ...GROUP_IDS);
const arbPlainId = fc.constantFrom(...PLAIN_IDS);

const arbPlainRow: fc.Arbitrary<Row> = fc
  .record({ id: arbPlainId, name: fc.constantFrom("mod-a", "mod-b"), config: fc.option(arbJson, { nil: undefined }) })
  .map(({ id, name, config }): Row => (config === undefined ? { id, name } : { id, name, config: config as RowJson }));

const arbGroupRow = (children: fc.Arbitrary<Row[]>): fc.Arbitrary<Row> =>
  fc
    .record({ id: fc.constantFrom(...GROUP_IDS), rows: children })
    .map(({ id, rows }): Row => ({ id, name: "group", group: true, config: rows as unknown as RowJson }));

const arbIntercept = fc
  .array(fc.tuple(fc.constantFrom("svc", "slots", ...ODD_NAMES), arbJson), { maxLength: 2 })
  .map((entries) => Object.fromEntries(entries) as Record<string, never>);

function arbPatch(row: fc.Arbitrary<Row>): fc.Arbitrary<Patch> {
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc
        .record({
          op: fc.constant("insert" as const),
          row,
          parent: fc.oneof({ weight: 3, arbitrary: fc.constant(undefined) }, { weight: 1, arbitrary: fc.constantFrom(...GROUP_IDS) }),
        })
        .map((patch) => (patch.parent === undefined || patch.row.group ? { op: patch.op, row: patch.row } : patch)),
    },
    {
      weight: 1,
      arbitrary: fc.record({
        op: fc.constant("config" as const),
        id: arbPlainId,
        config: arbJson.map((value) => value as RowJson),
      }),
    },
    { weight: 1, arbitrary: fc.record({ op: fc.constant("disabled" as const), id: arbId, disabled: fc.boolean() }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant("intercept" as const), id: arbId, intercept: arbIntercept }) },
  ) as fc.Arbitrary<Patch>;
}

const arbAnyRow = fc.oneof(
  { weight: 3, arbitrary: arbPlainRow },
  { weight: 1, arbitrary: arbGroupRow(fc.uniqueArray(arbPlainRow, { maxLength: 2, selector: (row) => row.id })) },
);
const arbPatches = fc.array(arbPatch(arbAnyRow), { maxLength: 8 });
const arbFlatPatches = fc.array(arbPatch(fc.oneof(arbPlainRow, arbGroupRow(fc.constant([])))), { maxLength: 8 });

function chunked<T>(items: readonly T[], cuts: readonly number[]): T[][] {
  const points = [...new Set(cuts.map((cut) => cut % (items.length + 1)))].sort((a, b) => a - b);
  const out: T[][] = [];
  let from = 0;
  for (const point of [...points, items.length]) {
    out.push(items.slice(from, point));
    from = point;
  }
  return out;
}

type Outcome = { ok: true; composition: Composition } | { ok: false; error: unknown };

function tryCompose(layers: readonly Layer[]): Outcome {
  try {
    return { ok: true, composition: compose(layers) };
  } catch (error) {
    return { ok: false, error };
  }
}

function plainOf(composition: Composition): unknown {
  return { rows: composition.rows, sources: [...composition.sources], warnings: composition.warnings };
}

function walkRows(rows: readonly Row[], visit: (row: Row) => void): void {
  for (const row of rows) {
    visit(row);
    if (row.group && Array.isArray(row.config)) walkRows(row.config as Row[], visit);
  }
}

function hasNullGroupChild(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(hasNullGroupChild);
  const record = value as Record<string, unknown>;
  if (record.group === true && Array.isArray(record.config) && record.config.some((child) => child === null || child === undefined)) {
    return true;
  }
  return Object.values(record).some(hasNullGroupChild);
}

function withExpression(value: unknown, path: readonly number[]): unknown {
  const expression = { __jsExpr: "globalThis.pwned = true" };
  if (path.length === 0 || value === null || typeof value !== "object") return { held: value, expression };
  const [step = 0, ...rest] = path;
  if (Array.isArray(value)) {
    const copy = [...value];
    copy.splice(step % (copy.length + 1), 0, withExpression(copy[step % (copy.length + 1)], rest));
    return copy;
  }
  const entries = Object.entries(value);
  const slot = step % (entries.length + 1);
  const key = entries[slot]?.[0] ?? "deeper";
  return Object.fromEntries([...entries.filter(([name]) => name !== key), [key, withExpression(entries[slot]?.[1], rest)]]);
}

describe("composing layers of rows is a pure, total function of the patches", () => {
  it("the rows, sources and warnings do not depend on how one source's patches are split into layers", () => {
    fc.assert(
      fc.property(arbPatches, fc.array(fc.nat(), { maxLength: 4 }), (patches, cuts) => {
        const whole = tryCompose([{ source: "s", patches }]);
        const split = tryCompose(chunked(patches, cuts).map((part) => ({ source: "s", patches: part })));
        expect(split.ok).toBe(whole.ok);
        if (whole.ok && split.ok) {
          expect(plainOf(split.composition)).toEqual(plainOf(whole.composition));
        } else if (!whole.ok && !split.ok) {
          expect(whole.error).toBeInstanceOf(ConfigError);
          expect(split.error).toBeInstanceOf(ConfigError);
          expect((split.error as Error).message).toBe((whole.error as Error).message);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("the composed rows share nothing with the patches: changing either afterwards leaves the other as it was", () => {
    fc.assert(
      fc.property(arbPatches, (patches) => {
        const layers = [{ source: "s", patches: structuredClone(patches) }];
        const first = tryCompose(layers);
        if (!first.ok) return;
        const before = structuredClone(plainOf(first.composition));
        walkRows(first.composition.rows, (row) => {
          (row as { config?: unknown }).config = "changed";
          (row as { intercept?: unknown }).intercept = { changed: true };
        });
        const again = tryCompose(layers);
        expect(again.ok && plainOf(again.composition)).toEqual(before);
        for (const patch of layers[0]?.patches ?? []) {
          if (patch.op === "insert") (patch.row as { config?: unknown }).config = "mutated";
          if (patch.op === "config") (patch as { config: unknown }).config = "mutated";
          if (patch.op === "intercept") (patch as { intercept: unknown }).intercept = { mutated: true };
        }
        expect(again.ok && plainOf(again.composition)).toEqual(before);
      }),
      { numRuns: 200 },
    );
  });

  it("an expression anywhere in an inserted row, a config or an intercept is refused with ConfigError", () => {
    fc.assert(
      fc.property(fc.constantFrom("row", "config", "intercept"), arbJson, fc.array(fc.nat(), { maxLength: 4 }), (where, base, path) => {
        const held = withExpression(base, path);
        const patches: Patch[] =
          where === "row"
            ? [{ op: "insert", row: { id: "a", name: "mod-a", config: held as RowJson } }]
            : where === "config"
              ? [
                  { op: "insert", row: { id: "a", name: "mod-a" } },
                  { op: "config", id: "a", config: held as RowJson },
                ]
              : [
                  { op: "insert", row: { id: "a", name: "mod-a" } },
                  { op: "intercept", id: "a", intercept: { svc: held as never } },
                ];
        expect(() => compose([{ source: "s", patches }])).toThrow(ConfigError);
        expect(() => compose([{ source: "s", patches }])).toThrow(/__jsExpr/);
      }),
      { numRuns: 200 },
    );
  });

  it("each patch naming a row no layer inserted is one warning naming its layer and the id, and never stops the composition", () => {
    const arbStray = fc.array(
      fc.oneof(
        fc.record({ op: fc.constant("config" as const), id: arbKey, config: arbJson.map((value) => value as RowJson) }),
        fc.record({ op: fc.constant("disabled" as const), id: arbKey, disabled: fc.boolean() }),
        fc.record({ op: fc.constant("intercept" as const), id: arbKey, intercept: arbIntercept }),
      ),
      { maxLength: 6 },
    );
    fc.assert(
      fc.property(fc.array(fc.tuple(fc.string({ maxLength: 4 }), arbStray), { maxLength: 3 }), (layers) => {
        const composition = compose(layers.map(([source, patches]) => ({ source, patches: patches as Patch[] })));
        const expected = layers.flatMap(([source, patches]) => patches.map((patch) => `${source}: ${patch.op} names no row ${patch.id}`));
        expect(composition.warnings).toEqual(expected);
        expect(composition.rows).toEqual([]);
        expect(composition.sources.size).toBe(0);
      }),
      { numRuns: 200 },
    );
  });

  it("a composition that succeeds holds valid rows with ids unique across the whole tree, and has sources for exactly those ids", () => {
    fc.assert(
      fc.property(arbPatches, (patches) => {
        const outcome = tryCompose([{ source: "s", patches }]);
        if (!outcome.ok) {
          expect(outcome.error).toBeInstanceOf(ConfigError);
          return;
        }
        const ids: string[] = [];
        walkRows(outcome.composition.rows, (row) => ids.push(row.id));
        expect(new Set(ids).size).toBe(ids.length);
        expect([...outcome.composition.sources.keys()].sort()).toEqual([...ids].sort());
        for (const row of outcome.composition.rows) expect(validateRow(row, true)).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  it("the sources of a row are the layer that inserted it, then one entry per later patch that changed it, in order", () => {
    fc.assert(
      fc.property(arbFlatPatches, (patches) => {
        const layers = patches.map((patch, i) => ({ source: `L${i}`, patches: [patch] }));
        const outcome = tryCompose(layers);
        if (!outcome.ok) return;
        const expected = new Map<string, string[]>();
        patches.forEach((patch, i) => {
          if (patch.op === "insert") expected.set(patch.row.id, [`L${i}`]);
          else expected.get(patch.id)?.push(`L${i}`);
        });
        expect(new Map(outcome.composition.sources)).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });

  it("reading a layer from any JSON and composing it either succeeds or throws ConfigError, never another error", () => {
    const arbLooseRow: fc.Arbitrary<unknown> = fc.letrec<{ row: unknown }>((tie) => ({
      row: fc.record(
        {
          id: fc.oneof(arbId, arbJson),
          name: fc.oneof(fc.constantFrom("mod-a", "group"), arbJson),
          group: fc.oneof(fc.constant(true), arbJson),
          config: fc.oneof({ depthSize: "small" }, arbJson, fc.array(tie("row"), { maxLength: 2 })),
          intercept: arbJson,
          inject: arbJson,
          isolate: arbJson,
          disabled: arbJson,
        },
        { requiredKeys: ["id", "name"] },
      ),
    })).row;
    const arbLoosePatch = fc.record(
      {
        op: fc.constantFrom("insert", "config", "disabled", "intercept", "remove", "__proto__"),
        row: fc.oneof(arbLooseRow, arbJson),
        parent: fc.oneof(arbId, arbJson),
        id: fc.oneof(arbId, arbJson),
        config: arbJson,
        disabled: arbJson,
        intercept: fc.oneof(arbIntercept, arbJson),
      },
      { requiredKeys: ["op"] },
    );
    const arbLooseLayer = fc.oneof(
      fc.record({
        source: fc.oneof(fc.string({ maxLength: 3 }), arbJson),
        patches: fc.array(fc.oneof(arbLoosePatch, arbJson), { maxLength: 5 }),
      }),
      arbJson,
    );
    fc.assert(
      fc.property(
        fc.array(arbLooseLayer, { maxLength: 3 }).filter((layers) => !hasNullGroupChild(layers)),
        (values) => {
          try {
            compose(values.map((value, i) => parseLayer(value, `layer ${i}`)));
          } catch (error) {
            expect(error).toBeInstanceOf(ConfigError);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("row validation is total", () => {
  it("validateRow answers every JSON value, shallow or deep, with a list of issues whose paths are keys and indexes", () => {
    fc.assert(
      fc.property(arbJson, fc.boolean(), (value, deep) => {
        const issues = validateRow(value, deep);
        for (const issue of issues) {
          expect(typeof issue.message).toBe("string");
          for (const step of issue.path) expect(["string", "number"]).toContain(typeof step);
        }
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          expect(issues).toEqual([{ message: "entry must be an object", path: [] }]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("an id holding the row separator is always reported at the id, and a plain row with a clean id is valid", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 6 }), fc.string({ maxLength: 6 }), fc.string({ maxLength: 6 }), (before, after, name) => {
        expect(validateRow({ id: `${before}:${after}`, name })).toContainEqual({ message: 'id must not contain ":"', path: ["id"] });
        const clean = `x${before}${after}`.replaceAll(":", "");
        expect(validateRow({ id: clean, name })).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});

describe("config is data: the spec host never evaluates it", () => {
  it("nothing is an expression and evaluate refuses every source text", () => {
    fc.assert(
      fc.property(arbJson, fc.string(), (value, source) => {
        expect(isJsExpr(value)).toBe(false);
        expect(isJsExpr({ __jsExpr: source })).toBe(false);
        expect(() => evaluate({}, source)).toThrow(/does not evaluate expressions/);
      }),
      { numRuns: 200 },
    );
  });

  it("interpolate gives back a copy of any JSON value without raw values, own keys such as __proto__ included", () => {
    fc.assert(
      fc.property(arbJson, (value) => {
        const out: unknown = interpolate({}, value);
        expect(JSON.stringify(out)).toBe(JSON.stringify(value));
        expect(out).toEqual(value);
        if (value !== null && typeof value === "object") expect(out).not.toBe(value);
      }),
      { numRuns: 200 },
    );
  });

  it("a raw value is handed back as is, at whatever depth it sits", () => {
    fc.assert(
      fc.property(arbJson, fc.array(fc.constantFrom("a", "b"), { maxLength: 3 }), (value, path) => {
        const raw = { held: value };
        const wrapped = path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), { __rawValue: raw });
        const out = path.reduce<unknown>((at, key) => (at as Record<string, unknown>)[key], interpolate({}, wrapped));
        expect(out).toBe(raw);
      }),
      { numRuns: 200 },
    );
  });
});

interface Shape {
  name: string;
  size: number;
  on: boolean;
  tags: string[];
  items: { k: string }[];
  opt: number | undefined;
  inner: { deep: string };
}

const SHAPE_KEYS = ["name", "size", "on", "tags", "items", "opt", "inner"] as const;

const Plain = fields<Shape>({
  name: field.string("n"),
  size: field.integer(0, 10, 3),
  on: field.boolean(false),
  tags: field.strings([]),
  items: field.list(fields({ k: field.string() }), []),
  opt: field.optional(field.integer(-5, 5)),
  inner: fields({ deep: field.string("d") }),
});

const arbFieldValue = fc.oneof(
  arbJson,
  fc.constantFrom("s", 0, 3, 10, 11, -1, 2.5, true, ["t"], [{ k: "v" }], [{ k: 1 }], { deep: "x" }, { deep: 1 }, { other: 1 }),
);

const arbConfig = fc.oneof(
  arbJson,
  fc
    .array(fc.tuple(fc.oneof(fc.constantFrom(...SHAPE_KEYS), arbKey), arbFieldValue), { maxLength: 6 })
    .map((entries) => Object.fromEntries(entries)),
);

function validate(input: unknown): { value?: unknown; issues?: readonly { message: string; path?: readonly PropertyKey[] }[] } {
  return Plain["~standard"].validate(input) as { value?: unknown; issues?: readonly { message: string; path?: readonly PropertyKey[] }[] };
}

describe("config schemas give a verdict on every input", () => {
  it("validate never throws: it answers a value or issues, each issue with a message and a path of keys and indexes", () => {
    fc.assert(
      fc.property(arbConfig, (input) => {
        const verdict = validate(input);
        expect("value" in verdict !== "issues" in verdict).toBe(true);
        for (const issue of verdict.issues ?? []) {
          expect(typeof issue.message).toBe("string");
          for (const step of issue.path ?? []) expect(["string", "number"]).toContain(typeof step);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a validated value validates to itself", () => {
    fc.assert(
      fc.property(arbConfig, (input) => {
        const first = validate(input);
        if (!("value" in first)) return;
        expect(validate(first.value)).toEqual({ value: first.value });
      }),
      { numRuns: 200 },
    );
  });

  it("every own key the schema does not name is reported at its path, __proto__ and constructor included", () => {
    fc.assert(
      fc.property(arbConfig, (input) => {
        if (input === null || typeof input !== "object" || Array.isArray(input)) return;
        const unknown = Object.keys(input).filter((key) => !(SHAPE_KEYS as readonly string[]).includes(key));
        const issues = validate(input).issues ?? [];
        for (const key of unknown) expect(issues).toContainEqual({ message: `unknown field ${key}`, path: [key] });
        if (unknown.length > 0) expect("value" in validate(input)).toBe(false);
      }),
      { numRuns: 200 },
    );
  });

  it("field.integer accepts exactly the integers in its range and hands them back unchanged", () => {
    fc.assert(
      fc.property(
        fc
          .tuple(fc.integer({ min: -1000, max: 1000 }), fc.nat({ max: 20 }))
          .chain(([min, span]) =>
            fc.tuple(
              fc.constant(min),
              fc.constant(span),
              fc.oneof(fc.integer({ min: min - 2, max: min + span + 2 }), fc.double({ min: min - 1, max: min + span + 1 }), arbJson),
            ),
          ),
        ([min, span, value]) => {
          const read = field.integer(min, min + span);
          const fits = typeof value === "number" && Number.isInteger(value) && value >= min && value <= min + span;
          if (fits) expect(read(value)).toBe(value);
          else expect(() => read(value)).toThrow(ConfigIssue);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("field.list refuses a list at the index of its first bad item, and keeps every good list in order", () => {
    const read = field.list(field.integer(0, 9));
    fc.assert(
      fc.property(fc.array(fc.oneof(fc.integer({ min: -2, max: 11 }), arbJson), { maxLength: 6 }), (list) => {
        const bad = list.findIndex((item) => !(typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 9));
        if (bad < 0) {
          expect(read(list)).toEqual(list);
          return;
        }
        try {
          read(list);
          expect.unreachable();
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigIssue);
          expect((error as ConfigIssue).issues.map((issue) => issue.path?.[0])).toEqual([bad]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a volatile field holds what the plain field reads, and readLive and liveConfig read through to it", () => {
    const plain = fields<{ list: string[]; mode: string }>({ list: field.strings(["a"]), mode: field.string("m") });
    const boxed = field.volatile(plain);
    fc.assert(
      fc.property(arbConfig, fc.string({ maxLength: 4 }), (input, fixed) => {
        let expected: unknown;
        try {
          expected = plain(input);
        } catch (error) {
          expect(error).toBeInstanceOf(ConfigIssue);
          expect(() => boxed(input)).toThrow(ConfigIssue);
          return;
        }
        const box = boxed(input);
        expect(isVolatile(box)).toBe(true);
        expect(box.get()).toEqual(expected);
        expect(readLive(box)).toEqual(expected);
        expect(readLive(fixed)).toBe(fixed);
        const live = liveConfig<{ box: Volatile<{ list: string[]; mode: string }>; fixed: string }>({ box, fixed });
        expect(live.box).toEqual(expected);
        expect(live.fixed).toBe(fixed);
      }),
      { numRuns: 200 },
    );
  });
});

interface Hot {
  title: Volatile<string>;
  nested: { count: Volatile<number>; mode: string };
  fixed: string;
}

const HotConfig = fields<Hot>({
  title: field.volatile(field.string("hello")),
  nested: fields({ count: field.volatile(field.integer(0, 100, 1)), mode: field.string("fast") }),
  fixed: field.string("stable"),
});

const arbHotRaw = fc.record(
  {
    title: fc.constantFrom("a", "b"),
    nested: fc.record({ count: fc.constantFrom(1, 2), mode: fc.constantFrom("fast", "slow") }, { requiredKeys: [] }),
    fixed: fc.constantFrom("stable", "x"),
  },
  { requiredKeys: [] },
);

function fixedPart(raw: unknown): unknown {
  const parsed = HotConfig(raw);
  return { fixed: parsed.fixed, mode: parsed.nested.mode };
}

function withVolatile(raw: { title?: string; nested?: { count?: number; mode?: string }; fixed?: string }, title: string, count: number) {
  return { ...raw, title, nested: { ...raw.nested, count } };
}

describe("volatile fields change in place exactly when nothing else changed", () => {
  it("two configs that differ only in volatile fields compare equal, so the row is not remounted", () => {
    fc.assert(
      fc.property(
        arbHotRaw,
        fc.constantFrom("a", "b"),
        fc.constantFrom(1, 2),
        fc.constantFrom("a", "b"),
        fc.constantFrom(1, 2),
        (raw, t1, c1, t2, c2) => {
          const before = withVolatile(raw, t1, c1);
          const after = withVolatile(raw, t2, c2);
          expect(equalExceptVolatile(before, after, HotConfig)).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("two configs that compare equal never differ in a field that is not volatile", () => {
    fc.assert(
      fc.property(arbHotRaw, arbHotRaw, (a, b) => {
        const same = equalExceptVolatile(a, b, HotConfig);
        expect(same).toBe(equalExceptVolatile(b, a, HotConfig));
        if (same) expect(deepEqual(fixedPart(a), fixedPart(b), true)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it("on a booted row, apply runs again exactly when a field that is not volatile changed, and the live values track every update", async () => {
    const arbFull = fc.record({
      title: fc.constantFrom("a", "b"),
      nested: fc.record({ count: fc.constantFrom(1, 2), mode: fc.constantFrom("fast", "slow") }),
      fixed: fc.constantFrom("stable", "x"),
    });
    await fc.assert(
      fc.asyncProperty(arbFull, fc.array(arbFull, { minLength: 1, maxLength: 4 }), async (first, updates) => {
        const seen: Hot[] = [];
        const app = await bootDevice(
          {
            "mod-hot": async () => ({
              name: "hot",
              Config: HotConfig,
              apply(_ctx: Context, cfg: Hot) {
                seen.push(cfg);
              },
            }),
          },
          [{ op: "insert", row: { id: "hot", name: "mod-hot", config: first } }],
        );
        try {
          let previous = first;
          let applies = 1;
          for (const next of updates) {
            await app.loader.update("hot", { config: next });
            await app.loader.await();
            if (next.fixed !== previous.fixed || next.nested.mode !== previous.nested.mode) applies += 1;
            expect(seen).toHaveLength(applies);
            const live = seen.at(-1);
            expect(live?.title.get()).toBe(next.title);
            expect(live?.nested.count.get()).toBe(next.nested.count);
            expect(live?.fixed).toBe(next.fixed);
            previous = next;
          }
        } finally {
          await app.dispose();
        }
      }),
      { numRuns: 15 },
    );
  });
});

async function bootDevice(modules: ModuleTable, patches: readonly Patch[]): Promise<App> {
  return await boot(
    {
      name: "invariants",
      kind: "device",
      layers: [
        {
          source: "base",
          patches: [...REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })), ...patches],
        },
      ],
    },
    [],
    { modules: { ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => ({ name: id, apply() {} })])), ...modules } },
  );
}

const MEMBER_NAMES = ["say", "count", "secret", "then", ...ODD_NAMES] as const;

type Member = { kind: "value"; value: unknown } | { kind: "function"; returns: "value" | "context"; value: unknown } | { kind: "context" };

const arbMember: fc.Arbitrary<Member> = fc.oneof(
  { weight: 1, arbitrary: arbJson.map((value) => ({ kind: "value" as const, value })) },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("function" as const),
      returns: fc.constantFrom("value" as const, "context" as const),
      value: arbJson,
    }),
  },
  { weight: 1, arbitrary: fc.constant({ kind: "context" as const }) },
);

const arbService = fc
  .uniqueArray(fc.tuple(fc.constantFrom(...MEMBER_NAMES), arbMember), { maxLength: 5, selector: ([name]) => name })
  .chain((members) =>
    fc.record({
      members: fc.constant(members),
      surface: fc
        .tuple(fc.subarray(members.map(([name]) => name)), fc.subarray([...MEMBER_NAMES, "missing"], { maxLength: 2 }))
        .map(([own, other]) => [...new Set([...own, ...other])]),
    }),
  );

const arbAsked = arbService.chain((shape) =>
  fc.tuple(
    fc.constant(shape),
    fc.oneof(
      fc.constantFrom(...shape.members.map(([name]) => name), ...shape.surface, "missing"),
      fc.constantFrom(...MEMBER_NAMES),
      fc.string({ maxLength: 4 }),
    ),
  ),
);

type Look = "get" | "has" | "set" | "define" | "delete" | "descriptor" | "prototype" | "keys" | "symbol";
const arbLook = fc.oneof(
  { weight: 4, arbitrary: fc.constant<Look>("get") },
  { weight: 5, arbitrary: fc.constantFrom<Look>("has", "set", "define", "delete", "descriptor", "prototype", "keys", "symbol") },
);

function refused(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch (error) {
    expect(error).toBeInstanceOf(SandboxError);
    return true;
  }
}

describe("an app's facades show only what is offered, for any service and under every reflection", () => {
  let root: Context;
  let view: Context;
  const holder: Record<PropertyKey, unknown> = {};

  beforeAll(async () => {
    root = new Context();
    root.provide("holder", holder);
    await root.plugin({
      name: "app",
      inject: { holder: { required: true } },
      apply(ctx: Context) {
        view = facade(ctx, ["maybe"]);
      },
    });
  });

  afterAll(async () => {
    await root.fiber.dispose();
  });

  it("a service shows the members its surface names, as they are on it, and nothing else; a Context never comes through", () => {
    fc.assert(
      fc.property(arbAsked, arbLook, ([shape, name], look) => {
        for (const key of Reflect.ownKeys(holder)) Reflect.deleteProperty(holder, key);
        for (const [key, member] of shape.members) {
          const value =
            member.kind === "value"
              ? member.value
              : member.kind === "context"
                ? root
                : () => (member.returns === "context" ? root : member.value);
          Object.defineProperty(holder, key, { value, enumerable: true, configurable: true, writable: true });
        }
        Object.defineProperty(holder, appSurface, { value: shape.surface, configurable: true });
        const before = Reflect.ownKeys(holder).map((key) => [key, Reflect.getOwnPropertyDescriptor(holder, key)]);
        const held = (view as unknown as { holder: Record<PropertyKey, unknown> }).holder;
        const offered = (shape.surface as readonly string[]).includes(name);
        const real: unknown = Reflect.get(holder, name);
        switch (look) {
          case "get":
            if (!offered) expect(refused(() => held[name])).toBe(true);
            else if (real instanceof Context) expect(refused(() => held[name])).toBe(true);
            else if (typeof real !== "function") expect(held[name]).toBe(real);
            else if (Object.hasOwn(holder, name)) {
              const out: unknown = (real as () => unknown)();
              const call = () => (held[name] as () => unknown)();
              if (out instanceof Context) expect(refused(call)).toBe(true);
              else expect(call()).toBe(out);
            } else expect(typeof held[name]).toBe("function");
            break;
          case "has":
            expect(name in held).toBe(offered);
            break;
          case "set":
            expect(refused(() => Reflect.set(held, name, 1))).toBe(true);
            break;
          case "define":
            expect(refused(() => Reflect.defineProperty(held, name, { value: 1 }))).toBe(true);
            break;
          case "delete":
            expect(refused(() => Reflect.deleteProperty(held, name))).toBe(true);
            break;
          case "descriptor":
            expect(Reflect.getOwnPropertyDescriptor(held, name)).toBeUndefined();
            break;
          case "prototype":
            expect(Reflect.getPrototypeOf(held)).toBeNull();
            break;
          case "keys":
            expect(Reflect.ownKeys(held)).toEqual([]);
            break;
          case "symbol":
            expect(refused(() => held[appSurface])).toBe(true);
            expect(refused(() => held[Symbol.toPrimitive])).toBe(true);
            expect(appSurface in held).toBe(false);
            break;
        }
        expect(Reflect.ownKeys(holder).map((key) => [key, Reflect.getOwnPropertyDescriptor(holder, key)])).toEqual(before);
      }),
      { numRuns: 200 },
    );
  });

  it("the app's ctx has exactly its verbs and the services it declared, refuses every other name, and cannot be changed", () => {
    const declared = new Set(["holder", "maybe"]);
    const verbs = new Set(["effect", "on", "once", "provide"]);
    fc.assert(
      fc.property(
        fc.oneof(
          fc.constantFrom("holder", "maybe", "loader", "fiber", "effect", "on", "plugin", ...ODD_NAMES),
          fc.string({ maxLength: 6 }),
        ),
        (name) => {
          const ctx = view as unknown as Record<string, unknown>;
          const known = verbs.has(name) || declared.has(name);
          expect(name in ctx).toBe(known);
          if (!known) expect(refused(() => ctx[name])).toBe(true);
          if (verbs.has(name)) expect(typeof ctx[name]).toBe("function");
          expect(refused(() => Reflect.set(ctx, name, 1))).toBe(true);
          expect(refused(() => Reflect.deleteProperty(ctx, name))).toBe(true);
          expect(Reflect.getOwnPropertyDescriptor(ctx, name)).toBeUndefined();
          expect(Reflect.ownKeys(ctx)).toEqual([]);
          expect(Reflect.getPrototypeOf(ctx)).toBeNull();
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("grants are read from the nearest row that sets them, and only from own settings", () => {
  it("grantOf answers the value of the nearest intercept that names the service, and nothing for a name no row set", () => {
    const root = new Context();
    const arbName = fc.constantFrom("svc", "slots", "keys", ...ODD_NAMES);
    fc.assert(
      fc.property(fc.array(fc.tuple(arbName, arbJson), { maxLength: 5 }), arbName, (layers, asked) => {
        const ctx = layers.reduce<Context>((at, [name, value]) => at.intercept(name, value), root);
        const nearest = layers.findLast(([name]) => name === asked);
        expect(grantOf(ctx, asked)).toBe(nearest?.[1]);
      }),
      { numRuns: 200 },
    );
  });

  it("grantedList answers a list of strings only when the grant holds one under the key, for any grant and key", () => {
    fc.assert(
      fc.property(arbJson, fc.oneof(arbKey, fc.constant("fill")), (grant, key) => {
        const list = grantedList(grant, key);
        const held: unknown = grant !== null && typeof grant === "object" ? (grant as Record<string, unknown>)[key] : undefined;
        if (Array.isArray(held) && held.every((item) => typeof item === "string")) expect(list).toBe(held);
        else expect(list).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });
});

describe("a tree with a module table loads exactly the modules in it", () => {
  let root: Context;
  let loader: PolLoader;
  const table: Record<string, () => Promise<unknown>> = { "mod-a": async () => ({ apply() {} }), "@scope/b": async () => ({ apply() {} }) };

  beforeAll(async () => {
    root = new Context();
    await root.use(PolLoader, { modules: table });
    loader = root.get("loader") as PolLoader;
  });

  afterAll(async () => {
    await root.fiber.dispose();
  });

  it("import answers a module for exactly the names has reports, and ConfigError for every other package name", async () => {
    const inherited = new Set(Object.getOwnPropertyNames(Object.prototype));
    await fc.assert(
      fc.asyncProperty(
        fc
          .oneof(fc.constantFrom("mod-a", "@scope/b", "mod-c", "then"), fc.stringMatching(/^[a-z0-9][a-z0-9.-]{0,6}$/))
          .filter((name) => !inherited.has(name)),
        async (name) => {
          if (loader.has(name)) {
            expect(await loader.import(name)).toHaveProperty("apply");
          } else {
            await expect(loader.import(name)).rejects.toThrow(ConfigError);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
