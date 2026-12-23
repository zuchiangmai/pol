import { describe, expect, it } from "vitest";
import { createDbClient, type DbClient, type WorkerLike } from "../src/client/db/client.ts";
import { type Channel, createHandoff, type Handoff } from "../src/client/db/handoff.ts";
import { boxOf } from "../src/client/lib/box.ts";
import { spaceScratch } from "../src/client/scratch.ts";

const ME = "did:zu:test-person";

function lockedWorkers() {
  let holder: object | null = null;
  return (): WorkerLike => {
    const me = {};
    const w: WorkerLike = {
      onmessage: null,
      onerror: null,
      terminate() {
        if (holder === me) holder = null;
      },
      postMessage(m) {
        if ((m as { close?: unknown }).close) {
          if (holder === me) holder = null;
          return queueMicrotask(() => w.onmessage?.({ data: { evt: "closed" } }));
        }
        if (!(m as { init?: unknown }).init) return;
        const free = holder === null;
        if (free) holder = me;
        queueMicrotask(() => w.onmessage?.({ data: free ? { evt: "ready" } : { evt: "fail", code: "busy" } }));
      },
    };
    return w;
  };
}

function bus() {
  const all = new Set<Channel>();
  return (): Channel => {
    const c: Channel = {
      onmessage: null,
      postMessage(data) {
        for (const o of all) if (o !== c) queueMicrotask(() => o.onmessage?.({ data }));
      },
      close() {
        all.delete(c);
      },
    };
    all.add(c);
    return c;
  };
}

function shared() {
  const kept = new Map<string, string>();
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const scratch = spaceScratch({
    get: async (k) => kept.get(k),
    set: async (k, json) => {
      if (json === undefined) kept.delete(k);
      else kept.set(k, json);
    },
  });
  return { me: () => ({ id: ME, name: "" }), scratch, box: boxOf(async () => secret.slice()) };
}

const settle = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

function tabs(o: { answers?: boolean } = {}) {
  const spawn = lockedWorkers();
  const channel = bus();
  const os = shared();
  const tab = (answers = true): { db: DbClient; h: Handoff } => {
    const db = createDbClient({ os, spawn, storage: {}, hold: () => () => {} });
    const h = createHandoff({ db, channel: answers ? channel() : null, silentMs: 30, sleep: async () => {} });
    return { db, h };
  };
  return { a: tab(o.answers ?? true), b: tab() };
}

describe("letting the database go to another tab", () => {
  it("the tab that holds it lets go when asked, and the other opens it; it can be asked back", async () => {
    const { a, b } = tabs();
    expect((await a.db.open()).state).toBe("ready");
    expect(await b.db.open()).toEqual({ state: "fail", code: "busy" });
    await b.h.take();
    expect(b.h.state()).toBe("asking");
    await settle();
    expect(a.db.status().state).toBe("away");
    expect(b.db.status().state).toBe("ready");
    expect(b.h.state()).toBe("idle");
    await a.h.take();
    await settle();
    expect(b.db.status().state).toBe("away");
    expect(a.db.status().state).toBe("ready");
  });

  it("a long operation (an import) is not cut short: the asker waits, and gets it when the operation ends", async () => {
    const { a, b } = tabs();
    await a.db.open();
    await b.db.open();
    let finish = () => {};
    const op = a.db.longOp(() => new Promise<void>((r) => (finish = r)));
    await b.h.take();
    await settle();
    expect(b.h.state()).toBe("waiting");
    expect(a.db.status().state).toBe("ready");
    finish();
    await op;
    await settle();
    expect(a.db.status().state).toBe("away");
    expect(b.db.status().state).toBe("ready");
  });

  it("a self-service test in progress is not cut short either: the asker waits until it is released, and releasing twice is harmless", async () => {
    const { a, b } = tabs();
    await a.db.open();
    await b.db.open();
    const release = a.db.pin();
    expect(a.db.working()).toBe(true);
    await b.h.take();
    await settle();
    expect(b.h.state()).toBe("waiting");
    expect(a.db.status().state).toBe("ready");
    release();
    release();
    await settle();
    expect(a.db.working()).toBe(false);
    expect(a.db.status().state).toBe("away");
    expect(b.db.status().state).toBe("ready");
  });

  it("with no answer (the other tab frozen in the background) the asker says so", async () => {
    const { a, b } = tabs({ answers: false });
    await a.db.open();
    await b.db.open();
    await b.h.take();
    await new Promise((r) => setTimeout(r, 60));
    expect(b.h.state()).toBe("silent");
    expect(a.db.status().state).toBe("ready");
    a.db.close();
    expect((await b.db.open()).state).toBe("ready");
    expect(b.h.state()).toBe("idle");
  });

  it("a tab that does not hold the database does not answer, and a stopped one hears nothing", async () => {
    const { a, b } = tabs();
    await b.h.take();
    expect(b.db.status().state).toBe("ready");
    expect(a.db.status().state).toBe("idle");
    expect(b.h.state()).toBe("idle");
    b.h.stop();
    await a.db.open();
    await a.h.take();
    await settle();
    expect(b.db.status().state).toBe("ready");
  });
});

