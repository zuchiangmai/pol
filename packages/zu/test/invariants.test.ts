import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  base58Decode,
  base58Encode,
  base64Decode,
  base64Encode,
  base64urlDecode,
  base64urlEncode,
} from "../src/base.ts";
import { CarError, decodeVarint, encodeVarint, readCar, writeCar } from "../src/car.ts";
import {
  bodyCid,
  Cid,
  type ClEntry,
  type ClMap,
  cellCid,
  compactAntichain,
  createVaultKeyring,
  DecodeError,
  DRISL,
  decode,
  decodeCell,
  decodeVaultKeyring,
  encode,
  encodeVaultKeyring,
  followedBy,
  formatZuUri,
  type Held,
  isClAlive,
  joinVv,
  liveClEntries,
  mergeClEntry,
  mergeClMap,
  mergeVaultKeyring,
  Negentropy,
  NegentropyError,
  NegentropyIndex,
  type NegentropyItem,
  NegentropyStorage,
  nextAt,
  normalizeVv,
  padCellPlain,
  parseVv,
  parseZuUri,
  RAW,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotateVaultKeyring,
  secretKeySigner,
  signCell,
  signMap,
  signRecord,
  tickVv,
  toHex,
  unpadCellPlain,
  type Value,
  type VaultKeyring,
  type VersionVector,
  verifyCell,
  vvOrder,
  type ZuUri,
} from "../src/index.ts";
import { fromJson, toJson } from "../src/json.ts";

const hexOf = (value: Value): string => toHex(encode(value));

function ownMap(entries: readonly (readonly [string, Value])[]): Value {
  const out: Record<string, Value> = {};
  for (const [key, value] of entries) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  return out;
}

const arbCid = fc.tuple(fc.constantFrom(DRISL, RAW), fc.uint8Array({ maxLength: 8 })).map(([codec, bytes]) => Cid.of(codec, bytes));

const arbKey = fc.oneof(
  fc.string({ maxLength: 6, unit: "grapheme" }),
  fc.constantFrom("__proto__", "constructor", "toString", "$type", ""),
);

const arbValue: fc.Arbitrary<Value> = fc.letrec<{ v: Value }>((tie) => ({
  v: fc.oneof(
    { depthSize: "small" },
    fc.constant(null),
    fc.boolean(),
    fc.maxSafeInteger(),
    fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n }),
    fc.string({ maxLength: 8, unit: "grapheme" }),
    fc.uint8Array({ maxLength: 8 }),
    arbCid,
    fc.array(tie("v"), { maxLength: 4 }),
    fc.array(fc.tuple(arbKey, tie("v")), { maxLength: 4 }).map(ownMap),
  ),
})).v;

describe("DRISL has exactly one spelling for every value", () => {
  it("decoding what was encoded and encoding it again gives the same bytes", () => {
    fc.assert(
      fc.property(arbValue, (value) => {
        const bytes = encode(value);
        const back = decode(bytes);
        expect(hexOf(back)).toBe(toHex(bytes));
        expect(decode(encode(back))).toEqual(back);
      }),
      { numRuns: 200 },
    );
  });

  it("any bytes either are refused with DecodeError or are the one spelling of what they decode to", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), (bytes) => {
        let value: Value;
        try {
          value = decode(bytes);
        } catch (err) {
          expect(err).toBeInstanceOf(DecodeError);
          return;
        }
        expect(hexOf(value)).toBe(toHex(bytes));
      }),
      { numRuns: 200 },
    );
  });

  it("changing one byte of an encoding is refused or is the one spelling of another value", () => {
    fc.assert(
      fc.property(arbValue, fc.nat(), fc.nat(255), (value, at, byte) => {
        const changed = encode(value).slice();
        changed[at % changed.length] = byte;
        let back: Value;
        try {
          back = decode(changed);
        } catch (err) {
          expect(err).toBeInstanceOf(DecodeError);
          return;
        }
        expect(hexOf(back)).toBe(toHex(changed));
      }),
      { numRuns: 200 },
    );
  });

  it("every value toJson writes keeps its CID through JSON, and toJson refuses exactly a big integer or a map with a $link or $bytes key", () => {
    const writable = (value: Value): boolean => {
      if (typeof value === "bigint") return false;
      if (Array.isArray(value)) return value.every(writable);
      if (value === null || typeof value !== "object" || value instanceof Uint8Array || Cid.isCid(value)) return true;
      return !Object.hasOwn(value, "$link") && !Object.hasOwn(value, "$bytes") && Object.values(value).every(writable);
    };
    const arbReserved = fc
      .tuple(fc.constantFrom("$link", "$bytes"), arbValue, fc.array(fc.tuple(arbKey, arbValue), { maxLength: 2 }))
      .map(([key, value, rest]) => ownMap([[key, value], ...rest]));
    const examples: Value[] = [
      { $bytes: "QQ" },
      { $bytes: 0 },
      { $link: "x" },
      { a: [{ $link: Cid.of(RAW, new Uint8Array()).toString() }] },
    ];
    fc.assert(
      fc.property(
        fc.oneof(arbValue, arbReserved, fc.constantFrom(...examples)).map((value) => decode(encode(value))),
        (value) => {
          if (writable(value)) expect(hexOf(fromJson(JSON.parse(JSON.stringify(toJson(value)))))).toBe(hexOf(value));
          else expect(() => toJson(value)).toThrow();
        },
      ),
      { examples: examples.map((value) => [value]), numRuns: 200 },
    );
  });
});

