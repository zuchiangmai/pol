import { SEALED_TYPE } from "@pol/device";
import { decode } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { ALICE, CITY, type Rig, type RigOptions, rig, T } from "../../device/test/rig.ts";
import { type Arranged, type Choice, later, laterArranged, mergeChoices } from "../src/index.ts";
import * as roster from "../src/roster.ts";

const AIDE = "aideaideaideaideaideaideai";
const NOTES = "notesnotesnotesnotesnotesn";
const LISTING = "bafy-listing";
const THREAD = "aide/thread";
const SERVICE = "aide/llm";

class Roster extends Service {
  chosen: Record<string, Choice> = {};
  arranged: Arranged | undefined;
  adopted = 0;
  private readonly home: Context;
  constructor(ctx: Context) {
    super(ctx, "apps");
    this.home = ctx;
  }
  choices(): Readonly<Record<string, Choice>> {
    return this.chosen;
  }
  arrangement(): Arranged | undefined {
    return this.arranged;
  }
  async adopt(theirs: Readonly<Record<string, Choice>>, arranged?: Arranged): Promise<void> {
    this.adopted++;
    this.chosen = mergeChoices(this.chosen, theirs);
    if (arranged && (!this.arranged || laterArranged(arranged, this.arranged))) this.arranged = arranged;
  }
  arrange(arranged: Arranged): void {
    this.arranged = arranged;
    this.home.emit("apps/chosen");
  }
  choose(id: string, choice: Choice): void {
    this.chosen = { ...this.chosen, [id]: choice };
    this.home.emit("apps/chosen");
  }
}

const on = (at: number): Choice => ({
  at,
  on: true,
  enabled: true,
  city: CITY,
  listing: LISTING,
  grants: { data: { read: [THREAD] } },
  services: [SERVICE],
});
const off = (at: number): Choice => ({ at, on: false });

function unreadable(text: string, words: readonly string[]): void {
  for (const word of words) {
    expect(word.length, `"${word}" is short enough to be in the bytes by chance`).toBeGreaterThanOrEqual(8);
    expect(text).not.toContain(word);
  }
}

let r: Rig | undefined;
afterEach(async () => {
  await r?.stop();
  r = undefined;
});

async function withRoster(device: Context): Promise<Roster> {
  await device.use(Roster);
  await device.intercept("keys", { types: [SEALED_TYPE] }).use(roster, { part: CITY });
  return device.get("apps") as unknown as Roster;
}

function sent(): { text: () => string; intercept: NonNullable<RigOptions["intercept"]> } {
  const bodies: Uint8Array[] = [];
  return {
    text: () => bodies.map((b) => new TextDecoder("latin1").decode(b)).join("\n"),
    intercept: async (call, _url, _answer, request) => {
      if (call === "POST zu-recs") bodies.push(new Uint8Array(await request.arrayBuffer()));
      return undefined;
    },
  };
}

test("an app installed on one device is chosen on the other, and the host is given nothing it can read", async () => {
  const wire = sent();
  r = await rig({ intercept: wire.intercept });
  const phone = await withRoster(r.device);
  const laptop = await withRoster(await r.another());

  phone.choose(AIDE, on(T));
  await vi.waitFor(() => expect(laptop.chosen[AIDE]).toEqual(on(T)));

  const held = await r.device.store.query({ by: ALICE, type: SEALED_TYPE });
  expect(held).toHaveLength(1);
  expect(held[0]?.header.to).toBeUndefined();
  expect(held[0]?.header.key).not.toContain("apps");
  expect(Object.keys(held[0]?.body ?? {}).sort()).toEqual(["box", "v"]);
  const text = wire.text();
  expect(text).toContain(SEALED_TYPE);
  unreadable(text, [AIDE, CITY, LISTING, THREAD, SERVICE]);
});

