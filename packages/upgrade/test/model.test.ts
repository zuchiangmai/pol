import { type HeldRecord, RecordError } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { expect, test, vi } from "vitest";
import type { Held } from "../src/continuity.ts";
import type { Conversion } from "../src/convert.ts";
import type { Carried } from "../src/device.ts";
import type { OldIdentity } from "../src/identity.ts";
import {
  type LinkAnswer,
  type ModelDeps,
  outcomeOf,
  type Preview,
  type Standing,
  stepOf,
  type Table,
  type UpgradeModel,
  upgradeModel,
} from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";
import type { Role } from "../src/records.ts";
import { identityOf } from "../src/v02.ts";

const CITY = "did:zu:city";
const SEED = randomSecretKey();
const OLD: OldEntry = { id: identityOf(`did:key:${secretKeySigner(SEED).pub}`), privateKey: { type: "seed", seed: SEED }, name: "阿林" };
const STAND_IN = `did:v02:${OLD.id}`;

const offline = (): Error =>
  new RecordError("offline", "no way to the city", "Can’t connect to the city. This step needs an internet connection.");
const conv = (type: string, key: string): Conversion => ({ author: OLD.id, type, key, to: CITY, body: {}, from: [] });

interface World {
  online: boolean;
  me: { did: string; pub: string } | undefined;
  submitted: string[];
  kept: Held[];
  log: string[];
  cityLink: { did: string; key: string } | undefined;
  said: boolean;
  verified: HeldRecord[];
  own: "none" | "unsent" | "sent";
  preview: Preview | undefined;
  names: Map<string, string>;
  name: string | undefined;
  roster: { member: boolean; roles: Role[] } | undefined;
  resident: boolean;
  roles: Role[];
  given: Role[];
  asked: Standing["asked"];
  joinFails: boolean;
  carry: () => Carried;
  table: Table | undefined;
  timers: (() => void)[];
  clock: number;
  onSubmit?: () => void;
  progress?: [number, number][];
  unsent?: number;
}

const preview = (more: Partial<Preview> = {}): Preview => ({
  id: OLD.id,
  name: "阿林",
  member: true,
  roles: ["curator"],
  records: 4,
  waiting: 1,
  office: 0,
  handle: { name: "lin", id: "c".repeat(64), at: 7 },
  link: { state: "none" },
  ...more,
});

function noHandle(): Preview {
  const { handle: _, ...rest } = preview();
  return rest;
}

function world(more: Partial<World> = {}): World {
  let carries = 0;
  return {
    online: true,
    me: undefined,
    submitted: [],
    kept: [],
    log: [],
    cityLink: undefined,
    said: true,
    verified: [],
    own: "none",
    preview: preview(),
    names: new Map([["lin", STAND_IN]]),
    name: undefined,
    roster: { member: true, roles: ["curator"] },
    resident: false,
    roles: [],
    given: [],
    asked: "no",
    joinFails: false,
    carry: () => ({
      written: carries++ === 0 ? 3 : 0,
      same: carries === 1 ? 0 : 3,
      plan: {
        done: [conv("notice/post", "a"), conv("ev/event", "b"), conv("arc/item", "c"), conv("garden/name", "lin")],
        waiting: [{ author: OLD.id, type: "ev/join", from: [], needs: ["d".repeat(64)] }],
      },
      forOffice: [],
    }),
    table: undefined,
    timers: [],
    clock: 0,
    ...more,
  };
}

