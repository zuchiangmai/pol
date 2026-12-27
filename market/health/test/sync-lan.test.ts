import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createHandlers, type PlainFiles } from "../src/client/db/handlers.ts";
import { applySettings, defaultSyncState, type Settings, type SettingsHere, type SyncState } from "../src/client/lib/health/db/sync.ts";
import { begin, finish, write } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { createSessionHost } from "../src/client/lib/health/sync/host.ts";
import { type Channel, createLan, type Lan, type Live, type Rtc } from "../src/client/lib/health/sync/lan.ts";
import type { SessionHost } from "../src/client/lib/health/sync/session.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const root = mkdtempSync(join(tmpdir(), "pol-sync-lan-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function relay() {
  const items = new Map<string, { seq: number; ct: string }[]>();
  const waiters = new Set<() => void>();
  let seq = 0;
  return {
    posted: 0,
    async post(rid: string, ct: string) {
      this.posted++;
      const l = items.get(rid) ?? [];
      l.push({ seq: ++seq, ct });
      items.set(rid, l);
      for (const w of [...waiters]) w();
    },
    async poll(rid: string, after: number, wait: number, signal: AbortSignal) {
      const newer = () => (items.get(rid) ?? []).filter((i) => i.seq > after).slice(0, 32);
      if (!newer().length)
        await new Promise<void>((done) => {
          const t = setTimeout(fin, Math.min(wait, 1) * 1000);
          function fin() {
            clearTimeout(t);
            waiters.delete(fin);
            done();
          }
          waiters.add(fin);
          signal.addEventListener("abort", fin);
        });
      if (signal.aborted) throw new Error("aborted");
      return newer();
    },
  };
}

interface Seen {
  hellos: number;
  lost?: boolean;
  closed?: number;
  cutInPack?: boolean;
  cutAfterWant?: boolean;
  backOnClose?: boolean;
}

function fakeRtc(seen: Seen = { hellos: 0 }) {
  const offers = new Map<string, FakePc>();
  let n = 0;
  class FakeChannel implements Channel {
    readyState = "connecting";
    bufferedAmount = 0;
    bufferedAmountLowThreshold = 0;
    binaryType = "blob";
    peer: FakeChannel | null = null;
    private on = new Map<string, ((e: { data?: unknown }) => void)[]>();
    addEventListener(type: string, fn: (e: { data?: unknown }) => void) {
      this.on.set(type, [...(this.on.get(type) ?? []), fn]);
    }
    fire(type: string, e: { data?: unknown } = {}) {
      for (const f of this.on.get(type) ?? []) f(e);
    }
    send(data: Uint8Array) {
      if (data[0] === 0x63 && new TextDecoder().decode(data.subarray(2)).startsWith('{"t":"hello"')) seen.hellos++;
      if (seen.lost) return;
      if (seen.cutAfterWant && data[0] === 0x63 && new TextDecoder().decode(data.subarray(2)).startsWith('{"t":"want"')) {
        seen.cutAfterWant = false;
        seen.lost = true;
        setTimeout(() => this.peer?.fire("message", { data: data.slice().buffer }), 0);
        return;
      }
      if (seen.cutInPack && data[0] === 0x70 && data[1] === 0) {
        seen.cutInPack = false;
        seen.lost = true;
      }
      const copy = data.slice().buffer;
      setTimeout(() => this.peer?.fire("message", { data: copy }), 0);
    }
    close() {
      if (this.readyState === "closed") return;
      seen.closed = (seen.closed ?? 0) + 1;
      if (seen.backOnClose) seen.lost = false;
      for (const c of [this, this.peer]) {
        if (!c || c.readyState === "closed") continue;
        c.readyState = "closed";
        setTimeout(() => c.fire("close"), 0);
      }
    }
  }
  class FakePc implements Rtc {
    iceGatheringState = "complete";
    localDescription: { sdp: string } | null = null;
    token = `t${++n}`;
    channel: FakeChannel | null = null;
    private on = new Map<string, ((e: { channel?: Channel }) => void)[]>();
    createDataChannel() {
      this.channel = new FakeChannel();
      return this.channel;
    }
    async createOffer() {
      offers.set(this.token, this);
      return { type: "offer", sdp: `v=0\r\na=fake:${this.token}\r\n` };
    }
    async createAnswer() {
      return { type: "answer", sdp: `v=0\r\na=fake:${this.token}\r\n` };
    }
    async setLocalDescription(d: { sdp?: string }) {
      this.localDescription = { sdp: d.sdp ?? "" };
    }
    remote: FakePc | null = null;
    async setRemoteDescription(d: { type: string; sdp: string }) {
      const t = /a=fake:(\w+)/.exec(d.sdp)?.[1] ?? "";
      if (d.type === "offer") this.remote = offers.get(t) ?? null;
      else {
        const a = this as FakePc;
        const b = [...all].find((p) => p.token === t);
        if (!b || !a.channel) return;
        const theirs = new FakeChannel();
        a.channel.peer = theirs;
        theirs.peer = a.channel;
        for (const f of b.on.get("datachannel") ?? []) f({ channel: theirs });
        setTimeout(() => {
          for (const c of [a.channel as FakeChannel, theirs]) {
            c.readyState = "open";
            c.fire("open");
          }
        }, 0);
      }
    }
    addEventListener(type: string, fn: (e: { channel?: Channel }) => void) {
      this.on.set(type, [...(this.on.get(type) ?? []), fn]);
    }
    close() {
      this.channel?.close();
    }
  }
  const all = new Set<FakePc>();
  return () => {
    const p = new FakePc();
    all.add(p);
    return p;
  };
}