describe("the text codecs are bijections", () => {
  it("every codec gives the bytes back, and a string that decodes is the one its bytes encode to", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 40 }), fc.string({ maxLength: 12 }), (bytes, text) => {
        expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
        expect(base58Decode(base58Encode(bytes))).toEqual(bytes);
        expect(base64Decode(base64Encode(bytes))).toEqual(bytes);
        expect(base64urlDecode(base64urlEncode(bytes))).toEqual(bytes);
        const strict = [
          [base32Decode, base32Encode],
          [base58Decode, base58Encode],
          [base64urlDecode, base64urlEncode],
        ] as const;
        for (const [fromText, toText] of strict) {
          let decoded: Uint8Array;
          try {
            decoded = fromText(text);
          } catch {
            continue;
          }
          expect(toText(decoded)).toBe(text);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a varint gives its number back and only its shortest form is read", () => {
    fc.assert(
      fc.property(fc.maxSafeNat(), fc.uint8Array({ minLength: 1, maxLength: 10 }), (n, bytes) => {
        expect(decodeVarint(encodeVarint(n), 0).value).toBe(n);
        let read: { readonly value: number; readonly next: number };
        try {
          read = decodeVarint(bytes, 0);
        } catch {
          return;
        }
        expect(toHex(encodeVarint(read.value))).toBe(toHex(bytes.subarray(0, read.next)));
      }),
      { numRuns: 200 },
    );
  });

  it("a zu:// URI that is read is written back letter for letter", () => {
    const arbUri = fc.oneof(
      fc.string({ maxLength: 30 }),
      fc
        .tuple(
          fc.constantFrom("did:web:a.example", "a.example", "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", "A.example", ""),
          fc.constantFrom("", "/pol/note", "/pol", "/Pol/note", "/pol/note/"),
          fc.constantFrom("", "/k", "/..", "/a~b", "/a b"),
        )
        .map(([authority, type, key]) => `zu://${authority}${type}${key}`),
    );
    fc.assert(
      fc.property(arbUri, (text) => {
        let uri: ZuUri;
        try {
          uri = parseZuUri(text);
        } catch {
          return;
        }
        expect(formatZuUri(uri)).toBe(text);
      }),
      { numRuns: 200 },
    );
  });
});