function depsOf(w: World, olds: readonly OldEntry[] = []): ModelDeps {
  const mine = (): { did: string; pub: string } => w.me as { did: string; pub: string };
  return {
    city: CITY,
    async submit(did) {
      if (!w.online) throw offline();
      w.log.push("submit");
      w.submitted.push(did);
      w.onSubmit?.();
    },
    isCurrentKey: async () => true,
    async keep(held) {
      w.log.push("keep");
      w.kept.push(held);
      w.me = { did: held.did, pub: secretKeySigner(held.secret).pub };
    },
    me: () => w.me,
    olds: async () => olds,
    readOld: async () => [],
    table: {
      load: async () => (w.table === undefined ? undefined : (JSON.parse(JSON.stringify(w.table)) as Table)),
      async save(table) {
        w.table = table;
      },
    },
    online: () => w.online,
    later(fn) {
      w.timers.push(fn);
      return () => {
        w.timers = w.timers.filter((t) => t !== fn);
      };
    },
    now: () => ++w.clock,
    upgrade: {
      async find() {
        w.log.push("find");
        if (!w.online) return { verified: w.verified, reached: false, claims: [] };
        return { verified: w.verified, reached: true, claims: [], ...(w.cityLink ? { linked: w.cityLink } : {}) };
      },
      async link() {
        if (w.own !== "none") return false;
        if (w.online && w.cityLink && w.cityLink.did !== mine().did) throw new RecordError("deny", "linked to another DID");
        w.log.push("link");
        w.own = w.online ? "sent" : "unsent";
        if (w.online) w.cityLink ??= { did: mine().did, key: mine().pub };
        return true;
      },
      ownLink: async () => w.own,
      ownLinks: async () => (w.own === "none" ? [] : [OLD.id]),
      linkStatus: async (): Promise<LinkAnswer | undefined> =>
        !w.online ? undefined : w.cityLink ? { state: "linked", ...w.cityLink } : { state: "none" },
      preview: async () => (w.online ? w.preview : undefined),
      standing: async () => ({
        loaded: true,
        ...(w.roster ? { roster: w.roster } : {}),
        resident: w.resident,
        roles: w.resident ? w.roles : [],
        given: w.given,
        asked: w.resident ? "no" : w.asked,
      }),
      async join() {
        if (!w.online || w.joinFails) throw offline();
        if (w.resident) return "resident";
        if (w.asked !== "no") return w.asked;
        w.log.push("join");
        w.asked = "waiting";
        return "signed";
      },
      nameOf: async () => w.name,
      async holderOf(name) {
        if (!w.online) throw offline();
        const holder = w.names.get(name);
        return holder === STAND_IN && w.said && w.cityLink ? w.cityLink.did : holder;
      },
      async takeName(name) {
        if (!w.online) throw offline();
        const holder = w.names.get(name);
        const theirs = holder === undefined || holder === mine().did || (holder === STAND_IN && w.said && w.cityLink?.did === mine().did);
        if (!theirs) throw new RecordError("deny", `${name} is taken`);
        w.log.push(`name ${name}`);
        w.names.set(name, mine().did);
        w.name = name;
        return true;
      },
      fromHost: async () => [],
      async carryOver(_old, _lines, progress) {
        w.log.push("carry");
        for (const [a, b] of w.progress ?? []) progress?.(a, b);
        return w.carry();
      },
      ...(w.unsent === undefined ? {} : { unsent: () => w.unsent as number }),
    },
  };
}

function admit(w: World, model: UpgradeModel): void {
  w.resident = true;
  w.roles = [...(w.roster?.roles ?? [])];
  w.given = [...(w.roster?.roles ?? [])];
  model.wake("city");
}

const idle = (model: UpgradeModel): Promise<void> => vi.waitFor(() => expect(model.getSnapshot().busy).toBe(false));
async function tick(w: World, model: UpgradeModel): Promise<void> {
  for (const fn of w.timers.splice(0)) fn();
  await idle(model);
}
const states = (model: UpgradeModel): string[] => model.getSnapshot().steps.map((s) => `${s.id} ${s.state}`);
const count = (w: World, what: string): number => w.log.filter((x) => x === what || x.startsWith(`${what} `)).length;

