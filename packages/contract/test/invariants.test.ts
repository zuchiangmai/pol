import { Cid, DRISL, type Header, isKey, RAW, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CARD_LIMITS, cardChange, cardOf } from "../src/city.ts";
import { decodeHeld, encodeHeld, type Held, mergeHeld, normalizeHeld } from "../src/identity.ts";
import { AUDIENCES, type Audience, audienceOf, forPerson, listingBody, parseListing, scanOptionalServices } from "../src/market.ts";
import { type CommandMeta, commandDescriptorOf, isCommandSpec } from "../src/outcome.ts";
import { encodePodDataKey, filterPodDataItems, mergePodPlaceChoices, type PodPlaceChoice, scopePodQuery } from "../src/pod.ts";
import { compareCid, decodePathsSnapshot, encodePathsSnapshot, type PathEntry } from "../src/projection.ts";
import { type HeldRecord, parseRecordCursor, recordCursor } from "../src/records.ts";
import { fillWords } from "../src/refusal.ts";
import {
  type AppAt,
  appAt,
  appBase,
  decodedRest,
  isSafeInternalRoute,
  longestPrefix,
  pageFor,
  readSafeFrom,
  recordCodeMap,
  resolveRecordSlug,
  titleSlug,
} from "../src/routes.ts";
import { grantKey, parseSocialEntity, parseSocialGrant, SOCIAL_PLATFORMS } from "../src/svc/social.ts";
import {
  type CausalRow,
  deleteCausalRow,
  extractIndexKey,
  mergeCausalRow,
  mergeCausalTables,
  type PodIndexDef,
  PodRangeTable,
  type PodRow,
  type PodTableQuery,
  podRowCursor,
  writeCausalRow,
} from "../src/table.ts";
import { checkView, RenderError, sigilFigure, type View } from "../src/view.ts";

const ODD_NAMES = ["__proto__", "constructor", "toString", "then", "valueOf", "hasOwnProperty"] as const;

const arbCid = fc
  .tuple(fc.constantFrom(DRISL, RAW), fc.uint8Array({ minLength: 1, maxLength: 6 }))
  .map(([codec, bytes]) => Cid.of(codec, bytes));

const arbJson: fc.Arbitrary<unknown> = fc.letrec<{ v: unknown }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.integer({ min: -5, max: 5 }),
    fc.double({ noNaN: false }),
    fc.string({ maxLength: 6 }),
    fc.constantFrom(...ODD_NAMES),
    fc.array(tie("v"), { maxLength: 3 }),
    fc.dictionary(fc.oneof(fc.string({ maxLength: 4 }), fc.constantFrom(...ODD_NAMES)), tie("v"), { maxKeys: 3 }),
  ),
})).v;

describe("CIDs and cursors order and read back exactly", () => {
  it("compareCid is a total order over real CIDs and the empty string that rowless tables use, and agrees with the binary order", () => {
    const arbRef = fc.oneof(
      arbCid.map((cid) => cid.toString()),
      fc.constant(""),
    );
    fc.assert(
      fc.property(arbRef, arbRef, arbRef, (a, b, c) => {
        expect(Math.sign(compareCid(a, b)) + Math.sign(compareCid(b, a))).toBe(0);
        expect(compareCid(a, b) === 0).toBe(a === b);
        if (compareCid(a, b) <= 0 && compareCid(b, c) <= 0) expect(compareCid(a, c)).toBeLessThanOrEqual(0);
        if (a !== "" && b !== "") expect(Math.sign(compareCid(a, b))).toBe(Math.sign(Cid.parse(a).compare(Cid.parse(b))));
      }),
      { numRuns: 200 },
    );
  });

  it("a record cursor reads back its time and CID, and a cursor that is read writes back to one that reads the same", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n }), arbCid, fc.string({ maxLength: 12 }), (at, cid, noise) => {
        const read = parseRecordCursor(recordCursor(at, cid));
        expect(read?.at).toBe(at);
        expect(read?.cid.equals(cid)).toBe(true);
        for (const text of [noise, `${noise}.${cid.toString()}`, `${at}.${noise}`, `${at}${noise}.${cid.toString()}`]) {
          const parsed = parseRecordCursor(text);
          if (parsed === undefined) continue;
          const again = parseRecordCursor(recordCursor(parsed.at, parsed.cid));
          expect(again?.at).toBe(parsed.at);
          expect(again?.cid.equals(parsed.cid)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });
});

interface TableOp {
  readonly kind: "put" | "delete";
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly cid: string | undefined;
  readonly to: string | undefined;
  readonly body: ValueMap;
}

const arbIndexString = fc.stringMatching(/^[ab\ufffe]{0,3}$/);

const arbBody: fc.Arbitrary<ValueMap> = fc.record(
  {
    n: fc.oneof(fc.integer({ min: -3, max: 3 }), fc.bigInt({ min: -3n, max: 3n }), fc.constant("3")),
    g: fc.record({ s: fc.oneof(arbIndexString, fc.constant(7)) }, { requiredKeys: [] }),
  },
  { requiredKeys: [] },
);

const arbTableOp: fc.Arbitrary<TableOp> = fc.record({
  kind: fc.constantFrom<"put" | "delete">("put", "put", "put", "delete"),
  by: fc.constantFrom("did:zu:a", "did:zu:b"),
  key: fc.constantFrom("k1", "k2", "k3", "k4", "k5"),
  at: fc.integer({ min: 1, max: 4 }),
  cid: fc.option(
    arbCid.map((cid) => cid.toString()),
    { nil: undefined },
  ),
  to: fc.constantFrom(undefined, "did:zu:city"),
  body: arbBody,
});