describe("closing and opening again in one tab", () => {
  function slowFree(answerClose = true) {
    let holder: object | null = null;
    const spawned: WorkerLike[] = [];
    const spawn = (): WorkerLike => {
      const me = {};
      const w: WorkerLike = {
        onmessage: null,
        onerror: null,
        terminate() {
          setTimeout(() => {
            if (holder === me) holder = null;
          }, 30);
        },
        postMessage(m) {
          if ((m as { close?: unknown }).close) {
            if (!answerClose) return;
            if (holder === me) holder = null;
            return queueMicrotask(() => w.onmessage?.({ data: { evt: "closed" } }));
          }
          if (!(m as { init?: unknown }).init) return;
          const free = holder === null;
          if (free) holder = me;
          queueMicrotask(() => w.onmessage?.({ data: free ? { evt: "ready" } : { evt: "fail", code: "busy" } }));
        },
      };
      spawned.push(w);
      return w;
    };
    return { spawn, spawned };
  }

  it("never finds its own lock still held: the worker lets go before the next one asks", async () => {
    const { spawn } = slowFree();
    const db = createDbClient({ os: shared(), spawn, storage: {}, hold: () => () => {} });
    expect((await db.open()).state).toBe("ready");
    void db.close();
    expect((await db.open()).state).toBe("ready");
  });

  it("a worker that doesn't answer the close is ended after closeMs, and the next open waits for that", async () => {
    const { spawn } = slowFree(false);
    const db = createDbClient({ os: shared(), spawn, storage: {}, hold: () => () => {}, closeMs: 20 });
    expect((await db.open()).state).toBe("ready");
    const t0 = Date.now();
    await db.close();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15);
    await new Promise((r) => setTimeout(r, 40));
    expect((await db.open()).state).toBe("ready");
  });
});

describe("a tab whose holder stopped answering", () => {
  it("shows the holder as working, then as not responding, never asks it again, and goes back to idle once ready", async () => {
    let status: ReturnType<DbClient["status"]> = { state: "ready", first: false };
    let stuck: ReturnType<DbClient["stuck"]> = null;
    const subs = new Set<(s: ReturnType<DbClient["status"]>) => void>();
    const emit = (s: ReturnType<DbClient["status"]>) => {
      status = s;
      for (const fn of [...subs]) fn(s);
    };
    const sent: unknown[] = [];
    const channel: Channel = { onmessage: null, postMessage: (m) => void sent.push(m), close() {} };
    const h = createHandoff({
      db: {
        status: () => status,
        subscribe(fn) {
          subs.add(fn);
          return () => void subs.delete(fn);
        },
        open: async () => status,
        working: () => false,
        yieldTo: async () => {},
        shared: () => true,
        leading: () => false,
        stuck: () => stuck,
      },
      channel,
    });
    stuck = "waiting";
    emit({ state: "fail", code: "busy" });
    expect(h.state()).toBe("waiting");
    stuck = "silent";
    emit({ state: "fail", code: "busy" });
    expect(h.state()).toBe("silent");
    await h.take();
    expect(sent).toEqual([]);
    expect(h.state()).toBe("silent");
    stuck = null;
    emit({ state: "ready", first: false });
    expect(h.state()).toBe("idle");
    h.stop();
  });
});