test("the steps in their order: identity, name, standing, records; each done by itself as the city answers", async () => {
  const w = world({ said: false });
  const model = upgradeModel(depsOf(w));
  expect(model.getSnapshot()).toEqual({ old: undefined, outcome: undefined, busy: false, steps: [] });

  await model.begin(OLD);
  const first = model.getSnapshot();
  expect(first.old).toEqual({ id: OLD.id, name: "阿林" });
  expect(first.outcome).toBe("new");
  expect(first.steps.map((s) => s.id)).toEqual(["identity", "name", "standing", "records"]);
  expect(stepOf(first, "identity")).toMatchObject({ state: "done", detail: { did: w.me?.did, made: true, link: "linked" } });
  expect(w.submitted).toEqual([w.me?.did]);
  expect(w.kept[0]?.rotation?.curve).toBe("p256");
  expect(stepOf(first, "name")).toMatchObject({ state: "waiting", detail: { old: "lin", why: "link" } });
  expect(w.timers).toHaveLength(1);
  expect(stepOf(first, "standing")).toMatchObject({
    state: "waiting",
    detail: { member: true, expected: ["curator"], resident: false, asked: true },
  });
  expect(stepOf(first, "records")).toMatchObject({ state: "done", detail: { written: 3, total: 4, waiting: 1, last: 3 } });
  expect(w.log).toEqual(["find", "submit", "keep", "link", "join", "carry"]);

  w.said = true;
  await tick(w, model);
  expect(stepOf(model.getSnapshot(), "name")).toMatchObject({ state: "done", detail: { name: "lin", old: "lin" } });
  expect(w.names.get("lin")).toBe(w.me?.did);
  admit(w, model);
  await idle(model);
  expect(stepOf(model.getSnapshot(), "standing")).toMatchObject({
    state: "done",
    detail: { resident: true, roles: ["curator"], given: ["curator"] },
  });
  expect(states(model)).toEqual(["identity done", "name done", "standing done", "records done"]);
  expect(w.timers).toEqual([]);
  expect(outcomeOf(model.getSnapshot())).toEqual({
    state: "done",
    did: w.me?.did,
    made: true,
    carried: { written: 3, same: 0, waiting: 1 },
  });
  expect(JSON.stringify(w.table)).not.toContain("seed");
  expect(Object.keys(w.table ?? {}).sort()).toEqual(["carried", "city", "did", "made", "old", "outcome", "preview", "steps", "v"]);
});

test("the snapshot is the same object until something changes, and listeners hear each change", async () => {
  const w = world();
  const model = upgradeModel(depsOf(w));
  const empty = model.getSnapshot();
  expect(model.getSnapshot()).toBe(empty);
  let heard = 0;
  const off = model.subscribe(() => heard++);
  await model.begin(OLD);
  const after = model.getSnapshot();
  expect(after).not.toBe(empty);
  expect(model.getSnapshot()).toBe(after);
  expect(heard).toBeGreaterThan(3);
  off();
  const before = heard;
  admit(w, model);
  await idle(model);
  expect(heard).toBe(before);
  expect(model.getSnapshot()).not.toBe(after);
});

test("running twice changes nothing: no second identity, link, name or join, and the steps stand as they stood", async () => {
  const w = world();
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  admit(w, model);
  await idle(model);
  const before = model.getSnapshot();
  expect(states(model)).toEqual(["identity done", "name done", "standing done", "records done"]);
  const calls = (): number[] => ["find", "submit", "keep", "link", "name", "join"].map((x) => count(w, x));
  const once = calls();
  expect(once).toEqual([1, 1, 1, 1, 1, 1]);

  await model.resume();
  await model.begin(OLD);
  await model.resume();
  expect(calls()).toEqual(once);
  expect(w.submitted).toHaveLength(1);
  const after = model.getSnapshot();
  expect(after.outcome).toBe("new");
  for (const id of ["identity", "name", "standing"] as const) expect(stepOf(after, id)).toEqual(stepOf(before, id));
  expect(stepOf(after, "records")).toMatchObject({ state: "done", detail: { written: 3, total: 4, waiting: 1, last: 0 } });
  const log = w.log.length;
  model.wake("city");
  model.wake("link");
  await idle(model);
  expect(w.log).toHaveLength(log);
});

test("with no way to the city nothing is made; when it is back the steps go on by themselves", async () => {
  const w = world({ online: false });
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  expect(model.getSnapshot().outcome).toBe("wait");
  expect(states(model)).toEqual(["identity offline", "name waiting", "standing waiting", "records waiting"]);
  expect(stepOf(model.getSnapshot(), "identity")?.detail).toEqual({ why: "offline" });
  expect(w.me).toBeUndefined();
  expect(w.submitted).toEqual([]);
  expect(outcomeOf(model.getSnapshot())).toEqual({ state: "wait", why: "offline" });

  w.online = true;
  model.wake("link");
  await idle(model);
  expect(model.getSnapshot().outcome).toBe("new");
  expect(states(model)).toEqual(["identity done", "name done", "standing waiting", "records done"]);
  expect(w.submitted).toHaveLength(1);
});