test("taken off on one device, it is off on the other: the later choice stands", async () => {
  r = await rig();
  const phone = await withRoster(r.device);
  const laptop = await withRoster(await r.another());
  phone.choose(AIDE, on(T));
  await vi.waitFor(() => expect(laptop.chosen[AIDE]?.on).toBe(true));
  laptop.choose(AIDE, off(T + 1));
  await vi.waitFor(() => expect(phone.chosen[AIDE]).toEqual(off(T + 1)));
});

test("with no network a choice is made all the same; two devices that chose meanwhile both keep what they chose", async () => {
  r = await rig({ offline: true });
  const other = await r.another();
  const phone = await withRoster(r.device);
  const laptop = await withRoster(other);

  phone.choose(AIDE, on(T));
  laptop.choose(NOTES, on(T + 5));
  await vi.waitFor(async () => expect(await (r as Rig).device.store.query({ by: ALICE, type: SEALED_TYPE })).toHaveLength(1));
  expect(phone.chosen[AIDE]).toEqual(on(T));
  expect(laptop.chosen[AIDE]).toBeUndefined();

  r.online(true);
  await vi.waitFor(() => expect(Object.keys(laptop.chosen).sort()).toEqual([AIDE, NOTES].sort()), { timeout: 5_000 });
  await vi.waitFor(() => expect(Object.keys(phone.chosen).sort()).toEqual([AIDE, NOTES].sort()), { timeout: 5_000 });
  expect(phone.chosen).toEqual(laptop.chosen);

  await vi.waitFor(
    async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect((r as Rig).device.sync.status().syncing).toBe(false);
      expect(other.sync.status().syncing).toBe(false);
      const onPhone = await (r as Rig).device.store.query({ by: ALICE, type: SEALED_TYPE, all: true });
      const onLaptop = await other.store.query({ by: ALICE, type: SEALED_TYPE, all: true });
      expect(onPhone.some((rec) => rec.pending)).toBe(false);
      expect(onLaptop.some((rec) => rec.pending)).toBe(false);
      expect(onPhone.length).toBeGreaterThanOrEqual(3);
      expect(onPhone.length).toBeLessThanOrEqual(4);
      expect(onPhone.length).toBe(onLaptop.length);
    },
    { timeout: 5_000 },
  );
  const versions = async (): Promise<number> => (await (r as Rig).device.store.query({ by: ALICE, type: SEALED_TYPE, all: true })).length;
  const settled = await versions();
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(await versions()).toBe(settled);
});

function deliveries(): { count: () => number; intercept: NonNullable<RigOptions["intercept"]> } {
  let n = 0;
  return {
    count: () => n,
    intercept: (call) => {
      if (call === "POST zu-recs") n++;
      return undefined;
    },
  };
}

