// The steps of a coordinator who had switched Social Layer's intake on in V0.2
// (model.ts through `ctx.upgrade.model`): no one goes to 护照. The device
// signs their application to enter the city, the city admits them from V0.2's
// roster and gives the coordinator back, and only then are the grant and the
// follow signed, so that they count (zumind 0152): the intake step waits for
// the office and is done after it. Someone the roster gives no office back to
// keeps theirs waiting. Made-up people only (sola-city.ts).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "@pol/boot";
import type CitiesService from "@pol/host/cities";
import { heldAt, ROLE_TYPE } from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { stepOf, type UpgradeModel } from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";
import { type SolaCity, solaCity } from "./sola-city.ts";
import { type Rig, rig } from "./steps-rig.ts";

let dir: string;
let made: SolaCity;
let r: Rig;
let host: App;

const wait = { timeout: 30_000, interval: 100 };
const cities = (): CitiesService => host.ctx.get("cities") as CitiesService;
const states = (model: UpgradeModel): string[] => model.getSnapshot().steps.map((s) => `${s.id} ${s.state}`);
const keyring = (role: "a" | "b" | "c" | "r"): OldEntry => ({ id: made.who[role], privateKey: { type: "seed", seed: made.seeds[role] } });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-steps-office-"));
  made = await solaCity();
  mkdirSync(join(dir, "KEEP"), { recursive: true });
  writeFileSync(join(dir, "KEEP", "polis.jsonl"), made.lines.map((l) => `${l.raw}\n`).join(""));
  // At the cut-over a was no longer a coordinator: V0.2's roster gives them no office.
  const members = (made.roster.members as { id: string; roles: string[] }[]).map((m) => (m.id === made.who.a ? { ...m, roles: [] } : m));
  writeFileSync(join(dir, "roster.json"), JSON.stringify({ ...made.roster, members }));
  r = await rig(dir, made.city);
  host = await r.host(true);
}, 60_000);

afterAll(async () => {
  await r?.end();
  rmSync(dir, { recursive: true, force: true });
});

test("the join is signed by itself, the city gives the coordinator back, and the grant is signed after it", async () => {
  // b granted the intake in V0.2. Their browser kept their V0.2 records.
  const b = await r.phone("b", [keyring("b")], made.lines);
  expect(await b.model.preview(made.who.b)).toMatchObject({ member: true, roles: ["coordinator"], office: 1, link: { state: "none" } });
  await b.model.begin(keyring("b"));
  await vi.waitFor(
    () => expect(states(b.model)).toEqual(["identity done", "name waiting", "standing done", "records done", "intake done"]),
    wait,
  );
  const did = b.did() as string;
  const s = b.model.getSnapshot();
  expect(stepOf(s, "standing")?.detail).toMatchObject({ member: true, expected: ["coordinator"], resident: true, roles: ["coordinator"] });
  expect(stepOf(s, "intake")?.detail).toEqual({ signed: 1, total: 1 });
  // Their other setting was signed at once; the grant only once they held the office, so it counts.
  expect(stepOf(s, "records")?.detail).toMatchObject({ written: 1, total: 1, waiting: 0 });
  const [grant] = await b.store.query({ by: did, to: r.city, type: "sola/auto", key: "g77" });
  expect(grant).toBeDefined();
  await vi.waitFor(() => expect(heldAt(cities().terms(r.city), did, "coordinator", Number(grant?.header.at))).toBe(true), wait);
  // In the chain: their own join, signed with their key on their device; then the city's admission and the role.
  const chain = cities().chain(r.city).chain;
  const join = chain.findIndex((x) => x.header.by === did && x.body?.kind === "resident" && x.body.ok);
  const role = chain.findIndex((x) => x.header.by === r.city && x.body?.who === did && x.body.kind === "coordinator");
  expect(join).toBeGreaterThanOrEqual(0);
  expect(role).toBeGreaterThan(join);
  expect(chain.filter((x) => x.header.by === did && x.header.type === ROLE_TYPE)).toHaveLength(1);
  // The host's report agrees: nothing of theirs waits for an office.
  await vi.waitFor(async () => {
    const report = (await (await fetch(`${r.origin}/.well-known/pol-upgrade/report`)).json()) as {
      people: { id: string; office: number }[];
    };
    expect(report.people.find((p) => p.id === made.who.b)?.office).toBe(0);
  }, wait);
  // Looked at again: nothing new.
  await b.model.resume();
  expect(states(b.model)).toEqual(["identity done", "name waiting", "standing done", "records done", "intake done"]);
  expect(cities().chain(r.city).chain).toHaveLength(chain.length);
}, 90_000);

test("someone the city gives no office back to enters all the same, and their follow keeps waiting", async () => {
  const a = await r.phone("a", [keyring("a")], made.lines);
  await a.model.begin(keyring("a"));
  await vi.waitFor(() => expect(stepOf(a.model.getSnapshot(), "standing")?.state).toBe("done"), wait);
  await vi.waitFor(() => expect(stepOf(a.model.getSnapshot(), "records")?.state).toBe("done"), wait);
  const did = a.did() as string;
  expect(cities().state(r.city).residents.has(did)).toBe(true);
  expect(stepOf(a.model.getSnapshot(), "standing")?.detail).toMatchObject({ member: true, expected: [], resident: true, roles: [] });
  expect(stepOf(a.model.getSnapshot(), "intake")).toMatchObject({ state: "waiting", detail: { signed: 0, total: 1 } });
  expect(await a.store.query({ by: did, type: "sola/follow" })).toEqual([]);
  await a.model.resume();
  expect(stepOf(a.model.getSnapshot(), "intake")).toMatchObject({ state: "waiting", detail: { signed: 0, total: 1 } });
}, 90_000);