const INDEXES: Readonly<Record<string, PodIndexDef>> = { n: { field: "n", kind: "number" }, s: { field: "g.s", kind: "string" } };

function replay(ops: readonly TableOp[]): { table: PodRangeTable; rows: Map<string, PodRow> } {
  const table = new PodRangeTable(INDEXES);
  const rows = new Map<string, PodRow>();
  for (const op of ops) {
    const id = `${op.by}\u0000${op.key}`;
    if (op.kind === "delete") {
      table.delete(op.by, op.key);
      rows.delete(id);
      continue;
    }
    const row: PodRow = { key: op.key, by: op.by, to: op.to, at: op.at, cid: op.cid, pending: false, body: op.body };
    table.upsert(row);
    rows.set(id, row);
  }
  return { table, rows };
}

const rowOrder = (a: PodRow, b: PodRow): number =>
  a.at !== b.at
    ? a.at - b.at
    : compareCid(a.cid ?? "", b.cid ?? "") ||
      (`${a.by}\u0000${a.key}` < `${b.by}\u0000${b.key}` ? -1 : `${a.by}\u0000${a.key}` > `${b.by}\u0000${b.key}` ? 1 : 0);

const scalarOrder = (a: number | string, b: number | string): number =>
  typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;

const ids = (rows: readonly PodRow[]): string[] => rows.map((row) => `${row.by}/${row.key}`);

const arbPrimaryQuery: fc.Arbitrary<PodTableQuery> = fc.record(
  {
    by: fc.constantFrom("did:zu:a", "did:zu:b"),
    to: fc.constant("did:zu:city"),
    since: fc.integer({ min: 0, max: 5 }),
    until: fc.integer({ min: 0, max: 5 }),
    order: fc.constantFrom<"asc" | "desc">("asc", "desc"),
    limit: fc.integer({ min: -1, max: 6 }),
  },
  { requiredKeys: [] },
);

const arbRange = fc.oneof(
  fc.record(
    {
      index: fc.constant("n"),
      eq: fc.integer({ min: -3, max: 3 }),
      lower: fc.tuple(fc.constantFrom("gt", "gte"), fc.integer({ min: -3, max: 3 })),
      upper: fc.tuple(fc.constantFrom("lt", "lte"), fc.integer({ min: -3, max: 3 })),
    },
    { requiredKeys: ["index"] },
  ),
  fc.record(
    {
      index: fc.constant("s"),
      eq: arbIndexString,
      lower: fc.tuple(fc.constantFrom("gt", "gte"), arbIndexString),
      upper: fc.tuple(fc.constantFrom("lt", "lte"), arbIndexString),
      prefix: arbIndexString,
    },
    { requiredKeys: ["index"] },
  ),
);