describe("a CAR archive holds what was written", () => {
  it("blocks of raw bytes and of DRISL values are read back in order with their CIDs", () => {
    const arbBlock = fc.oneof(
      fc.uint8Array({ maxLength: 12 }).map((bytes) => ({ cid: Cid.of(RAW, bytes), bytes })),
      arbValue.map((value) => ({ cid: Cid.of(DRISL, encode(value)), bytes: encode(value) })),
    );
    fc.assert(
      fc.property(fc.array(arbCid, { maxLength: 3 }), fc.array(arbBlock, { maxLength: 5 }), (roots, blocks) => {
        const back = readCar(writeCar(roots, blocks));
        expect(back.roots.map(String)).toEqual(roots.map(String));
        expect(back.blocks.map((b) => [b.cid.toString(), toHex(b.bytes)])).toEqual(blocks.map((b) => [b.cid.toString(), toHex(b.bytes)]));
      }),
      { numRuns: 100 },
    );
  });

  it("readCar reads every archive writeCar writes, and writeCar refuses exactly a DRISL block whose bytes are not the one spelling of a value", () => {
    const spelled = (bytes: Uint8Array): boolean => {
      try {
        decode(bytes);
        return true;
      } catch {
        return false;
      }
    };
    const arbBytes = fc.oneof(fc.uint8Array({ maxLength: 12 }), arbValue.map(encode));
    const arbBlock = fc.tuple(fc.constantFrom(DRISL, RAW), arbBytes).map(([codec, bytes]) => ({ cid: Cid.of(codec, bytes), bytes }));
    fc.assert(
      fc.property(fc.array(arbBlock, { maxLength: 4 }), (blocks) => {
        if (blocks.some((block) => block.cid.codec === DRISL && !spelled(block.bytes))) {
          expect(() => writeCar([], blocks)).toThrow(CarError);
          return;
        }
        const back = readCar(writeCar([], blocks));
        expect(back.blocks.map((b) => [b.cid.toString(), toHex(b.bytes)])).toEqual(blocks.map((b) => [b.cid.toString(), toHex(b.bytes)]));
      }),
      { numRuns: 200 },
    );
  });
});

describe("time and causal order", () => {
  it("nextAt is not before the clock and is after every record it follows", () => {
    fc.assert(
      fc.property(
        fc.maxSafeNat(),
        fc.array(fc.maxSafeNat(), { maxLength: 4 }),
        fc.option(fc.maxSafeNat(), { nil: undefined }),
        (now, prevAts, lastSigned) => {
          let at: number;
          try {
            at = nextAt(now, prevAts, lastSigned);
          } catch (err) {
            expect((err as Error).message).toContain("2^53");
            expect(Math.max(now, ...prevAts, lastSigned ?? 0)).toBe(Number.MAX_SAFE_INTEGER);
            return;
          }
          expect(at).toBe(Math.max(now, ...prevAts.map((p) => p + 1), lastSigned === undefined ? 0 : lastSigned + 1));
        },
      ),
      { numRuns: 200 },
    );
  });

  it("compactAntichain keeps the same maximal vectors whatever order they come in, and each input is at or below one kept", () => {
    const arbVvs = fc.array(fc.record({ a: fc.nat(3), b: fc.nat(3), c: fc.nat(3) }), { maxLength: 8 });
    fc.assert(
      fc.property(
        arbVvs.chain((list) => fc.tuple(fc.constant(list), fc.shuffledSubarray(list, { minLength: list.length }))),
        ([list, shuffled]) => {
          const kept = compactAntichain(list.map(normalizeVv), (vv) => vv);
          const keptShuffled = compactAntichain(shuffled.map(normalizeVv), (vv) => vv);
          const asSet = (vvs: readonly object[]): string[] => [...new Set(vvs.map((vv) => JSON.stringify(vv)))].sort();
          expect(asSet(kept)).toEqual(asSet(keptShuffled));
          for (const a of kept) for (const b of kept) if (a !== b) expect(vvOrder(a, b)).toBe("concurrent");
          for (const vv of list) expect(kept.some((k) => ["equal", "dominates"].includes(vvOrder(k, normalizeVv(vv))))).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("mergeClEntry is commutative, associative and idempotent when at, by or v are absent", () => {
    const arbEntry: fc.Arbitrary<ClEntry<string>> = fc
      .tuple(
        fc.integer({ min: 0, max: 6 }),
        fc.option(fc.string({ maxLength: 3 }), { nil: undefined }),
        fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
        fc.option(fc.constantFrom("a", "b", ""), { nil: undefined }),
      )
      .map(([n, v, at, by]) => {
        const entry: ClEntry<string> = { n };
        if (n % 2 === 0) return entry;
        return { ...entry, ...(v === undefined ? {} : { v }), ...(at === undefined ? {} : { at }), ...(by === undefined ? {} : { by }) };
      });
    fc.assert(
      fc.property(arbEntry, arbEntry, arbEntry, (a, b, c) => {
        expect(hexOf(mergeClEntry(a, b))).toBe(hexOf(mergeClEntry(b, a)));
        expect(hexOf(mergeClEntry(mergeClEntry(a, b), c))).toBe(hexOf(mergeClEntry(a, mergeClEntry(b, c))));
        expect(hexOf(mergeClEntry(a, a))).toBe(hexOf(a));
      }),
      { numRuns: 200 },
    );
  });

  it("a cell's padding hides its length within one block and comes off again", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 3000 }), fc.integer({ min: 8, max: 2048 }), (plain, block) => {
        const padded = padCellPlain(plain, block);
        expect(padded.length % block).toBe(0);
        expect(padded.length).toBeGreaterThanOrEqual(plain.length + 4);
        expect(padded.length).toBeLessThan(plain.length + 4 + block);
        expect(unpadCellPlain(padded)).toEqual(plain);
      }),
      { numRuns: 100 },
    );
  });
});