const AMK = new Uint8Array(32).fill(9);

interface Dev {
  db: NodeDb;
  lan: Lan;
  state: SyncState;
  kept: SettingsHere;
  synced: number;
}

function device(
  id: string,
  r: ReturnType<typeof relay>,
  rtc: () => Rtc,
  clock: { skew: number } = { skew: 0 },
  slow?: (h: SessionHost) => SessionHost,
  linked: () => Promise<boolean> = async () => true,
): Dev {
  const dir = mkdtempSync(join(root, "d-"));
  const db = freshDb(join(dir, "health.db"));
  seedMetrics(db);
  const files: PlainFiles = {
    path: (n) => join(dir, n),
    write: (p, b) => writeFileSync(p, b),
    read: (p) => new Uint8Array(readFileSync(p)),
    remove: (p) => rmSync(p, { force: true }),
  };
  const h = createHandlers(db, { files });
  const dev: Dev = {
    db,
    state: { ...defaultSyncState(), joined: true },
    kept: { whoop: null },
    synced: 0,
    lan: undefined as unknown as Lan,
  };
  const kept = {
    state: async () => structuredClone(dev.state),
    update: async <T>(fn: (s: SyncState) => T): Promise<T> => {
      const s = structuredClone(dev.state);
      const out = fn(s);
      dev.state = s;
      return out;
    },
    settings: async () => {
      const { whoop: _, ...s } = dev.kept;
      return s as Settings;
    },
    apply: async (incoming: Settings) => {
      const { next, applied } = applySettings(dev.kept, incoming, Date.now());
      dev.kept = next;
      return applied;
    },
  };
  dev.lan = createLan({
    amk: async () => AMK,
    deviceId: async () => id,
    state: kept.state,
    linked,
    host: async () => {
      const host = createSessionHost({ deviceId: id, db: h, kept });
      return slow ? slow(host) : host;
    },
    relay: r,
    rtc,
    now: () => Date.now() + clock.skew,
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    name: `web ${id.slice(-1)}`,
    synced: () => void dev.synced++,
  });
  return dev;
}

function importRows(db: NodeDb, n: number) {
  const now = Date.now();
  const { importId } = begin(db, { connector: "whoop", externalId: "u1", name: "WHOOP" }, "t", null, { uid: uuidv7({ now: () => now }) });
  write(
    db,
    importId,
    Array.from({ length: n }, (_, i) => ({ metric: "loinc:40443-4", start_ms: now - 86_400_000 + i * 60_000, tz_min: 480, value: 50 + i })),
  );
  finish(db, importId, { now });
}