describe("a Pod range table answers as a plain filter over its live rows would", () => {
  it("a primary scan is the live rows that match, in (at, CID, path) order, cut to the limit, whatever order the rows came in", () => {
    fc.assert(
      fc.property(fc.array(arbTableOp, { maxLength: 30 }), arbPrimaryQuery, fc.nat(), (ops, query, seed) => {
        const { table, rows } = replay(ops);
        const expected = [...rows.values()]
          .filter((row) => query.by === undefined || row.by === query.by)
          .filter((row) => query.to === undefined || row.to === query.to)
          .filter((row) => query.since === undefined || row.at >= query.since)
          .filter((row) => query.until === undefined || row.at < query.until)
          .sort(rowOrder);
        if ((query.order ?? "desc") === "desc") expected.reverse();
        const cut = query.limit === undefined ? expected : expected.slice(0, Math.max(0, query.limit));
        expect(ids(table.query(query))).toEqual(ids(cut));
        expect(table.size).toBe(rows.size);
        const shuffled = fc.sample(fc.shuffledSubarray([...rows.values()], { minLength: rows.size }), { seed, numRuns: 1 })[0] ?? [];
        const other = new PodRangeTable(INDEXES);
        for (const row of shuffled) other.upsert(row);
        expect(ids(other.query(query))).toEqual(ids(cut));
      }),
      { numRuns: 200 },
    );
  });

  it("a secondary scan is the live rows whose indexed value lies in the range, in (value, at, CID, path) order", () => {
    fc.assert(
      fc.property(fc.array(arbTableOp, { maxLength: 30 }), arbRange, fc.constantFrom<"asc" | "desc">("asc", "desc"), (ops, raw, order) => {
        const { table, rows } = replay(ops);
        const def = INDEXES[raw.index] as PodIndexDef;
        const where = {
          index: raw.index,
          ...(raw.eq !== undefined ? { eq: raw.eq } : {}),
          ...(raw.lower !== undefined ? { [raw.lower[0]]: raw.lower[1] } : {}),
          ...(raw.upper !== undefined ? { [raw.upper[0]]: raw.upper[1] } : {}),
          ...("prefix" in raw && raw.prefix !== undefined ? { prefix: raw.prefix } : {}),
        } as const;
        const inRange = (value: number | string): boolean => {
          const cmp = (bound: number | string): number => scalarOrder(value, bound);
          if (raw.eq !== undefined)
            return cmp(raw.eq) === 0 && (!("prefix" in raw) || raw.prefix === undefined || String(value).startsWith(raw.prefix));
          if (raw.lower !== undefined && (raw.lower[0] === "gt" ? cmp(raw.lower[1]) <= 0 : cmp(raw.lower[1]) < 0)) return false;
          if (raw.upper !== undefined && (raw.upper[0] === "lt" ? cmp(raw.upper[1]) >= 0 : cmp(raw.upper[1]) > 0)) return false;
          return !("prefix" in raw) || raw.prefix === undefined || String(value).startsWith(raw.prefix);
        };
        const expected = [...rows.values()]
          .flatMap((row) => {
            const value = extractIndexKey(row.body, def);
            return value !== undefined && inRange(value) ? [{ row, value }] : [];
          })
          .sort((a, b) => scalarOrder(a.value, b.value) || rowOrder(a.row, b.row))
          .map((hit) => hit.row);
        if (order === "desc") expected.reverse();
        expect(ids(table.query({ where, order }))).toEqual(ids(expected));
      }),
      { numRuns: 200 },
    );
  });

  it("paging with the cursor of each page's last row gives every row of the whole scan once, in its order", () => {
    fc.assert(
      fc.property(
        fc.array(arbTableOp, { maxLength: 30 }),
        fc.constantFrom(undefined, "n", "s"),
        fc.constantFrom<"asc" | "desc">("asc", "desc"),
        fc.integer({ min: 1, max: 4 }),
        (ops, index, order, size) => {
          const { table } = replay(ops);
          const base: PodTableQuery = { order, ...(index !== undefined ? { where: { index } } : {}) };
          const def = index === undefined ? undefined : INDEXES[index];
          const whole = ids(table.query(base));
          const paged: string[] = [];
          let after: string | undefined;
          for (let page = 0; page <= whole.length; page++) {
            const rows = table.query({ ...base, limit: size, ...(after !== undefined ? { after } : {}) });
            paged.push(...ids(rows));
            const last = rows.at(-1);
            if (rows.length < size || last === undefined) break;
            after = podRowCursor(last, def);
          }
          expect(paged).toEqual(whole);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("an index reads only a body's own fields: a path through a name such as constructor or __proto__ finds nothing", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ODD_NAMES),
        fc.constantFrom("", ".length", ".name"),
        fc.constantFrom<"number" | "string">("number", "string"),
        (name, tail, kind) => {
          expect(extractIndexKey({ n: 1 }, { field: `${name}${tail}`, kind })).toBeUndefined();
        },
      ),
      { numRuns: 100 },
    );
  });
});

const COLUMNS = ["title", "notes", "n"] as const;

const arbColumns: fc.Arbitrary<ValueMap> = fc.dictionary(
  fc.constantFrom(...COLUMNS),
  fc.oneof(fc.integer({ min: 0, max: 3 }), fc.constantFrom("a", "b")),
  { maxKeys: 3 },
);

const arbEdits = fc.array(
  fc.oneof(
    arbColumns.map((body) => ({ body })),
    fc.constant({ body: undefined }),
  ),
  { maxLength: 4 },
);

function replicaOf(base: CausalRow, edits: readonly { readonly body: ValueMap | undefined }[], start: number): CausalRow {
  let row = base;
  let at = start;
  for (const edit of edits) {
    at += 1;
    row = edit.body === undefined ? deleteCausalRow(row, row.key, at) : writeCausalRow(row, row.key, edit.body, at);
  }
  return row;
}

describe("CLSet rows merge as a join-semilattice", () => {
  it("merging replicas that edited one row from a shared start is commutative, associative and idempotent", () => {
    fc.assert(
      fc.property(arbColumns, arbEdits, arbEdits, arbEdits, fc.integer({ min: 0, max: 3 }), (start, e1, e2, e3, skew) => {
        const base = writeCausalRow(undefined, "row", start, 100);
        const [a, b, c] = [replicaOf(base, e1, 100), replicaOf(base, e2, 100 + skew), replicaOf(base, e3, 100 - skew)];
        expect(mergeCausalRow(a, b)).toEqual(mergeCausalRow(b, a));
        expect(mergeCausalRow(mergeCausalRow(a, b), c)).toEqual(mergeCausalRow(a, mergeCausalRow(b, c)));
        expect(mergeCausalRow(mergeCausalRow(a, b), b)).toEqual(mergeCausalRow(a, b));
        expect(mergeCausalTables({ row: a, other: c }, { row: b })).toEqual(mergeCausalTables({ row: b }, { row: a, other: c }));
      }),
      { numRuns: 200 },
    );
  });

  it("a local write or delete never lowers the causal length or a column's version, and always moves the row's time forward", () => {
    fc.assert(
      fc.property(arbColumns, arbEdits, fc.integer({ min: 0, max: 200 }), (start, edits, at) => {
        let row = writeCausalRow(undefined, "row", start, 100);
        for (const edit of edits) {
          const next = edit.body === undefined ? deleteCausalRow(row, "row", at) : writeCausalRow(row, "row", edit.body, at);
          expect(next.cl).toBeGreaterThanOrEqual(row.cl);
          if (next !== row) expect(next.at).toBeGreaterThan(row.at);
          if (next.cl === row.cl) {
            for (const [col, version] of Object.entries(row.cols)) expect(next.cols[col]).toBeGreaterThanOrEqual(version);
          }
          for (const version of Object.values(next.cols)) expect(Number.isSafeInteger(version)).toBe(true);
          row = next;
        }
      }),
      { numRuns: 200 },
    );
  });
});

const arbPlain: fc.Arbitrary<unknown> = fc.letrec<{ v: unknown }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.maxSafeInteger(),
    fc.string({ maxLength: 6 }),
    fc.uint8Array({ maxLength: 4 }),
    fc.array(tie("v"), { maxLength: 3 }),
    fc.dictionary(
      fc.string({ maxLength: 4 }).filter((key) => !key.startsWith("$snap:") && key !== "__proto__"),
      tie("v"),
      { maxKeys: 3 },
    ),
    fc.array(fc.tuple(fc.string({ maxLength: 3 }), tie("v")), { maxLength: 3 }).map((entries) => new Map(entries)),
    fc.uniqueArray(fc.string({ maxLength: 3 }), { maxLength: 3 }).map((items) => new Set(items)),
  ),
})).v;