describe("version vectors and causal-length maps keep every key, whatever its name", () => {
  const arbName = fc.oneof(
    fc.constantFrom("__proto__", "constructor", "toString", "valueOf", "a", "b"),
    fc.string({ minLength: 1, maxLength: 3, unit: "grapheme" }),
  );
  const arbVv = fc
    .array(fc.tuple(arbName, fc.integer({ min: 1, max: 4 })), { maxLength: 4 })
    .map((entries) => ownMap(entries) as VersionVector);
  const arbClMap = fc
    .array(
      fc.tuple(
        arbName,
        fc
          .tuple(fc.integer({ min: 0, max: 4 }), fc.string({ maxLength: 2 }), fc.integer({ min: 1, max: 3 }), fc.constantFrom("a", "b"))
          .map(([n, v, at, by]): ClEntry<string> => (n % 2 === 1 ? { n, v, at, by } : { n })),
      ),
      { maxLength: 4 },
    )
    .map((entries) => ownMap(entries) as ClMap<string>);

  const count = (vv: Readonly<VersionVector>, key: string): number => (Object.hasOwn(vv, key) ? (vv[key] as number) : 0);
  const namesOf = (...maps: readonly object[]): string[] => [...new Set(maps.flatMap((map) => Object.keys(map)))].sort();
  const expectPlain = (map: object): void => expect(Object.getPrototypeOf(map)).toBe(Object.prototype);
  const orderOf = (a: Readonly<VersionVector>, b: Readonly<VersionVector>): string => {
    const ahead = namesOf(a, b).some((key) => count(a, key) > count(b, key));
    const behind = namesOf(a, b).some((key) => count(a, key) < count(b, key));
    if (ahead && behind) return "concurrent";
    if (ahead) return "dominates";
    return behind ? "dominated" : "equal";
  };

  it("a version vector is read, normalized, joined, ticked and compared counter by counter", () => {
    fc.assert(
      fc.property(arbVv, arbVv, arbVv, arbName, (a, b, c, actor) => {
        const read = parseVv(decode(encode(a)));
        if (Object.keys(a).length === 0) expect(read).toBeUndefined();
        else expect(hexOf(read as VersionVector)).toBe(hexOf(a));
        expect(hexOf(normalizeVv(a))).toBe(hexOf(a));

        const joined = joinVv(a, b);
        expectPlain(joined);
        expect(Object.keys(joined).sort()).toEqual(namesOf(a, b));
        for (const key of namesOf(a, b)) expect(count(joined, key)).toBe(Math.max(count(a, key), count(b, key)));
        expect(hexOf(joined)).toBe(hexOf(joinVv(b, a)));
        expect(hexOf(joinVv(joined, c))).toBe(hexOf(joinVv(a, joinVv(b, c))));
        expect(hexOf(joinVv(a, a))).toBe(hexOf(a));

        expect(vvOrder(a, b)).toBe(orderOf(a, b));

        const ticked = tickVv(a, actor);
        expectPlain(ticked);
        expect(Object.keys(ticked).sort()).toEqual(namesOf(a, { [actor]: 1 }));
        for (const key of Object.keys(ticked)) expect(count(ticked, key)).toBe(count(a, key) + (key === actor ? 1 : 0));
        expect(vvOrder(ticked, a)).toBe("dominates");
      }),
      { numRuns: 200 },
    );
  });

  it("mergeClMap is commutative, associative and idempotent key by key, and liveClEntries lists exactly the alive keys", () => {
    const entryOf = (map: Readonly<ClMap<string>>, key: string): ClEntry<string> | undefined =>
      Object.hasOwn(map, key) ? map[key] : undefined;
    fc.assert(
      fc.property(arbClMap, arbClMap, arbClMap, (a, b, c) => {
        const merged = mergeClMap(a, b);
        expectPlain(merged);
        expect(Object.keys(merged).sort()).toEqual(namesOf(a, b));
        for (const key of namesOf(a, b)) {
          const [mine, theirs] = [entryOf(a, key), entryOf(b, key)];
          const expected = mine !== undefined && theirs !== undefined ? mergeClEntry(mine, theirs) : (mine ?? theirs);
          expect(hexOf(entryOf(merged, key) as ClEntry<string>)).toBe(hexOf(expected as ClEntry<string>));
        }
        expect(hexOf(merged)).toBe(hexOf(mergeClMap(b, a)));
        expect(hexOf(mergeClMap(merged, c))).toBe(hexOf(mergeClMap(a, mergeClMap(b, c))));
        expect(hexOf(mergeClMap(a, a))).toBe(hexOf(a));

        const live = liveClEntries(a);
        expectPlain(live);
        const alive = Object.keys(a)
          .filter((key) => isClAlive(entryOf(a, key)))
          .sort();
        expect(Object.keys(live).sort()).toEqual(alive);
        for (const key of alive) expect(Object.hasOwn(live, key) && live[key]).toBe(entryOf(a, key)?.v);
      }),
      { numRuns: 200 },
    );
  });

  it("the CID verifyCell answers with is the hash of the cell's bytes, and signCell signs every counter it is given", async () => {
    const signer = secretKeySigner(randomSecretKey());
    await fc.assert(
      fc.asyncProperty(arbVv, fc.integer({ min: 1, max: 4 }), async (others, own) => {
        const vv = ownMap([...Object.entries(others), [signer.pub, own]]) as VersionVector;
        const signed = await signMap(
          { $type: "cell", v: 1, by: "did:web:alice.example", slot: "s", vv, at: 1, kv: 1, box: null, pub: signer.pub },
          signer,
        );
        const bytes = encode(signed);
        const cid = Cid.of(DRISL, bytes).toString();
        const verdict = await verifyCell(decode(bytes), { isCurrentKey: () => true });
        expect(verdict.ok && verdict.cid.toString()).toBe(cid);
        const cell = decodeCell(bytes);
        expect(typeof cell !== "string" && cellCid(cell).toString()).toBe(cid);
        const made = await signCell({ by: "did:web:alice.example", slot: "s", vv, at: 1, kv: 1, box: null }, signer);
        expect(toHex(encode(made))).toBe(toHex(bytes));
      }),
      { numRuns: 40 },
    );
  });

  it("a cell whose pub has no counter in its vv is refused for its vv, also when pub names what every object inherits", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"), arbVv, async (pub, others) => {
        const counters = Object.entries(others).filter(([key]) => key !== pub);
        const vv = ownMap(counters.length > 0 ? counters : [["a", 1]]);
        const cell = {
          $type: "cell",
          v: 1,
          by: "did:web:alice.example",
          slot: "s",
          vv,
          at: 1,
          kv: 1,
          box: null,
          pub,
          sig: new Uint8Array(64),
        };
        expect(await verifyCell(cell, { isCurrentKey: () => true })).toMatchObject({ ok: false, invalid: "vv" });
      }),
      { numRuns: 60 },
    );
  });
});