test("a step that needs the city waits offline while the rest goes on, and is done when the link is up", async () => {
  const w = world({ joinFails: true });
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  expect(states(model)).toEqual(["identity done", "name done", "standing offline", "records done"]);
  expect(count(w, "join")).toBe(0);
  w.joinFails = false;
  model.wake("link");
  await idle(model);
  expect(stepOf(model.getSnapshot(), "standing")).toMatchObject({ state: "waiting", detail: { asked: true } });
  expect(count(w, "join")).toBe(1);

  const late = world();
  const second = upgradeModel(depsOf(late));
  late.onSubmit = () => {
    late.online = false;
  };
  await second.begin(OLD);
  expect(stepOf(second.getSnapshot(), "identity")).toMatchObject({ state: "done", detail: { made: true, link: "unsent" } });
  expect(states(second)).toEqual(["identity done", "name offline", "standing offline", "records offline"]);
  late.online = true;
  late.own = "sent";
  late.cityLink = { did: late.me?.did as string, key: late.me?.pub as string };
  second.wake("link");
  await idle(second);
  expect(stepOf(second.getSnapshot(), "identity")?.detail.link).toBe("linked");
  expect(states(second)).toEqual(["identity done", "name done", "standing waiting", "records done"]);
});

test("a reload goes on from the table kept on the device", async () => {
  const w = world({ joinFails: true });
  const first = upgradeModel(depsOf(w));
  await first.begin(OLD);
  expect(states(first)).toEqual(["identity done", "name done", "standing offline", "records done"]);
  first.stop();
  const kept = w.table as Table;
  w.table = {
    ...kept,
    steps: { ...kept.steps, records: { ...(kept.steps.records as NonNullable<Table["steps"]["records"]>), state: "running" } },
  };

  w.joinFails = false;
  const second = upgradeModel(depsOf(w));
  await vi.waitFor(() => expect(second.getSnapshot().steps).toHaveLength(4));
  expect(second.getSnapshot().old).toEqual({ id: OLD.id, name: "阿林" });
  expect(states(second)).toEqual(["identity done", "name done", "standing offline", "records waiting"]);
  await second.resume();
  expect(states(second)).toEqual(["identity done", "name done", "standing waiting", "records done"]);
  expect(stepOf(second.getSnapshot(), "identity")).toEqual(stepOf(first.getSnapshot(), "identity"));
  expect(["find", "submit", "keep", "link", "name", "join"].map((x) => count(w, x))).toEqual([1, 1, 1, 1, 1, 1]);
});

test("a table that waited for the city goes on from V0.2's keyring; one begun with a recovery key waits for the key again", async () => {
  const w = world({ online: false });
  const first = upgradeModel(depsOf(w, [OLD]));
  await first.begin(OLD);
  first.stop();
  w.online = true;
  const again = upgradeModel(depsOf(w, [OLD]));
  await again.resume();
  expect(again.getSnapshot().outcome).toBe("new");
  expect(stepOf(again.getSnapshot(), "identity")?.state).toBe("done");

  const v = world({ online: false });
  const typed = upgradeModel(depsOf(v));
  await typed.begin(OLD);
  typed.stop();
  expect(JSON.stringify(v.table)).not.toContain("seed");
  v.online = true;
  const reloaded = upgradeModel(depsOf(v));
  await reloaded.resume();
  expect(stepOf(reloaded.getSnapshot(), "identity")).toMatchObject({ state: "waiting", detail: { why: "old-key" } });
  expect(v.submitted).toEqual([]);
  await reloaded.begin(OLD);
  expect(stepOf(reloaded.getSnapshot(), "identity")).toMatchObject({ state: "done", detail: { made: true } });
});

