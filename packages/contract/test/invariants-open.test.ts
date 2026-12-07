import { Cid, DRISL } from "@pol/zu";
import { describe, expect, it } from "vitest";
import { personSlug, resolvePersonSlug } from "../src/names.ts";
import { commandDescriptorsOf } from "../src/outcome.ts";
import { encodePodDataKey, filterPodDataItems, mergePodPlaceChoices } from "../src/pod.ts";
import { decodePathsSnapshot, encodePathsSnapshot, type PathEntry } from "../src/projection.ts";
import { recordCodeMap, recordSlug } from "../src/routes.ts";
import { mergeCausalRow, PodRangeTable, writeCausalRow } from "../src/table.ts";
import { checkView, RenderError, type View } from "../src/view.ts";

const CID = Cid.of(DRISL, new Uint8Array([1]));

function pathsOf(value: unknown): Map<string, PathEntry<unknown>> {
  return new Map([["p", { cid: CID.toString(), rawCid: CID, by: "did:zu:a", type: "t", key: "k", at: 1, pending: false, value }]]);
}

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
  it.fails("mergeCausalRow is commutative, also for a column named constructor that only one replica wrote", () => {
    const a = writeCausalRow(undefined, "k", { constructor: 1 }, 1);
    const b = writeCausalRow(undefined, "k", { title: "x" }, 1);
    expect(mergeCausalRow(a, b)).toEqual(mergeCausalRow(b, a));
  });

  it.fails("writeCausalRow keeps every column version a number, also when a column named toString is added", () => {
    const row = writeCausalRow(writeCausalRow(undefined, "k", { title: "x" }, 1), "k", { title: "x", toString: 5 }, 2);
    expect(row.cols.toString).toBe(1);
  });

  it.fails("a prefix scan finds every indexed string that starts with the prefix, also one that goes on with U+FFFF", () => {
    const table = new PodRangeTable({ s: { field: "s", kind: "string" } });
    table.upsert({ key: "k", by: "did:zu:a", to: undefined, at: 1, cid: undefined, pending: false, body: { s: "a\uffffb" } });
    expect(table.query({ where: { index: "s", prefix: "a" } })).toHaveLength(1);
  });

  it.fails("a projection snapshot gives back a plain object whose only key is $snap:map as that object, not as a Map", () => {
    const value = { "$snap:map": [] };
    const back = decodePathsSnapshot(encodePathsSnapshot(pathsOf(value)) as Uint8Array);
    expect(back?.get("p")?.value).toEqual(value);
  });

  it.fails("a projection snapshot keeps an own key named __proto__", () => {
    const value = JSON.parse('{"__proto__": {"n": 1}}') as unknown;
    const back = decodePathsSnapshot(encodePathsSnapshot(pathsOf(value)) as Uint8Array);
    expect(Object.keys(back?.get("p")?.value ?? {})).toEqual(["__proto__"]);
  });

  it.fails("encodePathsSnapshot answers undefined for a table it cannot serialize, as its doc says, instead of throwing", () => {
    expect(encodePathsSnapshot(pathsOf({ lat: 18.79 }))).toBeUndefined();
  });

  it.fails("personSlug names a DID so that resolvePersonSlug finds it again among the same DIDs, also when another DID's tail ends with its own", () => {
    const dids = ["did:web:example.com", "did:web:myexample.com"];
    expect(resolvePersonSlug(personSlug("did:web:example.com", undefined, dids), dids)).toBe("did:web:example.com");
  });

  it.fails("mergePodPlaceChoices is associative, as its doc says", () => {
    const a = { d: { at: 3, on: true, since: 0 } };
    const b = { d: { at: 1, on: true, since: 0, quiet: true } };
    const c = { d: { at: 2, on: true, since: 0, quiet: false } };
    expect(mergePodPlaceChoices(mergePodPlaceChoices(a, b), c)).toEqual(mergePodPlaceChoices(a, mergePodPlaceChoices(b, c)));
  });

  it.fails("a personal data key an app writes in its own city reads back there, also one that starts with @city:", () => {
    const stored = encodePodDataKey("@app/notes", "personal", "did:zu:c1", "did:zu:c1", "@city:x");
    expect(filterPodDataItems("@app/notes", "personal", "did:zu:c1", "did:zu:c1", [{ key: stored, value: {} }])).toHaveLength(1);
  });

  it.fails("a personal data key an app writes in its own city is not read in another city", () => {
    const stored = encodePodDataKey("@app/notes", "personal", "did:zu:c1", "did:zu:c1", "@city:did:zu:c2:k");
    expect(filterPodDataItems("@app/notes", "personal", "did:zu:c2", "did:zu:c1", [{ key: stored, value: {} }])).toEqual([]);
  });

  it.fails("commandDescriptorsOf keeps every command it is given, also one named __proto__", () => {
    const commands = JSON.parse('{"__proto__": {"doc": "d", "effect": "read", "args": {"type": "map"}}}') as Parameters<
      typeof commandDescriptorsOf
    >[0];
    expect(Object.keys(commandDescriptorsOf(commands))).toEqual(["__proto__"]);
  });

  it.fails("checkView refuses a vars of null with a RenderError", () => {
    expect(() => checkView({ tag: "div", props: { vars: null }, children: [] } as unknown as View, "https://city.example/")).toThrow(
      RenderError,
    );
  });

  it.fails("checkView refuses a text property it cannot turn into text with a RenderError", () => {
    const view = { tag: "div", props: { class: Object.create(null) }, children: [] } as unknown as View;
    expect(() => checkView(view, "https://city.example/")).toThrow(RenderError);
  });

  it.fails("recordCodeMap gives two keys that differ only in case two codes", () => {
    expect(new Set(recordCodeMap(["did:zu:a~Note", "did:zu:a~note"]).values()).size).toBe(2);
  });

  it.fails("recordCodeMap gives two keys that differ only in an edge hyphen two codes", () => {
    expect(new Set(recordCodeMap(["did:zu:a~7", "did:zu:a~-7"]).values()).size).toBe(2);
  });

  it.fails("two records in one list never get the same slug, whatever their titles", () => {
    const ids = ["did:web:a.example~e", "did:web:a.example~0-e-e"];
    expect(recordSlug("did:web:a.example~e", "0 e e 0", ids)).not.toBe(recordSlug("did:web:a.example~0-e-e", "", ids));
  });
});