const until = async (ok: () => boolean, ms = 15_000) => {
  const t0 = Date.now();
  while (!ok()) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
};

const passUntilClosed = async (seen: { closed?: number }, clock: { skew: number }, step: number, ms = 15_000) => {
  const t0 = Date.now();
  clock.skew += step;
  while (!((seen.closed ?? 0) > 0)) {
    if (Date.now() - t0 > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 1000));
    if (!((seen.closed ?? 0) > 0)) clock.skew += step;
  }
};

describe("LAN sync between two web devices of one account", () => {
  it("hellos meet, the smaller id offers, the channel opens and both reach up to date with the same data", async () => {
    const r = relay();
    const rtc = fakeRtc();
    const a = device(`${"0".repeat(31)}a`, r, rtc);
    const b = device(`${"0".repeat(31)}b`, r, rtc);
    importRows(a.db, 30);
    importRows(b.db, 5);
    const lives: Live[] = [];
    a.lan.subscribe((l) => lives.push(l));
    a.lan.start();
    b.lan.start();
    const up = (d: Dev) => d.lan.live().peers.some((p) => p.state === "up_to_date");
    try {
      await until(() => up(a) && up(b));
      const text = (d: Dev) =>
        JSON.stringify(d.db.all("SELECT o.start_ms, o.value, i.uid FROM v_observation o JOIN import i ON i.id = o.import_id ORDER BY 1"));
      expect(text(a)).toBe(text(b));
      expect(a.synced + b.synced).toBeGreaterThan(0);
      expect(lives.some((l) => l.peers.some((p) => p.state === "connecting"))).toBe(true);
      importRows(a.db, 3);
      a.lan.changed();
      await until(() => text(a) === text(b));
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);

  it("with no other device connected nothing is sent; connecting one starts it at once", async () => {
    const r = relay();
    let asked = 0;
    const counted = {
      ...r,
      post: async (...a: Parameters<typeof r.post>) => (asked++, r.post(...a)),
      poll: async (...a: Parameters<typeof r.poll>) => (asked++, r.poll(...a)),
    };
    let has = false;
    const a = device(`${"0".repeat(30)}41`, counted, fakeRtc(), undefined, undefined, async () => has);
    a.lan.start();
    try {
      await until(() => a.lan.live().idle === "not_linked");
      expect(asked).toBe(0);
      has = true;
      a.lan.refresh();
      await until(() => asked > 1);
      expect(a.lan.live().idle).toBeUndefined();
    } finally {
      a.lan.stop();
    }
  });

  it("a change made while a session is running is sent by the next one, with nothing else to prompt it", async () => {
    const r = relay();
    const rtc = fakeRtc();
    const a = device(`${"0".repeat(30)}31`, r, rtc);
    const b = device(`${"0".repeat(30)}32`, r, rtc, undefined, (h) => ({
      ...h,
      loadState: async () => {
        await new Promise((done) => setTimeout(done, 2500));
        return h.loadState();
      },
    }));
    importRows(a.db, 30);
    let added = false;
    a.lan.subscribe((l) => {
      if (added || !l.peers.some((p) => p.state === "syncing")) return;
      added = true;
      setTimeout(() => {
        importRows(a.db, 3);
        a.lan.changed();
      }, 500);
    });
    const text = (d: Dev) => JSON.stringify(d.db.all("SELECT uid FROM import ORDER BY 1"));
    a.lan.start();
    b.lan.start();
    try {
      await until(() => added && text(a) === text(b) && text(a).split("uid").length === 3, 25_000);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 40_000);

  it("waiting longer than a stall for the first-sync answer is no stall: the session goes on once answered", async () => {
    const r = relay();
    const seen = { hellos: 0 };
    const rtc = fakeRtc(seen);
    const clock = { skew: 0 };
    const a = device(`${"0".repeat(31)}d`, r, rtc, clock);
    const b = device(`${"0".repeat(31)}e`, r, rtc, clock);
    b.state.joined = false;
    importRows(a.db, 4);
    const ended: string[] = [];
    for (const d of [a, b]) d.lan.subscribe((l) => ended.push(...l.peers.filter((p) => p.state === "ended").map((p) => p.code ?? "")));
    a.lan.start();
    b.lan.start();
    const row = (d: Dev) => d.lan.live().peers[0];
    try {
      await until(() => row(b)?.state === "asking");
      clock.skew = 61_000;
      await new Promise((done) => setTimeout(done, 2500));
      expect(row(b)?.state).toBe("asking");
      await b.lan.answer(row(b)?.device ?? "", true);
      await until(() => row(a)?.state === "up_to_date" && row(b)?.state === "up_to_date");
      expect(ended).toEqual([]);
      expect(seen.hellos).toBe(2);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);

  it("a pack built for longer than a stall is progress: one session each, up to date", async () => {
    const r = relay();
    const seen = { hellos: 0 };
    const rtc = fakeRtc(seen);
    const clock = { skew: 0 };
    let slowed = false;
    const slow = (h: SessionHost): SessionHost => ({
      ...h,
      deviceId: h.deviceId,
      makePack: async (...args) => {
        if (!slowed) {
          slowed = true;
          await new Promise((done) => setTimeout(done, 500));
          clock.skew += 61_000;
          await new Promise((done) => setTimeout(done, 2500));
        }
        return h.makePack(...args);
      },
    });
    const a = device(`${"0".repeat(31)}f`, r, rtc, clock, slow);
    const b = device(`${"0".repeat(30)}10`, r, rtc, clock);
    for (let i = 0; i < 4; i++) importRows(a.db, 6);
    a.lan.start();
    b.lan.start();
    const up = (d: Dev) => d.lan.live().peers.some((p) => p.state === "up_to_date");
    try {
      await until(() => up(a) && up(b));
      expect(slowed).toBe(true);
      expect(seen.hellos).toBe(2);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);

  it("a stall closes the channel, and the devices connect again and finish from where they were", async () => {
    const r = relay();
    const seen: Seen = { hellos: 0, cutInPack: true, backOnClose: true };
    const rtc = fakeRtc(seen);
    const clock = { skew: 0 };
    const a = device(`${"0".repeat(30)}11`, r, rtc, clock);
    const b = device(`${"0".repeat(30)}12`, r, rtc, clock);
    importRows(a.db, 3000);
    a.lan.start();
    b.lan.start();
    const up = (d: Dev) => d.lan.live().peers.some((p) => p.state === "up_to_date");
    const text = (d: Dev) => JSON.stringify(d.db.all("SELECT o.start_ms, o.value FROM v_observation o ORDER BY 1, 2"));
    try {
      await until(() => !!seen.lost);
      clock.skew += 30_000;
      await new Promise((done) => setTimeout(done, 2500));
      expect(seen.closed ?? 0, "30 s mid-pack is no stall").toBe(0);
      await passUntilClosed(seen, clock, 31_000);
      await until(() => up(a) && up(b) && text(a) === text(b), 20_000).catch((e) => {
        throw new Error(`${e} ${JSON.stringify([seen, a.lan.live(), b.lan.live()])}`);
      });
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 40_000);

  it("a peer silent after a want is waited for, then after 10 minutes the channel closes and the devices connect again", async () => {
    const r = relay();
    const seen: Seen = { hellos: 0, cutAfterWant: true, backOnClose: true };
    const rtc = fakeRtc(seen);
    const clock = { skew: 0 };
    const a = device(`${"0".repeat(30)}21`, r, rtc, clock);
    const b = device(`${"0".repeat(30)}22`, r, rtc, clock);
    importRows(a.db, 50);
    a.lan.start();
    b.lan.start();
    const up = (d: Dev) => d.lan.live().peers.some((p) => p.state === "up_to_date");
    const text = (d: Dev) => JSON.stringify(d.db.all("SELECT o.start_ms, o.value FROM v_observation o ORDER BY 1, 2"));
    try {
      await until(() => !!seen.lost);
      await new Promise((done) => setTimeout(done, 300));
      clock.skew += 61_000;
      await new Promise((done) => setTimeout(done, 2500));
      expect(seen.closed ?? 0, "61 s waiting for the peer's packs is no stall").toBe(0);
      await passUntilClosed(seen, clock, 60_000).catch((e) => {
        throw new Error(`${e} closing ${JSON.stringify([seen, a.lan.live(), b.lan.live()])}`);
      });
      await until(() => up(a) && up(b) && text(a) === text(b), 20_000).catch((e) => {
        throw new Error(`${e} after ${JSON.stringify([seen, a.lan.live(), b.lan.live()])}`);
      });
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 40_000);

  it("a hello that arrives while this side's session is starting is taken by that session: one hello each", async () => {
    const r = relay();
    const seen = { hellos: 0 };
    const rtc = fakeRtc(seen);
    const slow = (h: SessionHost): SessionHost => ({
      ...h,
      deviceId: h.deviceId,
      loadState: async () => {
        await new Promise((done) => setTimeout(done, 300));
        return h.loadState();
      },
    });
    const a = device(`${"0".repeat(30)}41`, r, rtc, { skew: 0 }, slow);
    const b = device(`${"0".repeat(30)}42`, r, rtc);
    importRows(a.db, 40);
    a.lan.start();
    b.lan.start();
    const up = (d: Dev) => d.lan.live().peers.some((p) => p.state === "up_to_date");
    try {
      await until(() => up(a) && up(b));
      expect(seen.hellos).toBe(2);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);

  it("is idle without an account or with sync off, and says why", async () => {
    const r = relay();
    const d = device(`${"0".repeat(31)}c`, r, fakeRtc());
    d.state.enabled = false;
    d.lan.start();
    await until(() => d.lan.live().idle === "off");
    d.lan.stop("other_tab");
    await until(() => d.lan.live().idle === "other_tab");
    expect(r.posted).toBe(0);
  });

  it("a device that can't be reached stays listed as such until the next attempt", async () => {
    const r = relay();
    const clock = { skew: 0 };
    const dead = () => Object.assign(fakeRtc()(), { setRemoteDescription: async () => {} });
    const a = device(`${"0".repeat(30)}51`, r, dead, clock);
    const b = device(`${"0".repeat(30)}52`, r, dead, clock);
    a.lan.start();
    b.lan.start();
    const states = () => a.lan.live().peers.map((p) => [p.device, p.state]);
    try {
      await until(() => states()[0]?.[1] === "connecting");
      clock.skew = 16_000;
      await until(() => states()[0]?.[1] === "cant_connect");
      await new Promise((done) => setTimeout(done, 2200));
      expect(states()).toEqual([[`${"0".repeat(30)}52`, "cant_connect"]]);
      a.lan.stop();
      await until(() => !a.lan.live().peers.length);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);

  it("a hello nobody answers for 10 minutes ends the connection instead of waiting for good", async () => {
    const r = relay();
    const seen: Seen = { hellos: 0 };
    const rtc = fakeRtc(seen);
    const clock = { skew: 0 };
    const a = device(`${"0".repeat(30)}61`, r, rtc, clock);
    const b = device(`${"0".repeat(30)}62`, r, rtc, clock);
    b.state.joined = false;
    a.lan.start();
    b.lan.start();
    try {
      await until(() => b.lan.live().peers[0]?.state === "asking");
      clock.skew = 599_000 - 5_000;
      await new Promise((done) => setTimeout(done, 1500));
      expect(seen.closed ?? 0).toBe(0);
      clock.skew = 601_000;
      await until(() => (seen.closed ?? 0) > 0);
    } finally {
      a.lan.stop();
      b.lan.stop();
    }
  }, 30_000);
});