test("an old identity the city links to another key's DID is taken: nothing is made, nothing is kept", async () => {
  const w = world({ cityLink: { did: "did:zu:theirs", key: "z6MkOtherKey" } });
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  expect(model.getSnapshot().outcome).toBe("taken");
  expect(stepOf(model.getSnapshot(), "identity")).toMatchObject({ state: "failed", detail: { did: "did:zu:theirs", why: "other-key" } });
  expect(states(model)).toEqual(["identity failed", "name waiting", "standing waiting", "records waiting"]);
  expect(w.log).toEqual(["find"]);
  expect(w.me).toBeUndefined();
  expect(outcomeOf(model.getSnapshot())).toEqual({ state: "taken", did: "did:zu:theirs" });

  const race = world();
  race.onSubmit = () => {
    race.cityLink = { did: "did:zu:first", key: "z6MkOtherKey" };
  };
  const late = upgradeModel(depsOf(race));
  await late.begin(OLD);
  expect(late.getSnapshot().outcome).toBe("taken");
  expect(stepOf(late.getSnapshot(), "identity")).toMatchObject({ state: "failed", detail: { did: "did:zu:first", why: "other-key" } });
  expect(race.own).toBe("none");
  expect(count(race, "join") + count(race, "name") + count(race, "carry")).toBe(0);
});

test("the old short name turned down while the city is still saying who continues its owner is asked for again, not lost", async () => {
  const w = world({ said: false });
  const deps = depsOf(w);
  let asked = 0;
  const upgrade = deps.upgrade;
  const model = upgradeModel({
    ...deps,
    upgrade: {
      ...upgrade,
      holderOf: async (name) => (asked++ === 0 && w.cityLink ? w.cityLink.did : upgrade.holderOf(name)),
    },
  });
  await model.begin(OLD);
  expect(count(w, "name")).toBe(0);
  expect(stepOf(model.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { old: "lin", why: "link" } });

  w.said = true;
  admit(w, model);
  await idle(model);
  expect(stepOf(model.getSnapshot(), "name")).toMatchObject({ state: "done", detail: { name: "lin", old: "lin" } });
  expect(w.names.get("lin")).toBe(w.me?.did);
  expect(outcomeOf(model.getSnapshot())).not.toMatchObject({ needsName: true });
});

test("the old short name: carried when it is free, lost when someone took it, and none for someone who had none", async () => {
  const lost = world({ names: new Map([["lin", "did:zu:someone"]]) });
  const a = upgradeModel(depsOf(lost));
  await a.begin(OLD);
  expect(stepOf(a.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { old: "lin", why: "taken" } });
  expect(count(lost, "name")).toBe(0);
  expect(outcomeOf(a.getSnapshot())).toMatchObject({ state: "done", needsName: true });
  await a.resume();
  expect(count(lost, "name")).toBe(0);

  const none = world({ preview: noHandle(), names: new Map([["held", "did:zu:someone"]]) });
  const b = upgradeModel(depsOf(none));
  await b.begin(OLD);
  expect(stepOf(b.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { why: "none" } });
  expect(await b.checkName("x")).toBe("bad");
  expect(await b.checkName("Held")).toBe("taken");
  expect(await b.checkName(" Lin-2 ")).toBe("free");
  none.online = false;
  expect(await b.checkName("lin-2")).toBe("unknown");
  none.online = true;
  const seenRunning: (string | undefined)[] = [];
  const off = b.subscribe(() => {
    const s = stepOf(b.getSnapshot(), "name");
    if (s?.state === "running") seenRunning.push(s.detail.why);
  });
  await expect(b.setName("x")).rejects.toThrow("2 to 32 characters: lowercase letters, numbers and hyphens");
  await expect(b.setName("Held")).rejects.toThrow("This handle is taken. Choose another one.");
  expect(seenRunning).toEqual(["none"]);
  expect(stepOf(b.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { why: "taken", tried: "held" } });
  await b.setName(" Lin-2 ");
  off();
  expect(seenRunning).toEqual(["none", "taken"]);
  expect(stepOf(b.getSnapshot(), "name")).toMatchObject({ state: "done", detail: { name: "lin-2" } });
  expect(none.names.get("lin-2")).toBe(none.me?.did);
  await expect(b.setName("lin-3")).rejects.toThrow("You already have a handle.");
  expect(outcomeOf(b.getSnapshot())).not.toHaveProperty("needsName");
});

