/* 开发指导 M2「health-inbox」：游标只在处理完后推进；later 停住且后面的不处理；同 id 二次到达跳过；
   unknown 后游标归零且不重复入库；丢弃计数；崩溃重放（提交后、写游标前）。
   后端用假的：GET /h/1/inbox/<pk>?after= 和 POST /h/1/key。 */

import { ed25519 } from "@noble/curves/ed25519.js";
import { b64u } from "@pol/app-kit/health-account";
import { describe, expect, it } from "vitest";
import { accountKeyStore } from "../src/client/account-keys.ts";
import { createAccount } from "../src/client/lib/account.ts";
import { createInbox, type InboxState, type Ingest } from "../src/client/lib/health/inbox.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";
import { b64url, bytesOf, sha256, unb64url } from "../src/client/lib/sig.ts";
import { type FakeOs, fakeOs, keyOf, signBytes } from "./fake-os.ts";

/* The backend's attestation key as the app holds it: null is "not configured" (a manual result waits) */
const ATT_SEED = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
let attKey: Uint8Array | null = null;
const attOf = () => ({ key: attKey, iss: "h" });
const attest = (h: string): string => {
  const e = (o: unknown) => b64u(new TextEncoder().encode(JSON.stringify(o)));
  const head = e({ alg: "EdDSA", typ: "health-att" });
  const body = e({ h, staff: "b".repeat(64), iss: "h", at: 1 });
  return `${head}.${body}.${b64u(ed25519.sign(new TextEncoder().encode(`${head}.${body}`), ATT_SEED))}`;
};

const NOW = 1763100000000;
const INFO = new TextEncoder().encode("sibian-health-1");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

type Doc = Record<string, unknown>;

/** The key store as health makes it: over the person's health account, kept in the stand-in os's scratch. */
function createKeyStore(os: FakeOs, net: { fetch: typeof fetch; base: string; aud: string }) {
  const account = createAccount({ scratch: os.scratch, box: os.box });
  return accountKeyStore({ scratch: os.scratch, detach: account.detach }, account, net);
}

async function setup(opts: { pageSize?: number } = {}) {
  const os = await fakeOs({ now: () => NOW });
  const lab = await keyOf(31);
  const rogue = await keyOf(33);
  const server = {
    items: [] as { seq: number; ct: string }[],
    registered: true,
    keyPosts: 0,
    gets: [] as string[],
    pageSize: opts.pageSize ?? 100,
  };
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (init?.method === "POST" && u.pathname === "/h/1/key") {
      server.keyPosts++;
      server.registered = true;
      return json(200, {});
    }
    server.gets.push(u.pathname + u.search);
    if (!server.registered) return json(404, { err: "unknown" });
    const after = Number(u.searchParams.get("after") ?? 0);
    const rest = server.items.filter((i) => i.seq > after);
    const page = rest.slice(0, server.pageSize);
    return json(200, { items: page, more: rest.length > page.length });
  }) as unknown as typeof fetch;
  const net = { fetch: f, base: "https://health.example.com", aud: "health.example.com" };
  const keys = createKeyStore(os, net);
  const reg = await keys.register();
  if (!reg.ok) throw new Error("register");
  server.keyPosts = 0;
  const pk = reg.pk;

  const doc = (over: Doc = {}): Doc => ({
    v: 1,
    id: crypto.randomUUID(),
    uid: os.me().id,
    src: "lab:seca-mbca-01",
    at: NOW - 1000,
    tz: 480,
    obs: [{ code: "loinc:29463-7", v: 68.4, u: "kg" }],
    ...over,
  });
  const labSigned = async (d: Doc, key = lab): Promise<Doc> => ({
    ...d,
    sig: { key: key.did, s: b64url(await signBytes(key, bytesOf(d))) },
  });
  const sealTo = async (d: Doc, to = pk): Promise<string> => {
    const { enc, ct } = await hpkeSeal(unb64url(to), new TextEncoder().encode(JSON.stringify(d)), { info: INFO });
    const out = new Uint8Array(enc.length + ct.length);
    out.set(enc);
    out.set(ct, enc.length);
    return b64url(out);
  };
  let seq = 100;
  const push = async (d: Doc, to = pk): Promise<number> => {
    seq += 10;
    server.items.push({ seq, ct: await sealTo(d, to) });
    return seq;
  };
  const pushRaw = (ct: string): number => {
    seq += 10;
    server.items.push({ seq, ct });
    return seq;
  };
  const good = async (over: Doc = {}) => labSigned(doc(over));

  const stored = new Map<string, Doc>();
  const ingestLog: string[] = [];
  const ingest: Ingest = async (d) => {
    const id = d.id as string;
    ingestLog.push(id);
    if (stored.has(id)) return "seen";
    stored.set(id, d);
    return "saved";
  };
  const states: InboxState[] = [];
  const mk = (over: { ingest?: Ingest } = {}) => {
    const inbox = createInbox({
      /* the backend's seq is milliseconds × 1000; these tests' seqs are small, so "now" is near them */
      now: () => 1,
      att: attOf(),
      os,
      keys,
      net,
      labKeys: [{ key: lab.did, may: ["lab"] }],
      ingest: over.ingest ?? ingest,
    });
    inbox.subscribe((s) => states.push(s));
    return inbox;
  };
  return { os, keys, server, pk, lab, rogue, doc, labSigned, good, push, pushRaw, stored, ingestLog, states, mk, net };
}