for (const [when, sync] of [
  ["at once", {}],
  ["after the write has gone on", { settleMs: 0 }],
] as const) {
  test(`a version the host turns down ${when} is not signed again and again; the next choice is`, async () => {
    const wire = deliveries();
    r = await rig({ intercept: wire.intercept, sync, check: (h) => (h.type === SEALED_TYPE ? "bad" : undefined) });
    const phone = await withRoster(r.device);

    phone.choose(AIDE, on(T));
    await vi.waitFor(() => expect(wire.count()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(wire.count()).toBe(1);

    phone.choose(NOTES, on(T + 1));
    await vi.waitFor(() => expect(wire.count()).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(wire.count()).toBe(2);
  });
}

test("a device on which the person chose nothing signs nothing", async () => {
  r = await rig();
  await withRoster(r.device);
  await vi.waitFor(() => expect(r?.calls).toContain("GET zu-recs"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(r.calls).not.toContain("POST zu-recs");
  expect(await r.device.store.query({ by: ALICE, type: SEALED_TYPE, all: true })).toHaveLength(0);
});

test("another city's part of the record is kept as it is", async () => {
  r = await rig();
  const phone = await withRoster(r.device);
  const other = await r.another();
  await other.use(Roster);
  await other.intercept("keys", { types: [SEALED_TYPE] }).use(roster, { part: "did:zu:anothercityanothercityab" });
  const elsewhere = other.get("apps") as unknown as Roster;

  elsewhere.choose(NOTES, on(T));
  await vi.waitFor(() => expect(phone.adopted).toBeGreaterThan(1));
  phone.choose(AIDE, on(T + 1));
  await vi.waitFor(() => expect(elsewhere.adopted).toBeGreaterThan(2));
  expect(Object.keys(phone.chosen)).toEqual([AIDE]);
  expect(Object.keys(elsewhere.chosen)).toEqual([NOTES]);
});

test("how the person arranged the desktop goes to their other devices with their choices; the later arrangement stands", async () => {
  const wire = sent();
  r = await rig({ intercept: wire.intercept });
  const phone = await withRoster(r.device);
  const laptop = await withRoster(await r.another());

  phone.choose(AIDE, on(T));
  phone.arrange({ at: T + 1, order: [NOTES, AIDE] });
  await vi.waitFor(() => expect(laptop.arranged).toEqual({ at: T + 1, order: [NOTES, AIDE] }));
  expect(laptop.chosen[AIDE]).toEqual(on(T));
  unreadable(wire.text(), [AIDE, NOTES]);

  laptop.arrange({ at: T + 2, order: [AIDE, NOTES] });
  await vi.waitFor(() => expect(phone.arranged).toEqual({ at: T + 2, order: [AIDE, NOTES] }));
  await phone.adopt({}, { at: T, order: [NOTES] });
  expect(phone.arranged).toEqual({ at: T + 2, order: [AIDE, NOTES] });
});

test("the home's pages as the person edited them go to their other devices with the arrangement", async () => {
  const wire = sent();
  r = await rig({ intercept: wire.intercept });
  const phone = await withRoster(r.device);
  const laptop = await withRoster(await r.another());
  const home = {
    pages: [
      { id: "share", widgets: ["plaza/moments"], sizes: { "plaza/moments": "wide" } },
      { id: "mine", widgets: ["events/next"], choices: { "events/next": "mine" }, hidden: true as const },
    ],
  };
  phone.arrange({ at: T + 1, order: [NOTES], home });
  await vi.waitFor(() => expect(laptop.arranged).toEqual({ at: T + 1, order: [NOTES], home }));
  unreadable(wire.text(), ["plaza/moments", "events/next"]);
});

test("for one app the later choice stands, whichever is given first", () => {
  expect(later(off(T + 1), on(T))).toBe(true);
  expect(later(on(T), off(T + 1))).toBe(false);
  expect(later(on(T), off(T)) !== later(off(T), on(T))).toBe(true);
  const a = { [AIDE]: on(T), [NOTES]: off(T + 2) };
  const b = { [AIDE]: off(T + 1), [NOTES]: on(T) };
  expect(mergeChoices(a, b)).toEqual({ [AIDE]: off(T + 1), [NOTES]: off(T + 2) });
  expect(mergeChoices(b, a)).toEqual(mergeChoices(a, b));
  expect(mergeChoices(mergeChoices(a, b), a)).toEqual(mergeChoices(a, b));
});

test("a sealed body the host kept opens only with the person's key", async () => {
  r = await rig();
  const phone = await withRoster(r.device);
  phone.choose(AIDE, on(T));
  await vi.waitFor(async () => {
    const kept = await (r as Rig).device.store.query({ by: ALICE, type: SEALED_TYPE });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.pending).toBeUndefined();
  });
  const [held] = await r.device.store.query({ by: ALICE, type: SEALED_TYPE });
  const box = held?.body?.box;
  if (!(box instanceof Uint8Array)) throw new Error("the sealed record has no box");
  expect(box.length).toBe(12 + 1024 + 16);
  expect(() => decode(box)).toThrow();
  expect(await r.device.keys.openOwn(box, new TextEncoder().encode(`${ALICE}\n${SEALED_TYPE}\n${held?.header.key}`))).toBeDefined();
});