test("a name given with no way to the city is kept on the device and taken when the city is back", async () => {
  const w = world({ preview: noHandle() });
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  w.online = false;
  await model.setName("lin-4");
  expect(stepOf(model.getSnapshot(), "name")).toMatchObject({ state: "offline", detail: { name: "lin-4" } });
  expect(w.table?.given).toBe("lin-4");
  expect(w.name).toBeUndefined();
  await expect(upgradeModel(depsOf(world())).setName("lin-5")).rejects.toThrow("isn’t ready yet");

  w.online = true;
  model.wake("link");
  await idle(model);
  expect(stepOf(model.getSnapshot(), "name")).toMatchObject({ state: "done", detail: { name: "lin-4" } });
  expect(w.table?.given).toBeUndefined();
});

test("Social Layer grants are a step of their own: they wait for the office and are signed once the city gives it back", async () => {
  let office = false;
  const gated = [conv("sola/auto", "g77"), conv("sola/follow", "g77")];
  const w = world({
    roster: { member: true, roles: ["coordinator"] },
    carry: () => ({
      written: office ? 2 : 1,
      same: office ? 1 : 0,
      plan: { done: [conv("sola/rule", "rule"), ...gated], waiting: [] },
      forOffice: office ? [] : gated,
    }),
  });
  const model = upgradeModel(depsOf(w));
  await model.begin(OLD);
  expect(model.getSnapshot().steps.map((s) => s.id)).toEqual(["identity", "name", "standing", "records", "intake"]);
  expect(stepOf(model.getSnapshot(), "records")).toMatchObject({ state: "done", detail: { written: 1, total: 1, waiting: 0 } });
  expect(stepOf(model.getSnapshot(), "intake")).toMatchObject({ state: "waiting", detail: { signed: 0, total: 2 } });

  office = true;
  admit(w, model);
  await idle(model);
  expect(stepOf(model.getSnapshot(), "standing")).toMatchObject({ state: "done", detail: { roles: ["coordinator"] } });
  expect(stepOf(model.getSnapshot(), "intake")).toMatchObject({ state: "done", detail: { signed: 2, total: 2 } });
  expect(outcomeOf(model.getSnapshot())).toMatchObject({ carried: { written: 2, same: 1, waiting: 0 } });
});

test("someone V0.2's roster does not list, someone who left, and a link the city refused are not entered by themselves", async () => {
  const visitor = world({ roster: { member: false, roles: [] } });
  const a = upgradeModel(depsOf(visitor));
  await a.begin(OLD);
  expect(stepOf(a.getSnapshot(), "standing")).toMatchObject({ state: "done", detail: { member: false, resident: false } });
  expect(count(visitor, "join")).toBe(0);

  const left = world({ asked: "left" });
  const b = upgradeModel(depsOf(left));
  await b.begin(OLD);
  expect(stepOf(b.getSnapshot(), "standing")).toMatchObject({ state: "done", detail: { left: true } });
  expect(count(left, "join")).toBe(0);

  const refused = world();
  const deps = depsOf(refused);
  const c = upgradeModel({
    ...deps,
    upgrade: { ...deps.upgrade, linkStatus: async () => ({ state: "refused", code: "key-not-current" }) as const },
  });
  await c.begin(OLD);
  expect(stepOf(c.getSnapshot(), "identity")).toMatchObject({ state: "done", detail: { link: "refused", code: "key-not-current" } });
  expect(stepOf(c.getSnapshot(), "standing")).toMatchObject({ state: "failed", detail: { refused: "key-not-current" } });
  expect(count(refused, "join")).toBe(0);
  expect(stepOf(c.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { old: "lin", why: "taken" } });
  expect(count(refused, "name")).toBe(0);
  expect(refused.timers).toEqual([]);
});