describe("cursor advances only after an item is fully handled", () => {
  it("first request has no after; afterwards the cursor is the last handled seq", async () => {
    const t = await setup();
    const s1 = await t.push(await t.good());
    const s2 = await t.push(await t.good());
    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ status: "done", saved: 2 });
    expect(t.server.gets[0]).toBe(`/h/1/inbox/${t.pk}`);
    expect(await t.keys.cursor(t.pk)).toBe(s2);
    t.server.gets.length = 0;
    await t.mk().pollOnce();
    expect(t.server.gets[0]).toBe(`/h/1/inbox/${t.pk}?after=${s2}`);
    expect(s1).toBeLessThan(s2);
  });

  it("the cursor is not yet at an item while its ingest is still running", async () => {
    const t = await setup();
    const s1 = await t.push(await t.good());
    const s2 = await t.push(await t.good());
    const seenCursor: Array<number | null> = [];
    const inbox = t.mk({
      ingest: async (d) => {
        seenCursor.push(await t.keys.cursor(t.pk));
        t.stored.set(d.id as string, d);
        return "saved";
      },
    });
    await inbox.pollOnce();
    expect(seenCursor).toEqual([null, s1]);
    expect(await t.keys.cursor(t.pk)).toBe(s2);
  });

  it("an ingest that throws stops the poll and leaves the cursor in front of that item", async () => {
    const t = await setup();
    const s1 = await t.push(await t.good());
    await t.push(await t.good());
    let n = 0;
    const inbox = t.mk({
      ingest: async (d) => {
        if (++n === 2) throw new Error("db closed");
        t.stored.set(d.id as string, d);
        return "saved";
      },
    });
    const r = await inbox.pollOnce();
    expect(r).toMatchObject({ status: "error", code: "ingest", saved: 1 });
    expect(await t.keys.cursor(t.pk)).toBe(s1);
  });

  it("follows `more` across pages", async () => {
    const t = await setup({ pageSize: 1 });
    for (let i = 0; i < 3; i++) await t.push(await t.good());
    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ status: "done", saved: 3 });
    expect(t.server.gets).toHaveLength(3);
  });
});

describe("later (no attestation key in the app yet) stops the poll", () => {
  const staffDoc = async (t: Awaited<ReturnType<typeof setup>>) => {
    const d = t.doc({ src: "staff:endopat-01" });
    const h = await sha256(bytesOf(d));
    return { doc: { ...d, sig: { att: attest(h) } }, h };
  };

  it("stops in front of it, ignores what is behind it, and retries it next time", async () => {
    const t = await setup();
    const s1 = await t.push(await t.good());
    const { doc, h } = await staffDoc(t);
    await t.push(doc);
    await t.push(await t.good());
    attKey = null;
    const r1 = await t.mk().pollOnce();
    expect(r1).toMatchObject({ status: "stalled", saved: 1 });
    expect(t.stored.size).toBe(1);
    expect(await t.keys.cursor(t.pk)).toBe(s1);
    expect(await t.keys.drops(t.pk)).toBe(0);

    /* 附签公钥配上了：这一份和后面的都收下 */
    void h;
    attKey = ed25519.getPublicKey(ATT_SEED);
    const r2 = await t.mk().pollOnce();
    expect(r2).toMatchObject({ status: "done", saved: 2 });
    expect(t.stored.size).toBe(3);
    attKey = null;
  });

  it("one that cannot be checked for more than a day is dropped, and what is behind it comes in", async () => {
    const t = await setup();
    const { doc } = await staffDoc(t);
    await t.push(doc);
    await t.push(await t.good());
    attKey = null;
    const inbox = createInbox({
      os: t.os,
      keys: t.keys,
      net: t.net,
      labKeys: [{ key: t.lab.did, may: ["lab"] }],
      ingest: async () => "saved",
      att: attOf(),
      now: () => 24 * 3_600_000 + 1,
    });
    expect(await inbox.pollOnce()).toMatchObject({ status: "done", saved: 1, dropped: 1 });
  });
});