describe("a projection snapshot gives its table back", () => {
  it("decoding an encoded table of plain values, Maps and Sets gives an equal table, and a size limit is never exceeded", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.string({ maxLength: 4 }), arbCid, fc.maxSafeNat(), fc.boolean(), fc.option(arbPlain, { nil: undefined })), {
          maxLength: 4,
        }),
        fc.option(fc.integer({ min: 0, max: 2000 }), { nil: undefined }),
        (rows, maxBytes) => {
          const state = new Map<string, PathEntry<unknown>>(
            rows.map(([key, cid, at, pending, value]) => [
              `did:zu:a\u0000t\u0000${key}`,
              { cid: cid.toString(), rawCid: cid, by: "did:zu:a", type: "t", key, at, pending, value },
            ]),
          );
          const bytes = encodePathsSnapshot(state, maxBytes);
          if (bytes === "oversize") return;
          expect(bytes).toBeInstanceOf(Uint8Array);
          if (maxBytes !== undefined) expect((bytes as Uint8Array).byteLength).toBeLessThanOrEqual(maxBytes);
          const back = decodePathsSnapshot(bytes as Uint8Array);
          expect(back).toEqual(state);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("any bytes decode to a table or to undefined, never to a throw", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), (bytes) => {
        expect(() => decodePathsSnapshot(bytes)).not.toThrow();
      }),
      { numRuns: 200 },
    );
  });
});

const arbWord = fc.stringMatching(/^[a-z0-9]{1,6}$/);

