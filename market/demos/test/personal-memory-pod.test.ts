import { boot, type Profile } from "@pol/boot";
import { facade } from "@pol/boot/sandbox";
import { deviceModules, identityOf } from "@pol/device";
import PodService from "@pol/pod";
import { encode, fromHex } from "@pol/zu";
import type { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { type PersonalDesk, personalDesk } from "../src/personal-desk.ts";

const NOWHERE = "http://127.0.0.1:9";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const ALICE_SEED = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b3269197b3269131cae7f60".slice(0, 64));
const alice = identityOf(ALICE, ALICE_SEED);
const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";

async function device(clock: { now: number }) {
  let appCtx!: Context;
  const profile: Profile = {
    name: "test-demos-memory",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: NOWHERE } } },
          { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal", keep: "memory" } } },
          { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: NOWHERE, dev: true, keep: "memory" } } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY, label: "City" } } },
          { op: "insert", row: { id: "pod", name: "@pol/pod", config: { anchor: CITY }, intercept: { keys: { types: ["me/box"] } } } },
          {
            op: "insert",
            row: { id: "@app/demos", name: "test/demos-memory", intercept: { data: { read: ["demos/memory"], write: ["demos/memory"] } } },
          },
        ],
      },
    ],
  };
  const booted = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/pod": async () => PodService,
      "test/demos-memory": async () => ({
        name: "@app/demos",
        inject: ["pod"],
        apply(ctx: Context) {
          appCtx = facade(ctx);
        },
      }),
    },
  });
  booted.ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === alice.signer.pub);
  booted.ctx.keys.load(alice);
  let n = 0;
  const desk = personalDesk({
    pod: appCtx.pod,
    clock: { now: () => clock.now },
    random: { bytes: (size: number) => crypto.getRandomValues(new Uint8Array(size)) },
    city: { source: { getSnapshot: () => ({ me: ALICE, did: CITY }) } },
    "svc.agent": undefined,
  } as unknown as Parameters<typeof personalDesk>[0]);
  await desk.ready();
  const boxes = () => booted.ctx.store.localQuery({ by: ALICE, type: "me/box", all: true });
  return { booted, desk, boxes, tick: () => ++n };
}

type Device = Awaited<ReturnType<typeof device>>;

async function sync(from: Device, to: Device) {
  for (const rec of await from.boxes()) await to.booted.ctx.store.accept(rec.header, rec.body);
}

const texts = (desk: PersonalDesk) => desk.state.getSnapshot().profile.map((entry) => `${entry.id}@${entry.version}:${entry.text}`);

const SECRETS = ["Prefers oolong", "insulin", "Doi Suthep", "乌龙茶", "胰岛素", "素贴山"];

test("personal memory leaves the device only as me/box ciphertext and two devices merge per entry without losing an edit", async () => {
  const clock = { now: 1_800_000_000_000 };
  const a = await device(clock);
  const b = await device(clock);
  try {
    const tea = await a.desk.save({ shelf: "profile", category: "general", text: "Prefers oolong 偏爱乌龙茶" });
    const health = await a.desk.save({ shelf: "profile", category: "personal-sensitive", text: "Takes insulin 胰岛素 at 8am" });
    await a.desk.save({ shelf: "note", category: "events", text: "Doi Suthep run 素贴山 on Sunday" });
    if (!tea.ok || !health.ok) throw new Error("save failed");

    await vi.waitFor(async () => expect((await a.boxes()).length).toBeGreaterThanOrEqual(3));
    const synced = await a.boxes();
    for (const rec of synced) {
      expect(rec.header.type).toBe("me/box");
      expect(rec.body?.box).toBeInstanceOf(Uint8Array);
    }
    const wire = new TextDecoder("utf-8", { fatal: false }).decode(
      new Uint8Array(synced.flatMap((rec) => [...encode({ header: rec.header, body: rec.body ?? null })])),
    );
    expect(SECRETS.filter((secret) => wire.includes(secret))).toEqual([]);
    expect(wire).not.toContain("demos/memory");

    await sync(a, b);
    await vi.waitFor(() => expect(b.desk.state.getSnapshot().profile).toHaveLength(2));
    expect(b.desk.state.getSnapshot().notes.map((note) => note.text)).toEqual(["Doi Suthep run 素贴山 on Sunday"]);

    clock.now += 1_000;
    const walk = await a.desk.save({ shelf: "profile", category: "events", text: "Likes evening walks" });
    clock.now += 1_000;
    await a.desk.save({ id: tea.data.entry.id, shelf: "profile", category: "general", text: "Prefers oolong, no sugar" });
    clock.now += 1_000;
    await b.desk.save({ id: tea.data.entry.id, shelf: "profile", category: "general", text: "Prefers oolong, iced" });
    if (!walk.ok) throw new Error("save failed");

    await sync(a, b);
    await sync(b, a);
    const settled = (desk: PersonalDesk) => {
      const view = desk.state.getSnapshot();
      expect(view.profile.map((entry) => entry.id).sort()).toEqual([tea.data.entry.id, health.data.entry.id, walk.data.entry.id].sort());
      expect(view.conflicts).toHaveLength(1);
    };
    await vi.waitFor(() => settled(a.desk));
    await vi.waitFor(() => settled(b.desk));
    expect(texts(a.desk)).toEqual(texts(b.desk));
    expect(a.desk.state.getSnapshot().conflicts).toEqual(b.desk.state.getSnapshot().conflicts);
    const merged = a.desk.state.getSnapshot();
    expect(merged.profile.find((entry) => entry.id === tea.data.entry.id)).toMatchObject({ version: 2, text: "Prefers oolong, iced" });
    expect(merged.conflicts[0]).toMatchObject({ id: tea.data.entry.id, text: "Prefers oolong, no sugar" });
    expect(merged.profile.find((entry) => entry.id === walk.data.entry.id)).toMatchObject({ version: 1 });

    clock.now += 1_000;
    const kept = await a.desk.resolve({ id: tea.data.entry.id, keep: merged.conflicts[0]?.edit ?? "" });
    expect(kept).toMatchObject({ ok: true, data: { entry: { version: 3, text: "Prefers oolong, no sugar" } } });
    await sync(a, b);
    await vi.waitFor(() => expect(b.desk.state.getSnapshot().conflicts).toEqual([]));
    expect(b.desk.state.getSnapshot().profile.find((entry) => entry.id === tea.data.entry.id)).toMatchObject({
      version: 3,
      text: "Prefers oolong, no sugar",
    });

    await b.desk.forget(health.data.entry.id);
    await sync(b, a);
    await vi.waitFor(() => expect(a.desk.state.getSnapshot().profile.map((entry) => entry.id)).not.toContain(health.data.entry.id));
  } finally {
    await a.booted.dispose();
    await b.booted.dispose();
  }
});
