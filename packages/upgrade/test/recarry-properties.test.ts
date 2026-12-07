import { type HeldRecord, RecordError } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import fc from "fast-check";
import { expect, test, vi } from "vitest";
import type { Held } from "../src/continuity.ts";
import type { Conversion } from "../src/convert.ts";
import type { Carried } from "../src/device.ts";
import { type LinkAnswer, type ModelDeps, type Preview, type Standing, type Table, type UpgradeModel, upgradeModel } from "../src/model.ts";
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

const idle = (model: UpgradeModel): Promise<void> => vi.waitFor(() => expect(model.getSnapshot().busy).toBe(false), { interval: 1 });
const count = (w: World, what: string): number => w.log.filter((x) => x === what || x.startsWith(`${what} `)).length;

const RECARRY = 1_000;
const settled = (t: Table): boolean =>
  t.steps.identity?.state === "done" &&
  t.steps.identity.detail.link === "linked" &&
  t.steps.name?.state === "done" &&
  t.steps.standing?.state === "done" &&
  t.steps.records?.state === "done" &&
  (t.steps.intake === undefined || t.steps.intake.state === "done");

test("once the records are carried, a start or the link coming back carries them again only while some wait for others and the last carry is at least recarryMs old (fix 03e3b817d)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.boolean(),
      fc.array(fc.oneof(fc.constant("start" as const), fc.constant("link" as const), fc.constantFrom(270, 2_000)), { maxLength: 8 }),
      async (waits, said, ops) => {
        const w = world({
          said,
          carry: () => ({
            written: 0,
            same: 3,
            plan: {
              done: [conv("notice/post", "a"), conv("ev/event", "b"), conv("garden/name", "lin")],
              waiting: waits ? [{ author: OLD.id, type: "ev/join", from: [], needs: ["d".repeat(64)] }] : [],
            },
            forOffice: [],
          }),
        });
        let model = upgradeModel({ ...depsOf(w), recarryMs: RECARRY });
        w.clock = 10 * RECARRY;
        try {
          const begun = w.clock;
          await model.begin(OLD);
          admit(w, model);
          await idle(model);
          let last = (w.table as Table).carried ?? Number.NaN;
          expect(last).toBeGreaterThan(begun);
          expect(last).toBeLessThanOrEqual(w.clock);
          for (const op of ops) {
            if (typeof op === "number") {
              w.clock += op;
              continue;
            }
            const t = w.table as Table;
            expect(t.steps.records?.state).toBe("done");
            const left = waits && w.clock - last >= RECARRY;
            const expected = op === "start" ? left : left && !settled(t);
            const before = count(w, "carry");
            const from = w.clock;
            if (op === "start") {
              model.stop();
              model = upgradeModel({ ...depsOf(w), recarryMs: RECARRY });
              await model.resume();
            } else model.wake("link");
            await idle(model);
            expect(count(w, "carry") - before).toBe(expected ? 1 : 0);
            const carried = (w.table as Table).carried ?? Number.NaN;
            if (expected) {
              expect(carried).toBeGreaterThan(from);
              expect(carried).toBeLessThanOrEqual(w.clock);
              last = carried;
            } else expect(carried).toBe(last);
          }
        } finally {
          model.stop();
        }
      },
    ),
    { numRuns: 150 },
  );
});