test("a device that holds another person's identity does not begin; one whose person upgraded before gets its table from its link", async () => {
  const other = world({ me: { did: "did:zu:other", pub: "z6MkSomeoneElse" } });
  const a = upgradeModel(depsOf(other));
  await expect(a.begin(OLD)).rejects.toThrow("already has another identity");
  expect(a.getSnapshot().steps).toEqual([]);
  expect(other.log).toEqual([]);

  const me = { did: "did:zu:mine", pub: "z6MkMine" };
  const before = world({ me, own: "sent", cityLink: { did: me.did, key: me.pub } });
  const b = upgradeModel(depsOf(before));
  await b.resume();
  expect(b.getSnapshot().old).toEqual({ id: OLD.id, name: "阿林" });
  expect(b.getSnapshot().outcome).toBe("same");
  expect(stepOf(b.getSnapshot(), "identity")).toMatchObject({ state: "done", detail: { did: me.did, made: false, link: "linked" } });
  expect(states(b)).toEqual(["identity done", "name done", "standing waiting", "records done"]);
  expect(before.log).toEqual(["name lin", "join", "carry"]);

  const visitor = world();
  const c = upgradeModel(depsOf(visitor));
  await c.resume();
  expect(c.getSnapshot().steps).toEqual([]);
  expect(visitor.log).toEqual([]);
  expect(await c.preview(OLD.id)).toMatchObject({ name: "阿林", member: true, roles: ["curator"], records: 4, handle: { name: "lin" } });

  const gone = world();
  const d = upgradeModel(depsOf(gone));
  await d.begin(OLD);
  d.stop();
  gone.me = undefined;
  gone.own = "none";
  const e = upgradeModel(depsOf(gone));
  await e.resume();
  expect(e.getSnapshot().steps).toEqual([]);
  expect(gone.table).toBeUndefined();

  const waited = world({ online: false });
  const f = upgradeModel(depsOf(waited, [OLD]));
  await f.begin(OLD);
  f.stop();
  expect(waited.table?.outcome).toBe("wait");
  waited.online = true;
  waited.me = { did: "did:zu:new", pub: "z6MkANewKey" };
  const g = upgradeModel(depsOf(waited, [OLD]));
  await g.resume();
  expect(g.getSnapshot().steps).toEqual([]);
  expect(waited.table).toBeUndefined();
  expect(waited.submitted).toEqual([]);
});

test("the key of an old identity is asked of whoever holds it, never of the table", async () => {
  const typed: OldIdentity = { id: OLD.id, privateKey: OLD.privateKey };
  const w = world();
  const model = upgradeModel(depsOf(w));
  await model.begin(typed);
  expect(model.getSnapshot().old).toEqual({ id: OLD.id, name: "阿林" });
  expect(stepOf(model.getSnapshot(), "identity")?.state).toBe("done");
});

test("while the PLC directory has the new did:zu's genesis, the identity step says it is registering; after, it does not", async () => {
  const w = world({ said: false });
  const model = upgradeModel(depsOf(w));
  const during: unknown[] = [];
  w.onSubmit = () => during.push(stepOf(model.getSnapshot(), "identity"));
  await model.begin(OLD);
  expect(during).toEqual([expect.objectContaining({ state: "running", detail: { registering: true } })]);
  expect(stepOf(model.getSnapshot(), "identity")?.detail.registering).toBeUndefined();
});

test("the records step counts up as they are signed, then says how many the city has kept until it has them all", async () => {
  const w = world({
    progress: [
      [0, 3],
      [2, 3],
    ],
    unsent: 3,
  });
  const model = upgradeModel(depsOf(w));
  const seen: string[] = [];
  model.subscribe(() => {
    const step = stepOf(model.getSnapshot(), "records");
    if (step) seen.push(`${step.state} ${step.detail.written}/${step.detail.total} ${step.detail.sending ?? "-"}`);
  });
  await model.begin(OLD);
  expect(seen).toContain("running 0/4 -");
  expect(seen).toContain("running 2/4 -");
  expect(stepOf(model.getSnapshot(), "records")).toMatchObject({ state: "done", detail: { written: 3, sending: 3 } });
  w.unsent = 1;
  await tick(w, model);
  expect(stepOf(model.getSnapshot(), "records")?.detail).toMatchObject({ sending: 1 });
  w.unsent = 0;
  await tick(w, model);
  expect(stepOf(model.getSnapshot(), "records")?.detail).toMatchObject({ sending: 0 });
  expect(w.timers.length).toBeLessThanOrEqual(1);
});

function countingUnsent(w: World): { readonly deps: ModelDeps; readonly asked: () => number } {
  const deps = depsOf(w);
  let asked = 0;
  return {
    deps: {
      ...deps,
      upgrade: {
        ...deps.upgrade,
        unsent: () => {
          asked++;
          return w.unsent ?? 0;
        },
      },
    },
    asked: () => asked,
  };
}