describe("which record a path refers to", () => {
  const signer = secretKeySigner(randomSecretKey());

  it("does not depend on the order records are held in, and the current records are exactly those no other at the path follows", async () => {
    const arbSpecs = fc.array(fc.tuple(fc.nat(6), fc.array(fc.nat(7), { maxLength: 3 }), fc.boolean(), fc.boolean()), {
      minLength: 1,
      maxLength: 8,
    });
    await fc.assert(
      fc.asyncProperty(arbSpecs, fc.array(fc.nat(1000), { minLength: 8, maxLength: 8 }), async (specs, ranks) => {
        const made: Held[] = [];
        for (const [at, prevIdx, removed, elsewhere] of specs) {
          const prev = [...new Set(prevIdx.filter((i) => i < made.length))].map((i) => (made[i] as Held).cid);
          const header = await signRecord(
            {
              by: "did:web:alice.example",
              type: "pol/note",
              key: elsewhere ? "other" : "k",
              at: 1000 + at + made.length * 10,
              prev,
              body: removed ? null : bodyCid({ n: made.length }),
            },
            signer,
          );
          made.push({ cid: recordCid(header), header });
        }
        const byId = new Map(made.map((held) => [held.cid.toString(), held.header]));
        const lookup = (id: string) => byId.get(id);
        const atPath = made.filter((held) => held.header.key === "k");
        const shuffled = atPath
          .map((held, i) => [ranks[i] ?? 0, held] as const)
          .sort((a, b) => a[0] - b[0])
          .map(([, held]) => held);
        const ids = (list: readonly Held[]): string[] => list.map((held) => held.cid.toString());

        const one = resolvePath(atPath, lookup);
        const other = resolvePath(shuffled, lookup);
        expect(new Set(ids(other.current))).toEqual(new Set(ids(one.current)));
        if (atPath.length > 1) expect(ids(other.current)).toEqual(ids(one.current));
        expect(other.refersTo?.cid.toString()).toBe(one.refersTo?.cid.toString());

        const followed = new Set<string>();
        for (const held of atPath) for (const id of followedBy(held.header, lookup)) followed.add(id);
        expect(new Set(ids(one.current))).toEqual(new Set(ids(atPath).filter((id) => !followed.has(id))));
      }),
      { numRuns: 60 },
    );
  });
});

