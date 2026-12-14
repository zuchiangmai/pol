import { compareBytes, encode, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import {
  encodePodDataKey,
  filterPodDataItems,
  mergePodPlaceChoices,
  type PodPlaceChoice,
  podRecordFileName,
  podScope,
} from "../src/pod.ts";

function serializePlaceChoices(map: Readonly<Record<string, PodPlaceChoice>>): ValueMap {
  const out: ValueMap = {};
  for (const [did, choice] of Object.entries(map)) {
    const rec: ValueMap = {};
    for (const [k, v] of Object.entries(choice)) {
      rec[k] = v as ValueMap[string];
    }
    out[did] = rec;
  }
  return out;
}

function expectExactBytes(a: Readonly<Record<string, PodPlaceChoice>>, b: Readonly<Record<string, PodPlaceChoice>>): void {
  const ba = encode(serializePlaceChoices(a));
  const bb = encode(serializePlaceChoices(b));
  expect(ba).toEqual(bb);
  expect(compareBytes(ba, bb)).toBe(0);
}

test("record filenames preserve SQLite compatibility and distinguish account and public cache scopes", () => {
  expect(podRecordFileName("pol-records")).toBe("records-pol-records.sqlite");
  const account = "did:zu:account";
  const own = podScope(account, "did:zu:home", false);
  const away = podScope(account, "did:zu:away", true);
  const other = podScope("did:zu:other", "did:zu:home", false);
  expect(podRecordFileName(own.store.name)).toBe("records-pol-records_3adid_3azu_3aaccount.sqlite");
  expect(podRecordFileName(away.store.name)).toBe(podRecordFileName(own.store.name));
  expect(podRecordFileName(other.store.name)).not.toBe(podRecordFileName(own.store.name));
  const pub = podScope(undefined, "did:web:example.org/path", false);
  const escaped = podScope(undefined, "did:web:example.org_2fpath", false);
  expect(podRecordFileName(pub.store.name)).not.toContain("/");
  expect(podRecordFileName(pub.store.name)).not.toBe(podRecordFileName(escaped.store.name));
});

test("mergePodPlaceChoices merges snapshots associatively when an optional field is absent", () => {
  const a = { d: { at: 3, on: true, since: 0 } };
  const b = { d: { at: 1, on: true, since: 0, quiet: true } };
  const c = { d: { at: 2, on: true, since: 0, quiet: false } };
  expect(mergePodPlaceChoices(mergePodPlaceChoices(a, b), c)).toEqual(mergePodPlaceChoices(a, mergePodPlaceChoices(b, c)));
});

test("a personal data key an app writes in its own city reads back there, also one that starts with @city:", () => {
  const stored = encodePodDataKey("@app/notes", "personal", "did:zu:c1", "did:zu:c1", "@city:x");
  expect(filterPodDataItems("@app/notes", "personal", "did:zu:c1", "did:zu:c1", [{ key: stored, value: {} }])).toEqual([
    { key: "@city:x", value: {} },
  ]);
});

test("a personal data key an app writes in its own city is not read in another city", () => {
  const stored = encodePodDataKey("@app/notes", "personal", "did:zu:c1", "did:zu:c1", "@city:did:zu:c2:k");
  expect(filterPodDataItems("@app/notes", "personal", "did:zu:c2", "did:zu:c1", [{ key: stored, value: {} }])).toEqual([]);
});

test("mergePodPlaceChoices normalizes undefined and extra properties so equal-timestamp merges match in keys and bytes", () => {
  const a: Record<string, PodPlaceChoice> = {
    "did:zu:city": { at: 100, on: true, since: 50 },
  };
  const b: Record<string, PodPlaceChoice> = {
    "did:zu:city": { at: 100, on: true, since: 50, standing: undefined, extra: "from-B" } as unknown as PodPlaceChoice,
  };
  const ab = mergePodPlaceChoices(a, b);
  const ba = mergePodPlaceChoices(b, a);
  const abCity = ab["did:zu:city"];
  const baCity = ba["did:zu:city"];
  if (!abCity || !baCity) throw new Error("expected merged city choice");
  expect(Object.keys(abCity)).toEqual(Object.keys(baCity));
  expect(Object.keys(abCity)).toEqual(["at", "on", "since"]);
  expectExactBytes(ab, ba);
  expectExactBytes(mergePodPlaceChoices(b, {}), mergePodPlaceChoices(b, b));
});

test("mergePodPlaceChoices satisfies exact DRISL byte commutativity, associativity, and idempotence with undefined and extra fields", () => {
  const arbChoice: fc.Arbitrary<PodPlaceChoice> = fc
    .record({
      at: fc.integer({ min: 1, max: 3 }),
      on: fc.boolean(),
      since: fc.integer({ min: 0, max: 5 }),
      standing: fc.constantFrom(undefined, "resident" as const, "visitor" as const),
      quiet: fc.constantFrom(undefined, true, false),
      host: fc.constantFrom(undefined, "h1", "h2"),
      handle: fc.constantFrom(undefined, "c1.example"),
      name: fc.constantFrom(undefined, "A", "B"),
      about: fc.constantFrom(undefined, "desc"),
      explicitUndefined: fc.boolean(),
      extra: fc.constantFrom(undefined, "x", "y"),
      reverseOrder: fc.boolean(),
    })
    .map((r) => {
      const entries: [string, unknown][] = [
        ["at", r.at],
        ["on", r.on],
        ["since", r.since],
      ];
      for (const [k, v] of [
        ["standing", r.standing],
        ["quiet", r.quiet],
        ["host", r.host],
        ["handle", r.handle],
        ["name", r.name],
        ["about", r.about],
      ] as const) {
        if (v !== undefined || r.explicitUndefined) entries.push([k, v]);
      }
      if (r.extra !== undefined) entries.push(["extra", r.extra]);
      if (r.reverseOrder) entries.reverse();
      return Object.fromEntries(entries) as unknown as PodPlaceChoice;
    });
  const arbPlaces = fc.dictionary(fc.constantFrom("did:zu:c1", "did:zu:c2"), arbChoice, { maxKeys: 2, noNullPrototype: true });

  fc.assert(
    fc.property(arbPlaces, arbPlaces, arbPlaces, (a, b, c) => {
      const ab = mergePodPlaceChoices(a, b);
      const ba = mergePodPlaceChoices(b, a);
      expect(Object.keys(ab)).toEqual(Object.keys(ba));
      for (const did of Object.keys(ab)) {
        const left = ab[did];
        const right = ba[did];
        if (!left || !right) throw new Error(`expected merged choice for ${did}`);
        expect(Object.keys(left)).toEqual(Object.keys(right));
      }
      expectExactBytes(ab, ba);
      expectExactBytes(mergePodPlaceChoices(ab, c), mergePodPlaceChoices(a, mergePodPlaceChoices(b, c)));
      const aa = mergePodPlaceChoices(a, a);
      expectExactBytes(mergePodPlaceChoices(aa, aa), aa);
      expectExactBytes(mergePodPlaceChoices(a, {}), aa);
      expectExactBytes(mergePodPlaceChoices({}, a), aa);
    }),
    { numRuns: 300 },
  );
});

test("encodePodDataKey and filterPodDataItems isolate foreign did:web cities sharing a colon-separated prefix", () => {
  const ownCity = "did:zu:homecity0000000000000001";
  const foreignCity1 = "did:web:example.com";
  const foreignCity2 = "did:web:example.com:sub";

  const storedInCity1 = encodePodDataKey("@app/notes", "personal", foreignCity1, ownCity, "sub:api-token");
  expect(
    filterPodDataItems("@app/notes", "personal", foreignCity1, ownCity, [{ key: storedInCity1, value: { secret: "city1-only" } }]),
  ).toEqual([{ key: "sub:api-token", value: { secret: "city1-only" } }]);
  expect(
    filterPodDataItems("@app/notes", "personal", foreignCity2, ownCity, [{ key: storedInCity1, value: { secret: "city1-only" } }]),
  ).toEqual([]);
  expect(filterPodDataItems("@app/notes", "personal", ownCity, ownCity, [{ key: storedInCity1, value: { secret: "city1-only" } }])).toEqual(
    [],
  );
});

test("filterPodDataItems reads legacy @city: keys and shadows them when a new encoded entry exists for the same key", () => {
  const ownCity = "did:zu:home";
  const foreignCity = "did:zu:away";
  const legacyKey = `@city:${foreignCity}:draft`;
  const encodedKey = encodePodDataKey("@app/notes", "personal", foreignCity, ownCity, "draft");

  expect(filterPodDataItems("@app/notes", "personal", foreignCity, ownCity, [{ key: legacyKey, value: { v: 1 } }])).toEqual([
    { key: "draft", value: { v: 1 } },
  ]);
  expect(filterPodDataItems("@app/notes", "personal", ownCity, ownCity, [{ key: legacyKey, value: { v: 1 } }])).toEqual([]);
  expect(
    filterPodDataItems("@app/notes", "personal", foreignCity, ownCity, [
      { key: legacyKey, value: { v: 1 } },
      { key: encodedKey, value: { v: 2 } },
    ]),
  ).toEqual([{ key: "draft", value: { v: 2 } }]);
});

test("encodePodDataKey and filterPodDataItems isolate arbitrary foreign cities including did:web colons and percent escapes", () => {
  const arbCity = fc.constantFrom(
    "did:zu:home",
    "did:zu:c1",
    "did:zu:c1:extra",
    "9:did:zu:c1",
    "did:web:example.com",
    "did:web:example.com:sub",
    "did:web:example.com:sub:deep",
    "did:web:example.com%3A8443",
  );
  const arbKey = fc
    .tuple(
      fc.constantFrom("", "sub:", "8443:", "@city:", "@city::", "@city:9:did:zu:c1:", "@city:did:web:example.com:sub:"),
      fc.string({ maxLength: 10 }),
    )
    .map(([prefix, tail]) => prefix + tail);

  fc.assert(
    fc.property(arbCity, arbCity, arbCity, arbKey, (own, writerCity, readerCity, key) => {
      const stored = encodePodDataKey("@app/notes", "personal", writerCity, own, key);
      const value = { v: 1 };
      expect(filterPodDataItems("@app/notes", "personal", writerCity, own, [{ key: stored, value }])).toEqual([{ key, value }]);
      if (readerCity !== writerCity) {
        expect(filterPodDataItems("@app/notes", "personal", readerCity, own, [{ key: stored, value }])).toEqual([]);
      }
    }),
    { numRuns: 400 },
  );
});