describe("duplicates", () => {
  it("the same id arriving twice is skipped the second time", async () => {
    const t = await setup();
    const d = await t.good();
    await t.push(d);
    await t.push(d);
    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ status: "done", saved: 1, seen: 1 });
    expect(t.stored.size).toBe(1);
  });

  it("crash after commit but before the cursor write: the replay is skipped by id", async () => {
    const t = await setup();
    const s1 = await t.push(await t.good());
    const s2 = await t.push(await t.good());
    const real = t.os.scratch.set;
    let armed = true;
    t.os.scratch.set = async (k: string, v: unknown) => {
      if (armed && k.startsWith("cursor:") && v === s2) {
        armed = false;
        throw new Error("crash");
      }
      return real(k, v);
    };
    await expect(t.mk().pollOnce()).rejects.toThrow("crash");
    expect(t.stored.size).toBe(2);
    expect(await t.keys.cursor(t.pk)).toBe(s1);

    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ status: "done", saved: 0, seen: 1 });
    expect(t.stored.size).toBe(2);
    expect(await t.keys.cursor(t.pk)).toBe(s2);
  });
});

describe("unknown (backend lost the registration)", () => {
  it("re-registers, zeroes the cursor, and the re-received items are not stored twice", async () => {
    const t = await setup();
    await t.push(await t.good());
    await t.push(await t.good());
    await t.mk().pollOnce();
    expect(t.stored.size).toBe(2);
    t.server.registered = false;
    t.server.gets.length = 0;
    const r = await t.mk().pollOnce();
    expect(t.server.keyPosts).toBe(1);
    expect(r).toMatchObject({ status: "done", saved: 0, seen: 2 });
    expect(t.stored.size).toBe(2);
    /* 第一次 404；重新登记后游标归零，所以没有 after */
    expect(t.server.gets).toEqual([`/h/1/inbox/${t.pk}?after=${t.server.items[1]?.seq}`, `/h/1/inbox/${t.pk}`]);
  });

  it("only one re-registration per poll: unknown again is returned as an error", async () => {
    const t = await setup();
    const f2 = (async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(200, {});
      return json(404, { err: "unknown" });
    }) as unknown as typeof fetch;
    const inbox = createInbox({
      att: attOf(),
      os: t.os,
      keys: t.keys,
      net: { ...t.net, fetch: f2 },
      labKeys: [{ key: "did:key:z6MkDummyLabKeyForTests", may: ["lab"] }],
      ingest: async () => "saved",
    });
    const r = await inbox.pollOnce();
    expect(r).toMatchObject({ status: "error", code: "unknown" });
  });
});

describe("drops (protocol 2.3 steps 1-3)", () => {
  it("counts and passes over what cannot be opened, is for someone else, or has a bad signature", async () => {
    const t = await setup();
    t.pushRaw(b64url(new Uint8Array(100).fill(1)));
    await t.push(await t.good({ uid: "b".repeat(64) }));
    await t.push(await t.good({ v: 2 }));
    await t.push(await t.labSigned(t.doc(), t.rogue));
    const last = await t.push(await t.good());
    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ status: "done", saved: 1, dropped: 4 });
    expect(await t.keys.drops(t.pk)).toBe(4);
    expect(await t.keys.cursor(t.pk)).toBe(last);
    expect(t.ingestLog).toHaveLength(1);
  });

  it("a ciphertext sealed to another public key is a drop", async () => {
    const t = await setup();
    const { x25519 } = await import("@noble/curves/ed25519.js");
    const other = b64url(x25519.getPublicKey(x25519.utils.randomSecretKey()));
    await t.push(await t.good(), other);
    const r = await t.mk().pollOnce();
    expect(r).toMatchObject({ dropped: 1, saved: 0 });
  });
});

describe("what ingest gets", () => {
  it("the parsed doc and the plaintext bytes as received (kept as the raw file)", async () => {
    const t = await setup();
    const d = await t.good();
    await t.push(d);
    const got: Array<{ doc: Doc; plain: Uint8Array }> = [];
    await t
      .mk({
        ingest: async (doc, plain) => {
          got.push({ doc, plain });
          return "saved";
        },
      })
      .pollOnce();
    expect(JSON.parse(new TextDecoder().decode(got[0]?.plain))).toEqual(d);
    expect(got[0]?.doc.id).toBe(d.id);
  });
});

