import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { eventLiveInStorage } from "../src/live.ts";

const CITY = "did:zu:city11111111111111111111";
const ALICE = "did:zu:alice1111111111111111111";
const CAROL = "did:zu:carol1111111111111111111";
const STRANGER = "did:zu:stranger1111111111111111";
const CURATOR = "did:zu:curator11111111111111111";
const EVENT = `${ALICE}~talk`;
const REVIEWERS: ReadonlySet<string> = new Set([CURATOR]);
const T0 = Date.UTC(2026, 11, 1, 10, 0);
const BODY = { title: "Budget talk", start: T0 + 3_600_000, end: T0 + 7_200_000, place: "Hall", about: "" };
const signer = secretKeySigner(randomSecretKey());

const dirs: string[] = [];
const storages: Storage[] = [];
afterEach(() => {
  for (const s of storages.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function room() {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-live-room-"));
  dirs.push(dir);
  const storage = new Storage(dir);
  storages.push(storage);
  let at = T0;
  const put = async (by: string, type: string, key: string, body: ValueMap): Promise<void> => {
    at += 1000;
    const store = storage.person(by);
    const prev = store.atPath(type, key).map((h) => h.cid);
    const b = bodyCid(body);
    const header = await signRecord({ by, to: CITY, type, key, at, prev, body: b }, signer);
    store.putBody(b, encode(body));
    store.put(recordCid(header), encode(header), header);
  };
  return {
    put,
    capability: (by: string, enabled: boolean) => put(by, "ev/capability", `${EVENT}~live`, { event: EVENT, capability: "live", enabled }),
    open: (event = EVENT) => eventLiveInStorage(storage, CITY, event, REVIEWERS),
  };
}

test("the room opens by its host's ev/capability, as the event's settings switch it, with no live flag on the event", async () => {
  const r = room();
  await r.put(ALICE, "ev/event", "talk", BODY);
  expect(r.open()).toBe(false);
  await r.capability(ALICE, true);
  expect(r.open()).toBe(true);
  await r.capability(ALICE, false);
  expect(r.open()).toBe(false);
});

test("an explicit off beats the event's own live switch, which alone still opens an event with no capability record", async () => {
  const r = room();
  await r.put(ALICE, "ev/event", "talk", { ...BODY, live: true });
  expect(r.open()).toBe(true);
  await r.capability(ALICE, false);
  expect(r.open()).toBe(false);
});

test("a co-host's switch counts and a stranger's does not", async () => {
  const r = room();
  await r.put(ALICE, "ev/event", "talk", BODY);
  await r.capability(STRANGER, true);
  expect(r.open()).toBe(false);
  await r.put(ALICE, "ev/hosts", EVENT, { hosts: [ALICE, CAROL] });
  await r.capability(CAROL, true);
  expect(r.open()).toBe(true);
});

test("a cancelled, removed or binned event keeps its room shut", async () => {
  const r = room();
  await r.put(ALICE, "ev/event", "talk", BODY);
  await r.capability(ALICE, true);
  await r.put(ALICE, "ev/edit", EVENT, { ...BODY, state: "cancelled" });
  expect(r.open()).toBe(false);
  await r.put(ALICE, "ev/edit", EVENT, { ...BODY, state: "removed" });
  expect(r.open()).toBe(false);
  await r.put(ALICE, "ev/edit", EVENT, BODY);
  expect(r.open()).toBe(true);
  await r.put(CURATOR, "ev/trash", EVENT, { on: true });
  expect(r.open()).toBe(false);
});

test("a ref to no event, or no ref at all, is shut", async () => {
  const r = room();
  await r.capability(ALICE, true);
  expect(r.open()).toBe(false);
  expect(r.open("nonsense")).toBe(false);
});