describe("comparing two sets of records", () => {
  const STAMPS = [0, 1, 2, 3, 2 ** 40, Number.MAX_SAFE_INTEGER];
  const arbId = fc
    .tuple(fc.constantFrom(0, 1, 2, 255), fc.constantFrom(0, 1, 255), fc.nat(3), fc.constantFrom(0, 30, 31))
    .map(([first, second, flip, at]) => {
      const id = new Uint8Array(32);
      id[0] = first;
      id[1] = second;
      id[at] = (id[at] ?? 0) ^ flip;
      return id;
    });
  const arbItem: fc.Arbitrary<NegentropyItem> = arbId.map((id) => ({
    timestamp: STAMPS[((id[0] ?? 0) + (id[30] ?? 0) + (id[31] ?? 0)) % STAMPS.length] as number,
    id,
  }));

  function compare(client: NegentropyItem[], server: NegentropyItem[], grows: boolean, clientLimit: number, serverLimit: number) {
    const view = (items: NegentropyItem[]) => (grows ? NegentropyIndex.of(items) : NegentropyStorage.of(items));
    const mine = new Negentropy(view(client), clientLimit);
    const theirs = view(server);
    const have = new Set<string>();
    const need = new Set<string>();
    let rounds = 0;
    let message: Uint8Array | null = mine.initiate();
    while (message !== null) {
      rounds++;
      expect(rounds).toBeLessThan(200);
      const step = mine.reconcile(new Negentropy(theirs, serverLimit).respond(message));
      for (const id of step.have) have.add(toHex(id));
      for (const id of step.need) need.add(toHex(id));
      message = step.output;
    }
    return { have, need };
  }

  it("ends, and finds exactly what each side lacks, with shared prefixes, equal timestamps and frame limits", () => {
    fc.assert(
      fc.property(
        fc.array(arbItem, { maxLength: 60 }),
        fc.array(arbItem, { maxLength: 60 }),
        fc.boolean(),
        fc.constantFrom(0, 4096),
        fc.constantFrom(0, 4096),
        (client, server, grows, clientLimit, serverLimit) => {
          const mine = new Set(client.map((item) => toHex(item.id)));
          const theirs = new Set(server.map((item) => toHex(item.id)));
          const found = compare(client, server, grows, clientLimit, serverLimit);
          expect(found.have).toEqual(new Set([...mine].filter((id) => !theirs.has(id))));
          expect(found.need).toEqual(new Set([...theirs].filter((id) => !mine.has(id))));
        },
      ),
      { numRuns: 150 },
    );
  });

  it("answers arbitrary bytes with NegentropyError and nothing else", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 60 }), fc.boolean(), fc.array(arbItem, { maxLength: 10 }), (bytes, versioned, items) => {
        const message = bytes.slice();
        if (versioned && message.length > 0) message[0] = 0x61;
        try {
          new Negentropy(NegentropyStorage.of(items)).respond(message);
        } catch (err) {
          expect(err).toBeInstanceOf(NegentropyError);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("the vault keyring", () => {
  const arbSecret = fc.uint8Array({ minLength: 32, maxLength: 32 });

  it("is read back as it was written, and written back to the same bytes", () => {
    fc.assert(
      fc.property(arbSecret, fc.array(arbSecret, { maxLength: 4 }), (root, rotations) => {
        let ring = createVaultKeyring(root);
        for (const secret of rotations) ring = rotateVaultKeyring(ring, secret);
        const bytes = encodeVaultKeyring(ring);
        const back = decodeVaultKeyring(bytes);
        expect(back).toEqual(ring);
        expect(toHex(encodeVaultKeyring(back as VaultKeyring))).toBe(toHex(bytes));
      }),
      { numRuns: 100 },
    );
  });

  it("merges only forward: a later generation brings every earlier key along, and an earlier or equal one is refused", () => {
    fc.assert(
      fc.property(arbSecret, fc.array(arbSecret, { minLength: 1, maxLength: 4 }), fc.nat(3), (root, rotations, cut) => {
        const rings = [createVaultKeyring(root)];
        for (const secret of rotations) rings.push(rotateVaultKeyring(rings.at(-1) as VaultKeyring, secret));
        const older = rings[Math.min(cut, rings.length - 2)] as VaultKeyring;
        const newer = rings.at(-1) as VaultKeyring;
        expect(mergeVaultKeyring(older, newer)).toEqual(newer);
        expect(mergeVaultKeyring(newer, older)).toBeUndefined();
        expect(mergeVaultKeyring(newer, newer)).toBeUndefined();
      }),
      { numRuns: 100 },
    );
  });

  it("is read from keyring bytes only when they are the bytes encodeVaultKeyring writes for it, whatever the generation keys are spelled", () => {
    const arbGen = fc.oneof(
      fc.integer({ min: 0, max: 4 }).map(String),
      fc.constantFrom("01", "1.0", "1e0", " 1", "1 ", "+1", "-1", "0x1", "2.", "9007199254740993", ""),
      fc.string({ maxLength: 3 }),
    );
    const arbKeys = fc
      .array(fc.tuple(arbGen, fc.oneof(arbSecret, arbSecret, fc.uint8Array({ maxLength: 33 }))), { maxLength: 4 })
      .map((entries) => ownMap(entries));
    const arbRing = fc
      .record({ kv: fc.integer({ min: 0, max: 4 }), naming: arbSecret, keys: arbKeys, rec: fc.option(fc.constantFrom("age1x", "x")) })
      .map(({ kv, naming, keys, rec }) => ({ $type: "keyring", v: 1, kv, naming, keys, ...(rec === null ? {} : { rec }) }) as Value);
    const counterexample = { $type: "keyring", v: 1, kv: 1, naming: new Uint8Array(32), keys: { "01": new Uint8Array(32) } } as Value;
    fc.assert(
      fc.property(arbRing, (ring) => {
        const bytes = encode(ring);
        const read = decodeVaultKeyring(bytes);
        if (read !== undefined) expect(toHex(encodeVaultKeyring(read))).toBe(toHex(bytes));
      }),
      { examples: [[counterexample]], numRuns: 200 },
    );
  });
});
