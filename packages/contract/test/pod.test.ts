import { expect, test } from "vitest";
import { podRecordFileName, podScope } from "../src/pod.ts";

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