describe("addresses and slugs", () => {
  it("a route judged safe resolves on the page's own origin from any page, whatever it is made of", () => {
    const arbChunk = fc.constantFrom(
      "/",
      "\\",
      ".",
      "..",
      ":",
      "@",
      "%",
      "%2e",
      "%2f",
      "%5c",
      "%25",
      "?",
      "#",
      "a",
      "\t",
      "http:",
      "//",
      "%0a",
      " ",
      "~",
    );
    const bases = ["https://city.example/", "https://city.example/a/b/c?x=1#y", "https://city.example/app/x/"];
    fc.assert(
      fc.property(fc.array(arbChunk, { maxLength: 8 }), fc.constantFrom(...bases), (chunks, base) => {
        const route = `/${chunks.join("")}`;
        if (!isSafeInternalRoute(route)) return;
        const url = new URL(route, base);
        expect(url.origin).toBe("https://city.example");
        expect(url.username + url.password).toBe("");
        expect(isSafeInternalRoute(readSafeFrom(`from=${encodeURIComponent(route)}`, "/"))).toBe(true);
        expect(readSafeFrom(`?from=${encodeURIComponent(route)}`, "/")).toBe(route);
      }),
      { numRuns: 200 },
    );
  });

  it("decodedRest undoes encodeURIComponent part by part, and leaves a part that is no escape as it is", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.string({ maxLength: 6 }).filter((part) => !part.includes("/")),
          { maxLength: 4 },
        ),
        (parts) => {
          expect(decodedRest(parts.map(encodeURIComponent).join("/"))).toBe(parts.join("/"));
          expect(decodedRest(parts.map((part) => `%${part}`).join("/"))).toBe(
            parts
              .map((part) => {
                try {
                  return decodeURIComponent(`%${part}`);
                } catch {
                  return `%${part}`;
                }
              })
              .join("/"),
          );
        },
      ),
      { numRuns: 200 },
    );
  });

  it("the page for a path does not depend on the order prefixes were registered, and an exact route is only an own one", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.array(arbWord, { minLength: 1, maxLength: 3 }).map((parts) => `/${parts.join("/")}/`),
          { maxLength: 6 },
        ),
        fc.array(fc.oneof(arbWord, fc.constantFrom(...ODD_NAMES)), { minLength: 1, maxLength: 4 }),
        fc.nat(),
        (prefixes, parts, seed) => {
          const path = `/${parts.join("/")}`;
          const entries = prefixes.map((prefix, i) => [prefix, i] as const);
          const shuffled = fc.sample(fc.shuffledSubarray(entries, { minLength: entries.length }), { seed, numRuns: 1 })[0] ?? [];
          expect(longestPrefix(path, shuffled)).toEqual(longestPrefix(path, entries));
          expect(pageFor(path, {}, shuffled, -1)).toBe(longestPrefix(path, entries)?.[1] ?? -1);
          expect(pageFor(`/${parts[0]}`, { "/": 9 }, [], -1)).toBe(-1);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("an installed app is found again at the address appBase gives it, with the rest of the path", () => {
    const arbApp = fc.record({
      id: fc.stringMatching(/^[a-z2-7]{26}$/),
      name: fc.constantFrom("notes", "app", "me", "events", "health", "tide", "tide-2", "constructor"),
      publisher: fc.constantFrom("pol", "did:zu:a", "did:zu:b"),
      byDefault: fc.boolean(),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(arbApp, { selector: (app) => app.id, minLength: 1, maxLength: 6 }),
        fc.constantFrom("", "/x", "/x/y"),
        (apps: AppAt[], rest) => {
          for (const app of apps) {
            const found = appAt(`${appBase(app, apps)}${rest}`, apps);
            expect(found?.app).toBe(app);
            expect(found?.rest).toBe(rest);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("a title slug is lowercase ASCII words joined by hyphens, within its length, and a slug is its own slug", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 60 }), fc.integer({ min: 1, max: 40 }), (title, max) => {
        const slug = titleSlug(title, max);
        expect(slug).toMatch(/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/);
        expect(slug.length).toBeLessThanOrEqual(max);
        expect(titleSlug(slug, max)).toBe(slug);
      }),
      { numRuns: 200 },
    );
  });

  it("record codes of distinct lowercase keys without edge hyphens are distinct, and each record's bare code finds it again", () => {
    const arbId = fc
      .tuple(
        fc.constantFrom("did:zu:aaaa2345", "did:zu:bbbb2345", "did:web:a.example"),
        fc.stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,8}[a-z0-9])?$/),
      )
      .map(([did, key]) => `${did}~${key}`);
    fc.assert(
      fc.property(fc.uniqueArray(arbId, { maxLength: 12 }), (list) => {
        const codes = recordCodeMap(list);
        expect(new Set(codes.values()).size).toBe(list.length);
        for (const id of list) expect(resolveRecordSlug(codes.get(id) ?? "", list, (x) => x)).toBe(id);
      }),
      { numRuns: 200 },
    );
  });

  it("fillWords fills exactly the placeholders it has an own value for, also ones named like Object.prototype members", () => {
    const arbName = fc.oneof(fc.stringMatching(/^\w{1,5}$/), fc.constantFrom(...ODD_NAMES));
    fc.assert(
      fc.property(
        fc.array(arbName, { maxLength: 4 }),
        fc.dictionary(fc.stringMatching(/^\w{1,5}$/), fc.oneof(fc.string({ maxLength: 3 }), fc.integer())),
        (names, values) => {
          const text = names.map((name) => `{${name}}`).join(" ");
          const want = names.map((name) => (Object.hasOwn(values, name) ? String(values[name]) : `{${name}}`)).join(" ");
          expect(fillWords(text, values)).toBe(want);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("parsers of what others wrote are total and idempotent", () => {
  it("a city card change is read from any body without throwing, stays within the card's limits, and reads back as itself", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          arbJson,
          fc.record(
            {
              name: fc.oneof(fc.string({ maxLength: 45 }), fc.constant(" ")),
              tagline: fc.string({ maxLength: 64 }),
              about: fc.string({ maxLength: 8 }),
              logo: fc.constantFrom("", "data:image/png;base64,AAAA", "data:text/html,x"),
              admit: fc.constantFrom("open", "manual", "x"),
              listed: fc.boolean(),
              closed: fc.oneof(fc.boolean(), fc.integer()),
            },
            { requiredKeys: [] },
          ),
        ),
        (body) => {
          const record = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
          const change = cardChange(record);
          const card = cardOf(record);
          if (card !== undefined) expect(cardOf(card as unknown as Record<string, unknown>)).toEqual(card);
          if (change === undefined) return;
          expect(Object.keys(change).length).toBeGreaterThan(0);
          if (change.name !== undefined) expect([...change.name].length).toBeLessThanOrEqual(CARD_LIMITS.name);
          if (change.tagline !== undefined) expect([...change.tagline].length).toBeLessThanOrEqual(CARD_LIMITS.tagline);
          if (change.about !== undefined) expect([...change.about].length).toBeLessThanOrEqual(CARD_LIMITS.about);
          expect(cardChange(change as Record<string, unknown>)).toEqual(change);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("a social grant or entity is parsed from any body without throwing, within its limits, and parses back as itself", () => {
    const arbGrant = fc.record(
      {
        platform: fc.constantFrom(...SOCIAL_PLATFORMS, "myspace"),
        holder: fc.string({ maxLength: 6 }),
        account: fc.string({ maxLength: 6 }),
        shared: fc.boolean(),
        members: fc.array(fc.constantFrom("did:zu:a", " did:web:b.example ", "x", "did:zu:a"), { maxLength: 6 }),
        roles: fc.array(fc.constantFrom("coordinator", "curator", "resident", "coordinator"), { maxLength: 4 }),
        handle: fc.string({ maxLength: 4 }),
        name: fc.string({ maxLength: 4 }),
        since: fc.integer({ min: -1, max: 9 }),
        accounts: fc.array(fc.record({ platform: fc.constantFrom("x", "bsky", "no"), account: fc.string({ maxLength: 4 }) }), {
          maxLength: 4,
        }),
        removed: fc.boolean(),
      },
      { requiredKeys: [] },
    );
    fc.assert(
      fc.property(fc.oneof(arbJson, arbGrant), (body) => {
        const record = body !== null && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
        const grant = parseSocialGrant(record);
        if (grant !== undefined) {
          expect(new Set(grant.members).size).toBe(grant.members.length);
          expect(grant.members.length).toBeLessThanOrEqual(100);
          expect(parseSocialGrant(grant as unknown as Record<string, unknown>)).toEqual(grant);
        }
        const entity = parseSocialEntity(record);
        if (entity !== undefined) {
          expect(new Set(entity.accounts.map((a) => a.platform)).size).toBe(entity.accounts.length);
          expect(parseSocialEntity(entity as unknown as Record<string, unknown>)).toEqual(entity);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a grant key is a valid Zu key of at most 512 characters, and distinct grants that fit have distinct keys", () => {
    const arbText = fc.string({ maxLength: 300, unit: fc.constantFrom("a", "_", ":", "~", "c", "t", "u", "é", "😀", "1", "-") });
    fc.assert(
      fc.property(fc.constantFrom(...SOCIAL_PLATFORMS), arbText, arbText, arbText, (platform, holder, account, other) => {
        const key = grantKey(platform, holder, account);
        expect(key.length).toBeLessThanOrEqual(512);
        expect(isKey(key)).toBe(true);
        const twin = grantKey(platform, holder, other);
        if (other !== account && key.length < 503 && twin.length < 503) expect(twin).not.toBe(key);
      }),
      { numRuns: 200 },
    );
  });

  it("a keyring entry encodes and decodes to what normalizeHeld reads, normalizing twice changes nothing, and any bytes decode without a throw", () => {
    const arbHeld = fc.record(
      {
        did: fc.constantFrom("did:zu:a", "did:web:b.example"),
        secret: fc.uint8Array({ minLength: 1, maxLength: 4 }),
        rotation: fc.record({ curve: fc.constantFrom("p256", "k256", "x"), secret: fc.uint8Array({ maxLength: 3 }) }),
        saved: fc.oneof(fc.maxSafeInteger(), fc.bigInt({ min: -(2n ** 40n), max: 2n ** 40n })),
        used: fc.integer(),
        name: fc.string({ maxLength: 4 }),
        vault: fc.uint8Array({ maxLength: 3 }),
        recoveryAge: fc.string({ maxLength: 4 }),
        profiles: fc.dictionary(
          fc.constantFrom("did:zu:c1", "did:zu:c2", "did:web:c.example"),
          fc.record({ name: fc.string({ maxLength: 3 }), handle: fc.string({ maxLength: 3 }) }, { requiredKeys: [] }),
        ),
      },
      { requiredKeys: ["did", "secret"] },
    );
    fc.assert(
      fc.property(arbHeld, fc.uint8Array({ maxLength: 30 }), (raw, noise) => {
        const held = normalizeHeld(raw) as Held;
        expect(normalizeHeld(held)).toEqual(held);
        expect(decodeHeld(encodeHeld(held))).toEqual(held);
        expect(() => decodeHeld(noise)).not.toThrow();
      }),
      { numRuns: 200 },
    );
  });

  it("merging a keyring entry over an older one keeps the older one's rotation key and every city profile it had", () => {
    const arbHeld = fc.record({
      did: fc.constant("did:zu:a"),
      secret: fc.uint8Array({ minLength: 1, maxLength: 2 }),
      rotation: fc.option(fc.record({ curve: fc.constantFrom<"p256" | "k256">("p256", "k256"), secret: fc.uint8Array({ maxLength: 2 }) }), {
        nil: undefined,
      }),
      profiles: fc.option(fc.dictionary(fc.constantFrom("did:zu:c1", "did:zu:c2"), fc.record({ name: fc.string({ maxLength: 2 }) })), {
        nil: undefined,
      }),
    });
    fc.assert(
      fc.property(arbHeld, arbHeld, fc.nat(), (before, incoming, used) => {
        const merged = mergeHeld(before as Held, incoming as Held, used);
        expect(merged.used).toBe(used);
        if (before.rotation !== undefined) expect(merged.rotation).toBeDefined();
        for (const city of Object.keys(before.profiles ?? {})) expect(Object.keys(merged.profiles ?? {})).toContain(city);
      }),
      { numRuns: 200 },
    );
  });
});

const arbTag = fc.constantFrom("div", "a", "button", "input", "icon", "qr", "sigil", "span", "script", "constructor");
const arbPropValue = fc.oneof(
  fc.string({ maxLength: 6 }),
  fc.constantFrom("https://x.example/", "javascript:alert(1)", "//evil.example/", "/here", "a-wave", "p-x", "file", "data:x"),
  fc.integer(),
  fc.boolean(),
  fc.constant(undefined),
  fc.constant(() => {}),
  fc.dictionary(fc.constantFrom("--h", "--x-1", "color", "__proto__"), fc.oneof(fc.integer(), fc.string({ maxLength: 2 })), {
    noNullPrototype: true,
  }),
);
const arbView: fc.Arbitrary<View> = fc.letrec<{ v: View }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.string({ maxLength: 4 }),
    fc.integer(),
    fc.constantFrom(null, undefined, true),
    fc.array(tie("v"), { maxLength: 3 }),
    fc
      .tuple(
        arbTag,
        fc.dictionary(
          fc.constantFrom(
            "class",
            "href",
            "name",
            "value",
            "type",
            "accept",
            "onClick",
            "onFile",
            "vars",
            "size",
            "pager",
            "style",
            "constructor",
          ),
          arbPropValue,
          { maxKeys: 3 },
        ),
        fc.array(tie("v"), { maxLength: 2 }),
      )
      .map(([tag, props, children]) => ({ tag, props, children }) as unknown as View),
  ),
})).v;

describe("a drawn tree is checked totally", () => {
  it("any tree of objects is either refused with a RenderError or comes out with only http(s) links, sprite icons and no unchecked tags", () => {
    const walk = (node: unknown, visit: (node: Record<string, unknown>) => void): void => {
      if (Array.isArray(node)) for (const child of node) walk(child, visit);
      else if (node !== null && typeof node === "object") {
        visit(node as Record<string, unknown>);
        walk((node as { children?: unknown }).children, visit);
      }
    };
    fc.assert(
      fc.property(arbView, (view) => {
        let out: unknown;
        try {
          out = checkView(view, "https://city.example/page");
        } catch (err) {
          expect(err).toBeInstanceOf(RenderError);
          return;
        }
        walk(out, (node) => {
          if (node.kind === "icon") expect(node.href).toMatch(/^#[aip]-[a-z]+$/);
          if (node.kind !== "element") return;
          expect(["script", "constructor", "icon", "qr", "sigil"]).not.toContain(node.tag);
          for (const prop of node.props as { name: string; value: unknown }[]) {
            if (prop.name === "href") expect(new URL(String(prop.value)).protocol).toMatch(/^https?:$/);
            if (prop.name === "vars") for (const [name] of prop.value as [string, string][]) expect(name).toMatch(/^--[a-z]/);
          }
        });
      }),
      { numRuns: 200 },
    );
  });

  it("a sigil is mirrored left to right, within its 5 by 5 grid, and the same for the same value", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 20 }), (value) => {
        const figure = sigilFigure(value);
        expect(sigilFigure(value)).toEqual(figure);
        const cells = new Set(figure.cells.map(([x, y]) => `${x},${y}`));
        expect(cells.size).toBe(figure.cells.length);
        for (const [x, y] of figure.cells) {
          expect(x >= 0 && x < 5 && y >= 0 && y < 5).toBe(true);
          expect(cells.has(`${4 - x},${y}`)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("an app in a city sees only that city", () => {
  const arbCity = fc.constantFrom("did:zu:c1", "did:zu:c2", "");

  it("merging place snapshots is associative, commutative and idempotent and keeps the earliest visit and latest choice", () => {
    const arbChoice: fc.Arbitrary<PodPlaceChoice> = fc.record(
      {
        at: fc.integer({ min: 1, max: 2 }),
        on: fc.boolean(),
        since: fc.integer({ min: 0, max: 3 }),
        name: fc.constantFrom("a", "b"),
        host: fc.constantFrom("h1", "h2"),
        quiet: fc.boolean(),
      },
      { requiredKeys: ["at", "on", "since"] },
    );
    const arbPlaces = fc.dictionary(fc.constantFrom("did:zu:c1", "did:zu:c2"), arbChoice, { maxKeys: 2, noNullPrototype: true });
    fc.assert(
      fc.property(arbPlaces, arbPlaces, arbPlaces, (a, b, c) => {
        expect(mergePodPlaceChoices(a, b)).toEqual(mergePodPlaceChoices(b, a));
        expect(mergePodPlaceChoices(a, a)).toEqual(a);
        const merged = mergePodPlaceChoices(a, b);
        expect(mergePodPlaceChoices(merged, c)).toEqual(mergePodPlaceChoices(a, mergePodPlaceChoices(b, c)));
        for (const [did, choice] of Object.entries(merged)) {
          const sides = [a[did], b[did]].filter((side): side is PodPlaceChoice => side !== undefined);
          expect(choice.since).toBe(Math.min(...sides.map((side) => side.since)));
          expect(choice.at).toBe(Math.max(...sides.map((side) => side.at)));
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a compartment app's scoped query never lets through a private me/* record or one addressed to another city", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("@app/notes", "@app/x", "kernel", undefined),
        arbCity,
        fc.record(
          { to: arbCity, by: fc.constantFrom("did:zu:a"), type: fc.constantFrom("me/box", "me/x", "note/post", "note/*") },
          { requiredKeys: [] },
        ),
        fc.record({ to: fc.option(arbCity, { nil: undefined }), type: fc.constantFrom("me/box", "me/keys", "note/post") }),
        (caller, city, query, header) => {
          const rule = scopePodQuery(caller, city, query);
          const allowed = !rule.blocked && rule.allowHeader({ by: "did:zu:a", key: "k", ...header } as unknown as Header);
          if (caller?.startsWith("@app/") !== true || !allowed) return;
          expect(header.type.startsWith("me/")).toBe(false);
          if (city !== "") expect([undefined, city]).toContain(header.to);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("a personal data key reads back whole only in the city that wrote it, including keys with reserved prefixes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("@app/notes", "kernel"),
        fc.constantFrom("personal", "shared"),
        fc.constantFrom("did:zu:c1", "did:zu:c2"),
        fc.constantFrom("did:zu:c1", "did:zu:c2"),
        fc.constantFrom("did:zu:c1", "did:zu:c2"),
        fc
          .tuple(fc.constantFrom("", "@city:", "@city::", "@city:did:zu:c2:"), fc.string({ maxLength: 8 }))
          .map(([prefix, k]) => prefix + k),
        (caller, space, city, own, elsewhere, key) => {
          const stored = encodePodDataKey(caller, space, city, own, key);
          const value = { v: 1 };
          const here = filterPodDataItems(caller, space, city, own, [{ key: stored, value }]);
          expect(here).toEqual([{ key, value }]);
          if (caller === "@app/notes" && space === "personal" && elsewhere !== city) {
            expect(filterPodDataItems(caller, space, elsewhere, own, [{ key: stored, value }])).toEqual([]);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("the workshop reads listings and commands as written", () => {
  it("a listing body reads back as the listing it was written from, under the publisher's ID", () => {
    const arbListing = fc.record({
      name: fc.stringMatching(/^[a-z][a-z0-9-]{0,8}$/),
      title: fc.string({ maxLength: 6 }),
      summary: fc.string({ maxLength: 6 }),
      version: fc.constantFrom("1.0.0", "0.1.2"),
      code: fc.string({ maxLength: 6 }),
      grants: fc.dictionary(fc.string({ maxLength: 4 }), fc.oneof(fc.string({ maxLength: 3 }), fc.boolean())),
      services: fc.array(fc.constantFrom("llm", "geo"), { maxLength: 2 }),
      notes: fc.string({ maxLength: 4 }),
      for: fc.array(fc.constantFrom<Audience>(...AUDIENCES), { maxLength: 3 }),
      desk: fc.boolean(),
      category: fc.constantFrom("活动", "AI", "工具"),
      icon: fc.constantFrom("a-wave", "p-seal"),
      color: fc.constantFrom("ink", "rose"),
    });
    fc.assert(
      fc.property(arbListing, arbCid, fc.maxSafeNat(), (input, cid, at) => {
        const body = listingBody(input);
        const header = {
          $type: "record",
          v: 1,
          by: "did:zu:pub",
          to: "did:zu:city",
          type: "app/listing",
          key: input.name,
          at,
        } as unknown as Header;
        const listing = parseListing({ cid, header, body } as HeldRecord);
        expect(listing).toMatchObject({
          ...input,
          for: audienceOf(input.for),
          publisher: "did:zu:pub",
          cid: cid.toString(),
          at,
        });
        expect(listing?.id).toMatch(/^[a-z2-7]{26}$/);
      }),
      { numRuns: 200 },
    );
  });

  it("audienceOf keeps known kinds once each in a fixed order, and an app shown to someone stays shown when they gain an office", () => {
    fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.constantFrom(...AUDIENCES), fc.string({ maxLength: 4 })), { maxLength: 6 }),
        fc.boolean(),
        fc.uniqueArray(fc.constantFrom(...AUDIENCES)),
        fc.constantFrom(...AUDIENCES),
        (raw, resident, roles, extra) => {
          const audience = audienceOf(raw);
          expect(audienceOf(audience)).toEqual(audience);
          expect(audience).toEqual(AUDIENCES.filter((kind) => raw.includes(kind)));
          if (forPerson(audience, { resident, roles: new Set(roles) })) {
            expect(forPerson(audience, { resident: true, roles: new Set([...roles, extra]) })).toBe(true);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("optional services written as a literal list are found whatever the quotes and spacing, and scanning any text never throws", () => {
    const arbName = fc.stringMatching(/^[a-z]{1,6}$/);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom("svc.", "", "svc"), arbName, fc.constantFrom('"', "'", "`")), { maxLength: 4 }),
        fc.constantFrom("", " ", "\n  "),
        fc.constantFrom("optional", '"optional"', "'optional'"),
        fc.string({ maxLength: 20 }),
        (items, space, label, noise) => {
          const list = items.map(([prefix, name, quote]) => `${quote}${prefix}${name}${quote}`).join(`,${space}`);
          const code = `module.exports = { inject: { ${label}:${space}[${space}${list}${space}] } };`;
          const want = new Set(items.filter(([prefix]) => prefix === "svc.").map(([, name]) => name));
          expect(new Set(scanOptionalServices(code))).toEqual(want);
          expect(() => scanOptionalServices(`${noise} optional ${noise}`)).not.toThrow();
        },
      ),
      { numRuns: 200 },
    );
  });

  it("a command's descriptor is plain JSON, and taking the descriptor of a descriptor changes nothing; isCommandSpec judges any value", () => {
    const arbField = fc.record(
      {
        type: fc.constant("map"),
        doc: fc.string({ maxLength: 4 }),
        fields: fc.dictionary(arbWord, fc.record({ type: fc.constantFrom("string", "int") })),
      },
      { requiredKeys: ["type"] },
    );
    const arbMeta = fc.record(
      {
        doc: fc.string({ maxLength: 6 }),
        effect: fc.constantFrom<"read" | "write">("read", "write"),
        args: arbField,
        ret: arbField,
        errs: fc.dictionary(arbWord, fc.string({ maxLength: 4 })),
        confirm: fc.oneof(
          fc.boolean(),
          fc.constant(() => ({ title: "t", rows: [], yes: "y" })),
        ),
      },
      { requiredKeys: ["doc", "effect", "args"] },
    );
    fc.assert(
      fc.property(arbMeta, arbJson, (meta, junk) => {
        const descriptor = commandDescriptorOf(meta as unknown as CommandMeta);
        expect(JSON.parse(JSON.stringify(descriptor))).toEqual(descriptor);
        expect(commandDescriptorOf(descriptor)).toEqual(descriptor);
        expect(typeof isCommandSpec(junk)).toBe("boolean");
        expect(isCommandSpec({ ...meta, run: async () => ({ ok: true, data: null }) })).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
