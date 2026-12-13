import { expect, test } from "vitest";
import { encodePodDataKey, filterPodDataItems, mergePodPlaceChoices, podRecordFileName, podScope } from "../src/pod.ts";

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