test("stopped while it still counts what the city has kept, the model looks no more: its row's services are gone", async () => {
  const w = world({ unsent: 3 });
  const { deps, asked } = countingUnsent(w);
  const model = upgradeModel(deps);
  await model.begin(OLD);
  expect(stepOf(model.getSnapshot(), "records")?.detail).toMatchObject({ sending: 3 });
  const before = asked();
  model.stop();
  expect(w.timers).toEqual([]);
  for (const fn of w.timers.splice(0)) fn();
  expect(asked()).toBe(before);
});

test("stopped while a pass still signs the records, they are not counted after: nothing reads the row once it is gone", async () => {
  const w = world({ unsent: 3 });
  const { deps, asked } = countingUnsent(w);
  let reached!: () => void;
  const signing = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = upgradeModel({
    ...deps,
    upgrade: {
      ...deps.upgrade,
      async carryOver(old, lines, progress) {
        reached();
        await gate;
        return deps.upgrade.carryOver(old, lines, progress);
      },
    },
  });
  const begun = model.begin(OLD).catch(() => {});
  await signing;
  model.stop();
  release();
  await begun;
  await idle(model);
  expect(asked()).toBe(0);
  expect(w.timers).toEqual([]);
});

test("once everything is carried over, a start or the link coming back reads V0.2's records no more", async () => {
  const w = world({
    carry: () => ({
      written: 3,
      same: 0,
      plan: { done: [conv("notice/post", "a"), conv("ev/event", "b"), conv("arc/item", "c")], waiting: [] },
      forOffice: [],
    }),
  });
  const reads = (): ModelDeps => ({
    ...depsOf(w),
    readOld: async () => {
      w.log.push("readOld");
      return [];
    },
  });
  const first = upgradeModel(reads());
  await first.begin(OLD);
  admit(w, first);
  await idle(first);
  expect(stepOf(first.getSnapshot(), "records")).toMatchObject({ state: "done", detail: { waiting: 0 } });
  expect([count(w, "carry"), count(w, "readOld")]).toEqual([1, 1]);
  first.stop();

  const second = upgradeModel(reads());
  await second.resume();
  second.wake("link");
  await idle(second);
  expect([count(w, "carry"), count(w, "readOld")]).toEqual([1, 1]);
  expect(states(second)).toContain("records done");
  second.stop();
});

test("records that wait for others are carried again only once a while has passed since the last carry", async () => {
  const w = world();
  const first = upgradeModel({ ...depsOf(w), recarryMs: 1_000_000 });
  await first.begin(OLD);
  expect(stepOf(first.getSnapshot(), "records")).toMatchObject({ state: "done", detail: { waiting: 1 } });
  expect(count(w, "carry")).toBe(1);
  first.stop();
  const second = upgradeModel({ ...depsOf(w), recarryMs: 1_000_000 });
  await second.resume();
  expect(count(w, "carry")).toBe(1);
  second.stop();
  w.clock += 2_000_000;
  const third = upgradeModel({ ...depsOf(w), recarryMs: 1_000_000 });
  await third.resume();
  expect(count(w, "carry")).toBe(2);
  third.stop();
});

test("records signed with no way to the city are carried again when the link comes back, however recently", async () => {
  const w = world();
  const first = upgradeModel({ ...depsOf(w), recarryMs: 1_000_000 });
  await first.begin(OLD);
  first.stop();
  const kept = w.table as Table;
  w.table = {
    ...kept,
    steps: { ...kept.steps, records: { ...(kept.steps.records as NonNullable<Table["steps"]["records"]>), state: "offline" } },
  };
  w.online = false;
  const second = upgradeModel({ ...depsOf(w), recarryMs: 1_000_000 });
  await second.resume();
  expect(stepOf(second.getSnapshot(), "records")?.state).toBe("offline");
  const before = count(w, "carry");
  w.online = true;
  second.wake("link");
  await idle(second);
  expect(count(w, "carry")).toBe(before + 1);
  expect(stepOf(second.getSnapshot(), "records")?.state).toBe("done");
  second.stop();
});
