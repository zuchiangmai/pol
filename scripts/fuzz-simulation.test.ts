import { allUnit, EMPTY_PATHS, entriesOf, keyedUnit, latest, type Paths, retractPath } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { bodyCid, Cid, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import * as fc from "fast-check";
import { describe, expect, test } from "vitest";
import * as bulletinApp from "../market/bulletin/src/index.ts";
import type { BulletinModel } from "../market/bulletin/src/model.ts";
import { start } from "../packages/app-kit/src/testing.ts";
import { inspectWorkshopApp } from "./browse.ts";

const CITY = "did:zu:city";
const ACTORS = [
  { did: "did:zu:coord-a", seed: 11, coordinator: true },
  { did: "did:zu:coord-b", seed: 22, coordinator: true },
  { did: "did:zu:res-c", seed: 33, coordinator: false },
] as const;

function deterministicSecretKey(seedByte: number): Uint8Array {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = (seedByte * 31 + i * 17 + 7) & 0xff;
  return bytes;
}

const SIGNERS = new Map(ACTORS.map((a) => [a.did, secretKeySigner(deterministicSecretKey(a.seed))]));

interface RawEventSpec {
  readonly actorIdx: number;
  readonly key: string;
  readonly at: number;
  readonly tombstone: boolean;
  readonly text: string;
}

async function buildHeldRecord(spec: RawEventSpec): Promise<HeldRecord> {
  const actor = ACTORS[spec.actorIdx % ACTORS.length] ?? ACTORS[0];
  const signer = SIGNERS.get(actor.did);
  if (!signer) throw new Error("missing signer");
  if (spec.tombstone) {
    const header = await signRecord(
      {
        by: actor.did,
        to: CITY,
        type: "sim/item",
        key: spec.key,
        at: spec.at,
        body: null,
      },
      signer,
    );
    return { cid: recordCid(header), header, body: undefined };
  }
  const body = { text: spec.text };
  const header = await signRecord(
    {
      by: actor.did,
      to: CITY,
      type: "sim/item",
      key: spec.key,
      at: spec.at,
      body: bodyCid(body),
    },
    signer,
  );
  return { cid: recordCid(header), header, body };
}

describe("property-based causal record folding & incremental retraction (fast-check)", () => {
  const rawSpecArb: fc.Arbitrary<RawEventSpec> = fc.record({
    actorIdx: fc.integer({ min: 0, max: ACTORS.length - 1 }),
    key: fc.constantFrom("k1", "k2", "k3", "k4"),
    at: fc.constantFrom(1_000, 1_000, 2_000, 3_000),
    tombstone: fc.boolean(),
    text: fc.constantFrom("alpha", "beta", "gamma", "delta"),
  });

  test("keyedUnit, allUnit, latest, and retractPath are order-invariant, idempotent, and tombstone-final under arbitrary permutations and timestamp ties", async () => {
    const decodeText = (rec: HeldRecord): string | undefined => (typeof rec.body?.text === "string" ? rec.body.text : undefined);

    const unit = keyedUnit<string, readonly { path: string; cid: string; text: string }[]>({
      key: "sim.items",
      reads: [{ to: CITY, type: "sim/item" }],
      decode: decodeText,
      view: (paths) =>
        entriesOf(paths)
          .map((e) => ({ path: `${e.by}/${e.key}`, cid: e.cid, text: e.value }))
          .sort((a, b) => a.path.localeCompare(b.path)),
    });
    const historyUnit = allUnit("sim.history", [{ to: CITY, type: "sim/item" }]);

    await fc.assert(
      fc.asyncProperty(
        fc.array(rawSpecArb, { minLength: 1, maxLength: 18 }),
        fc.infiniteStream(fc.double({ min: 0, max: 1, noNaN: true })),
        async (specs, rng) => {
          const records: HeldRecord[] = [];
          for (const s of specs) records.push(await buildHeldRecord(s));

          const shuffled = [...records];
          for (let i = shuffled.length - 1; i > 0; i--) {
            const nextStep = rng.next();
            const r = typeof nextStep.value === "number" ? nextStep.value : 0;
            const j = Math.floor(r * (i + 1));
            const tmp = shuffled[i];
            const other = shuffled[j];
            if (tmp && other) {
              shuffled[i] = other;
              shuffled[j] = tmp;
            }
          }

          let s1 = unit.init();
          let p1: Paths<string> = EMPTY_PATHS;
          let h1 = historyUnit.init();
          for (const rec of records) {
            s1 = unit.apply(s1, rec);
            p1 = latest(p1, rec, decodeText);
            h1 = historyUnit.apply(h1, rec);
          }

          let s2 = unit.init();
          let p2: Paths<string> = EMPTY_PATHS;
          let h2 = historyUnit.init();
          for (const rec of shuffled) {
            s2 = unit.apply(s2, rec);
            p2 = latest(p2, rec, decodeText);
            h2 = historyUnit.apply(h2, rec);
          }

          expect(
            entriesOf(p2)
              .map((e) => e.cid)
              .sort(),
          ).toEqual(
            entriesOf(p1)
              .map((e) => e.cid)
              .sort(),
          );
          expect(historyUnit.view(h2).map((r) => r.cid.toString())).toEqual(historyUnit.view(h1).map((r) => r.cid.toString()));

          for (const rec of records.slice(0, 4)) {
            const afterDup = unit.apply(s2, rec);
            expect(afterDup).toBe(s2);
          }

          expect(unit.view(s2)).toEqual(unit.view(s1));

          const firstRec = records[0];
          if (firstRec) {
            const targetPath = {
              by: firstRec.header.by,
              type: firstRec.header.type,
              key: firstRec.header.key,
            };
            let retracted = retractPath(p1, targetPath);
            for (const rec of records) {
              if (rec.header.by === targetPath.by && rec.header.type === targetPath.type && rec.header.key === targetPath.key) {
                retracted = latest(retracted, rec, decodeText);
              }
            }
            expect(unit.view(retracted)).toEqual(unit.view(s1));
          }

          for (const entry of s1.values()) {
            expect(Cid.parse(entry.cid).equals(entry.rawCid)).toBe(true);
            if (entry.value === undefined) {
              const alive = unit.view(s1).find((v) => v.path === `${entry.by}/${entry.key}`);
              expect(alive).toBeUndefined();
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});

interface RefNotice {
  readonly by: string;
  readonly text: string;
  pending: boolean;
}

interface SyncModelState {
  actorDid: string;
  isCoordinator: boolean;
  online: boolean;
  notices: Map<string, RefNotice>;
}

interface RealBulletinSut {
  readonly device: ReturnType<typeof start>;
  readonly model: BulletinModel;
}

class ToggleNetworkCommand implements fc.AsyncCommand<SyncModelState, RealBulletinSut> {
  readonly up: boolean;
  constructor(up: boolean) {
    this.up = up;
  }
  check(): boolean {
    return true;
  }
  async run(m: SyncModelState, r: RealBulletinSut): Promise<void> {
    m.online = this.up;
    r.device.online(this.up);
    await r.device.settle();
    if (this.up) {
      for (const n of m.notices.values()) n.pending = false;
    }
    const board = r.model.sources.board.getSnapshot();
    if (this.up) {
      expect(board.notices.every((n) => n.pending === false)).toBe(true);
    }
  }
  toString(): string {
    return `online(${this.up})`;
  }
}

class SwitchActorCommand implements fc.AsyncCommand<SyncModelState, RealBulletinSut> {
  readonly actorIdx: number;
  constructor(actorIdx: number) {
    this.actorIdx = actorIdx;
  }
  check(): boolean {
    return true;
  }
  async run(m: SyncModelState, r: RealBulletinSut): Promise<void> {
    const actor = ACTORS[this.actorIdx % ACTORS.length] ?? ACTORS[0];
    m.actorDid = actor.did;
    m.isCoordinator = actor.coordinator;
    r.device.as(actor.did, actor.coordinator ? ["coordinator"] : [], true);
    r.device.office(
      "coordinator",
      ACTORS.filter((a) => a.coordinator && a.did !== actor.did).map((a) => a.did),
    );
    await r.device.settle();
    expect(r.model.sources.board.getSnapshot().can).toBe(actor.coordinator);
  }
  toString(): string {
    return `switchActor(${this.actorIdx})`;
  }
}

class PostNoticeCommand implements fc.AsyncCommand<SyncModelState, RealBulletinSut> {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  check(): boolean {
    return true;
  }
  async run(m: SyncModelState, r: RealBulletinSut): Promise<void> {
    r.device.tick(10);
    const trimmed = this.text.trim();
    if (trimmed === "") {
      expect(await r.model.commands.post.run({ text: this.text })).toMatchObject({ ok: false, error: { code: "invalid" } });
      return;
    }
    if (!m.isCoordinator) {
      expect(await r.model.commands.post.run({ text: this.text })).toMatchObject({ ok: false, error: { code: "forbidden" } });
      return;
    }
    const out = await r.model.commands.post.run({ text: this.text });
    await r.device.settle();
    expect(out.ok).toBe(true);
    const snap = r.model.sources.board.getSnapshot();
    const newest = snap.notices[0];
    expect(newest?.body.text).toBe(trimmed);
    expect(newest?.pending).toBe(!m.online);
    if (newest) {
      m.notices.set(newest.id, { by: m.actorDid, text: trimmed, pending: !m.online });
    }
    expect(snap.notices.length).toBe(m.notices.size);
  }
  toString(): string {
    return `post(${JSON.stringify(this.text)})`;
  }
}

class TakeDownCommand implements fc.AsyncCommand<SyncModelState, RealBulletinSut> {
  readonly pickIdx: number;
  constructor(pickIdx: number) {
    this.pickIdx = pickIdx;
  }
  check(): boolean {
    return true;
  }
  async run(m: SyncModelState, r: RealBulletinSut): Promise<void> {
    r.device.tick(10);
    const snapBefore = r.model.sources.board.getSnapshot();
    const target = snapBefore.notices[this.pickIdx % Math.max(1, snapBefore.notices.length)];
    const targetId = target?.id ?? "nonexistent-id";
    const expected = m.notices.get(targetId);
    const history = () => r.device.ctx.store.query({ to: CITY, type: "notice/post", all: true });
    const before = await history();
    const out = await r.model.commands.takeDown.run({ id: targetId });
    await r.device.settle();
    const notices = r.model.sources.board.getSnapshot().notices;
    if (!m.isCoordinator || !expected || expected.by !== m.actorDid) {
      const code = m.isCoordinator && !expected ? "not_found" : "forbidden";
      expect(out).toMatchObject({ ok: false, error: { code } });
      expect(notices).toEqual(snapBefore.notices);
      expect(await history()).toEqual(before);
    } else {
      expect(out).toMatchObject({ ok: true, data: { id: targetId, removed: true } });
      m.notices.delete(targetId);
      expect(notices).toEqual(snapBefore.notices.filter((notice) => notice.id !== targetId));
      expect(await history()).toHaveLength(before.length + 1);
    }
    expect(notices).toHaveLength(m.notices.size);
    for (const n of notices) expect(m.notices.get(n.id)).toEqual({ by: n.by, text: n.body.text, pending: n.pending });
  }
  toString(): string {
    return `takeDown(${this.pickIdx})`;
  }
}

describe("model-based offline/online sync & authority state-machine simulation (fast-check asyncModelRun)", () => {
  test("real @pol-market/bulletin preserves offline writes, pending settlement, and role authority across random transitions", async () => {
    const commandArbs = [
      fc.boolean().map((up) => new ToggleNetworkCommand(up)),
      fc.integer({ min: 0, max: ACTORS.length - 1 }).map((idx) => new SwitchActorCommand(idx)),
      fc.constantFrom("Water maintenance at 18:00", "Town hall open", "   ", "Solar grid check").map((t) => new PostNoticeCommand(t)),
      fc.integer({ min: 0, max: 5 }).map((idx) => new TakeDownCommand(idx)),
    ];

    await fc.assert(
      fc.asyncProperty(fc.commands(commandArbs, { maxCommands: 20 }), async (cmds) => {
        const device = start(bulletinApp, {
          me: ACTORS[0].did,
          city: CITY,
          roles: ["coordinator"],
          resident: true,
          offline: true,
          hangHost: true,
        });
        device.office(
          "coordinator",
          ACTORS.filter((a) => a.coordinator && a.did !== ACTORS[0].did).map((a) => a.did),
        );
        for (const a of ACTORS) {
          device.seed(CITY, {
            type: "city/role",
            key: `res-${a.did}`,
            to: CITY,
            body: { who: a.did, kind: "resident", ok: true },
          });
          if (a.coordinator) {
            device.seed(CITY, {
              type: "city/role",
              key: `coord-${a.did}`,
              to: CITY,
              body: { who: a.did, kind: "coordinator", ok: true },
            });
          }
        }
        await device.settle();
        const model = device.model<BulletinModel>("bulletin");
        const state: SyncModelState = {
          actorDid: ACTORS[0].did,
          isCoordinator: true,
          online: false,
          notices: new Map(),
        };
        try {
          await fc.asyncModelRun(() => ({ model: state, real: { device, model } }), cmds);
        } finally {
          device.dispose();
          expect(device.activeUnits()).toBe(0);
          expect(device.allShown()).toHaveLength(0);
        }
      }),
      {
        numRuns: 36,
        examples: [
          [
            [
              new PostNoticeCommand("Water maintenance at 18:00"),
              new SwitchActorCommand(1),
              new TakeDownCommand(0),
              new SwitchActorCommand(0),
              new TakeDownCommand(0),
            ],
          ],
        ],
      },
    );
  });
});

describe("property-based UI fuzzing over mounted dsh/React workshop views", () => {
  test("standalone-capable @pol-market/health mounts non-empty UI offline and disposes with zero leaked units or slots", async () => {
    const repoRoot = new URL("..", import.meta.url).pathname;
    const res = await inspectWorkshopApp({ rootDir: repoRoot, appId: "health", role: "coordinator", offline: true });
    expect(res.snapshot.textPreview.length).toBeGreaterThan(4);
    expect(res.snapshot.elements.length).toBeGreaterThan(0);
    expect(res.leakedUnitsAfterDispose).toBe(0);
    expect(res.leakedSlotsAfterDispose).toBe(0);
  }, 30_000);

  test("random @eN clicks and text fills on offline mounted apps never crash, blank the view, or leak units/slots", async () => {
    const repoRoot = new URL("..", import.meta.url).pathname;
    const actionSeqArb = fc.array(
      fc.record({
        kind: fc.constantFrom<"click" | "fill">("click", "fill"),
        idx: fc.integer({ min: 0, max: 10 }),
        text: fc.constantFrom("Notice A", "09:30", "", "Check-in"),
      }),
      { minLength: 2, maxLength: 6 },
    );

    await fc.assert(
      fc.asyncProperty(fc.constantFrom("bulletin", "clock"), fc.boolean(), actionSeqArb, async (appId, offline, rawActions) => {
        const initial = await inspectWorkshopApp({ rootDir: repoRoot, appId, role: "coordinator", offline });
        expect(initial.snapshot.textPreview.length).toBeGreaterThan(0);
        expect(initial.leakedUnitsAfterDispose).toBe(0);
        expect(initial.leakedSlotsAfterDispose).toBe(0);

        if (initial.snapshot.elements.length > 0) {
          const enabled = initial.snapshot.elements.filter((e) => !e.disabled && !e.element.hasAttribute("data-city-home"));
          const chosen = rawActions[0];
          const firstTarget = enabled[(chosen?.idx ?? 0) % Math.max(1, enabled.length)];
          if (firstTarget && chosen) {
            const step =
              firstTarget.tag === "input" || firstTarget.tag === "textarea"
                ? ({ kind: "fill", ref: firstTarget.ref, value: chosen.text } as const)
                : ({ kind: "click", ref: firstTarget.ref } as const);
            const afterStep = await inspectWorkshopApp({
              rootDir: repoRoot,
              appId,
              role: "coordinator",
              offline,
              steps: [step],
            });
            expect(afterStep.snapshot.textPreview.length).toBeGreaterThan(0);
            expect(afterStep.leakedUnitsAfterDispose).toBe(0);
            expect(afterStep.leakedSlotsAfterDispose).toBe(0);
          }
        }
      }),
      { numRuns: 10 },
    );
  }, 30_000);
});