describe("the state machine the UI subscribes to", () => {
  it("walks fetching, opening, verifying, saving per item with i/total, and ends in done", async () => {
    const t = await setup();
    await t.push(await t.good());
    await t.push(await t.good());
    const inbox = t.mk();
    expect(inbox.state()).toMatchObject({ phase: "idle", index: 0, total: 0 });
    await inbox.pollOnce();
    const trace = t.states.map((s) => `${s.phase}${s.total ? `:${s.index}/${s.total}` : ""}`);
    expect(trace).toEqual([
      "fetching",
      "opening:1/2",
      "verifying:1/2",
      "saving:1/2",
      "opening:2/2",
      "verifying:2/2",
      "saving:2/2",
      "done:2/2",
    ]);
    expect(inbox.state()).toMatchObject({ phase: "done", index: 2, total: 2 });
  });

  it("an empty inbox goes fetching then done, with no items", async () => {
    const t = await setup();
    const inbox = t.mk();
    await inbox.pollOnce();
    expect(t.states.map((s) => s.phase)).toEqual(["fetching", "done"]);
  });

  it("two overlapping polls share one run (same key, one at a time)", async () => {
    const t = await setup();
    await t.push(await t.good());
    const inbox = t.mk();
    const [a, b] = await Promise.all([inbox.pollOnce(), inbox.pollOnce()]);
    expect(a).toBe(b);
    expect(t.server.gets).toHaveLength(1);
  });

  it("a network error is reported, the state goes back to done, the cursor is untouched", async () => {
    const t = await setup();
    const inbox = createInbox({
      att: attOf(),
      os: t.os,
      keys: t.keys,
      net: {
        ...t.net,
        fetch: (async () => {
          throw new TypeError("offline");
        }) as unknown as typeof fetch,
      },
      labKeys: [{ key: "did:key:z6MkDummyLabKeyForTests", may: ["lab"] }],
      ingest: async () => "saved",
    });
    const r = await inbox.pollOnce();
    expect(r).toMatchObject({ status: "error", code: "network" });
    expect(inbox.state().phase).toBe("done");
  });
});

describe("no registered key, no polling", () => {
  it("does nothing and sends nothing when the scratch pad has no registered key", async () => {
    const os: FakeOs = await fakeOs();
    let sent = 0;
    const net = {
      fetch: (async () => {
        sent++;
        return json(200, {});
      }) as unknown as typeof fetch,
      base: "https://h",
      aud: "h",
    };
    const keys = createKeyStore(os, net);
    const inbox = createInbox({
      os,
      keys,
      net,
      att: attOf(),
      labKeys: [{ key: "did:key:z6MkDummyLabKeyForTests", may: ["lab"] }],
      ingest: async () => "saved",
    });
    expect(await inbox.pollOnce()).toMatchObject({ status: "nokey" });
    expect(sent).toBe(0);
    expect(os.store.size).toBe(0);
  });

  it("with an empty lab key list it asks nothing and drops nothing, so the cursor never moves past results it could not check", async () => {
    const t = await setup();
    await t.push(t.doc());
    let asked = 0;
    const inbox = createInbox({
      att: attOf(),
      os: t.os,
      keys: t.keys,
      net: {
        ...t.net,
        fetch: (async () => {
          asked++;
          return new Response("{}");
        }) as typeof fetch,
      },
      labKeys: [],
      ingest: async () => "saved",
    });
    expect(await inbox.pollOnce()).toMatchObject({ status: "unconfigured", dropped: 0, saved: 0 });
    expect(asked).toBe(0);
    expect(await t.keys.cursor(t.pk)).toBeNull();
    expect(await t.keys.drops(t.pk)).toBe(0);
  });

  it("a signed but malformed result is dropped, not retried forever, so it cannot block the results behind it", async () => {
    const t = await setup();
    await t.push(await t.good());
    await t.push(await t.good());
    let n = 0;
    const err = Object.assign(new Error("bad_result: id or src"), { code: "bad_result" });
    const inbox = t.mk({
      ingest: async () => {
        if (n++ === 0) throw err;
        return "saved";
      },
    });
    expect(await inbox.pollOnce()).toMatchObject({ status: "done", dropped: 1, saved: 1 });
  });
});

describe("pol: a result is addressed to the id in the person's code", () => {
  it("takes one to that id in any case, and drops one to another id, V0.2's identity id among them", async () => {
    const t = await setup();
    const polUid = "ab".repeat(32);
    await t.push(await t.good({ uid: polUid.toUpperCase() }));
    await t.push(await t.good({ uid: t.os.me().id }));
    await t.push(await t.good({ uid: "ef".repeat(32) }));
    const inbox = createInbox({
      att: attOf(),
      os: t.os,
      keys: t.keys,
      net: t.net,
      labKeys: [{ key: t.lab.did, may: ["lab"] }],
      ingest: async () => "saved",
      uids: async () => [polUid],
    });
    expect(await inbox.pollOnce()).toMatchObject({ status: "done", saved: 1, dropped: 2 });
  });
});
