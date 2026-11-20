import { describe, expect, test } from "vitest";
import {
  type AuditEntry,
  cityHost,
  DidResolver,
  fromHex,
  keyHistory,
  ResolveError,
  readDidDocument,
  wasKeyAt,
  zuFragment,
} from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("did.json");

describe("vectors/did.json: fragments", () => {
  for (const c of v.fragment) {
    test(c.fragment, () => expect(zuFragment(fromHex(c.public_key_hex))).toBe(c.fragment));
  }
});

describe("vectors/did.json: reading DID documents", () => {
  for (const c of v.documents.valid) {
    test(c.name, () => {
      const { did, keys, handles } = readDidDocument(c.document, c.did);
      expect({ did, keys, handles }).toEqual({ did: c.did, keys: c.keys, handles: c.handles });
    });
  }
  for (const c of v.documents.invalid) {
    test(c.name, () => expect(() => readDidDocument(c.document, c.did)).toThrow());
  }
});

describe("vectors/did.json: which keys count, and when", () => {
  for (const c of v.history) {
    test(c.name, () => {
      const did = c.log[0].did as string;
      const h = keyHistory(did, c.log as AuditEntry[]);
      expect(h.identity.keys).toEqual(c.keys);
      expect(h.identity.handles).toEqual(c.handles);
      expect(h.active).toBe(c.active);
      for (const k of c.checks) expect(wasKeyAt(h, k.pub, k.at), k.why).toBe(k.is_key);
    });
  }
});

// ------------------------------------------------------------ the resolver

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const replaced = v.history[0];
const T1 = "z6MktwupdmLXVVqTzCw4i46r4uGyosGXRnR3XjN4Zq7oMMsw";
const T2 = "z6MkiaMbhXHNA4eJVCCj8dbzKzTgYDKf6crKgHVHid1F1WCT";

/** A fake network: answers by URL, counts requests. */
function network(routes: Record<string, unknown | number | Error>) {
  const calls: string[] = [];
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const r = routes[url];
    if (r instanceof Error) throw r;
    if (typeof r === "number") return new Response("{}", { status: r });
    if (r === undefined) return new Response('{"message":"not found"}', { status: 404 });
    return new Response(JSON.stringify(r), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("DidResolver", () => {
  test("did:zu: reads the audit log from the directory, and caches it", async () => {
    const net = network({ [`https://plc.zuzalu.ink/${ALICE}/log/audit`]: replaced.log });
    // vectors/did.json's logs are unsigned samples of the log's shape, so their signatures are not checked here
    const r = new DidResolver({ fetch: net.fetch, checkLogs: false });
    expect(await r.isKeyOf(ALICE, T2, 0)).toBe(true);
    expect(await r.isKeyOf(ALICE, T1, 1794268800000)).toBe(true);
    expect((await r.identity(ALICE)).handles).toEqual(["alice.4seas.example"]);
    expect(net.calls).toHaveLength(1);
  });

  test("an unknown key is looked up afresh once the cached answer is old enough", async () => {
    let now = 0;
    const routes: Record<string, unknown> = { [`https://plc.zuzalu.ink/${ALICE}/log/audit`]: [replaced.log[0]] };
    const net = network(routes);
    const r = new DidResolver({ fetch: net.fetch, now: () => now, refreshMs: 10_000, checkLogs: false });
    expect(await r.isKeyOf(ALICE, T2, 0)).toBe(false); // not added yet
    routes[`https://plc.zuzalu.ink/${ALICE}/log/audit`] = replaced.log; // a new device's key is added
    now = 5_000;
    expect(await r.isKeyOf(ALICE, T2, 0)).toBe(false); // too soon to ask again
    now = 10_000;
    expect(await r.isKeyOf(ALICE, T2, 0)).toBe(true);
    expect(net.calls).toHaveLength(2);
  });

  test("a DID the directory has no log for has no current key; a directory that cannot be reached still throws", async () => {
    const none = new DidResolver({ fetch: network({}).fetch });
    expect(await none.isCurrentKey(ALICE, T1)).toBe(false);
    const down = network({ [`https://plc.zuzalu.ink/${ALICE}/log/audit`]: 503 });
    await expect(new DidResolver({ fetch: down.fetch }).isCurrentKey(ALICE, T1)).rejects.toBeInstanceOf(ResolveError);
  });

  test("by default, a log whose signatures do not check is not used", async () => {
    const net = network({ [`https://plc.zuzalu.ink/${ALICE}/log/audit`]: replaced.log });
    await expect(new DidResolver({ fetch: net.fetch }).identity(ALICE)).rejects.toMatchObject({
      failure: "unavailable",
      message: /does not check/,
    });
  });

  test("did:web: the current document only", async () => {
    const did = "did:web:user.example.com";
    const doc = { id: did, verificationMethod: [{ id: "#zu", type: "Multikey", controller: did, publicKeyMultibase: T1 }] };
    const net = network({ "https://user.example.com/.well-known/did.json": doc });
    const r = new DidResolver({ fetch: net.fetch });
    expect(await r.isKeyOf(did, T1, 0)).toBe(true);
    expect(await r.isKeyOf(did, T2, 0)).toBe(false);
  });

  test("did:web:localhost over plain HTTP only in development", async () => {
    const did = "did:web:localhost%3A8080";
    const doc = { id: did, verificationMethod: [{ id: "#zu", type: "Multikey", controller: did, publicKeyMultibase: T1 }] };
    const net = network({ "http://localhost:8080/.well-known/did.json": doc });
    await expect(new DidResolver({ fetch: net.fetch }).identity(did)).rejects.toMatchObject({ failure: "method" });
    expect((await new DidResolver({ fetch: net.fetch, dev: true }).identity(did)).keys).toEqual([T1]);
  });

  test("tells apart bad syntax, a method Zu does not accept, a DID that does not exist, and a failure to resolve", async () => {
    const net = network({ [`https://plc.zuzalu.ink/${ALICE}/log/audit`]: new Error("offline") });
    const r = new DidResolver({ fetch: net.fetch });
    const failure = (did: string) =>
      r.identity(did).then(
        () => "resolved",
        (e: unknown) => (e instanceof ResolveError ? e.failure : "other"),
      );
    expect(await failure("DID:zu:x")).toBe("syntax");
    expect(await failure("did:plc:ewvi7nxzyoun6zhxrhs64oiz")).toBe("method");
    expect(await failure("did:zu:q4cm5j2xk7hvn3oaz6t2wplb")).toBe("not-found");
    expect(await failure(ALICE)).toBe("unavailable");
  });

  test("a document that is not of the DID asked for is not used", async () => {
    const did = "did:web:user.example.com";
    const net = network({ "https://user.example.com/.well-known/did.json": { id: "did:web:other.example.com" } });
    await expect(new DidResolver({ fetch: net.fetch }).identity(did)).rejects.toMatchObject({ failure: "unavailable" });
  });

  test("wasKeyAt on its own", () => {
    const h = { identity: { did: ALICE, keys: [T2], handles: [], services: {} }, removedAt: new Map([[T1, 100]]) };
    expect(wasKeyAt(h, T1, 100n)).toBe(true);
    expect(wasKeyAt(h, T1, 101)).toBe(false);
  });
});

// ------------------------------------------------------------ services (zumind 0117, 0157)

describe("services: where a city's host is", () => {
  const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
  const op = (services: unknown, prev: string | null = null) => ({
    type: "plc_operation",
    rotationKeys: [],
    verificationMethods: {},
    alsoKnownAs: ["zu://zuchiangmai.com"],
    services,
    prev,
  });
  const entry = (operation: Record<string, unknown>, cid: string, createdAt: string): AuditEntry => ({
    did: CITY,
    operation,
    cid,
    nullified: false,
    createdAt,
  });

  test("the latest operation's services count: a city that moved is found at its new host", () => {
    const log = [
      entry(op({ pol: { type: "city", endpoint: "https://old.example" } }), "c1", "2026-11-01T00:00:00Z"),
      entry(
        op({ pol: { type: "city", endpoint: "https://zuchiangmai.com" }, ai: { type: "llm", endpoint: "https://ai.example" } }, "c1"),
        "c2",
        "2026-11-02T00:00:00Z",
      ),
    ];
    const h = keyHistory(CITY, log);
    expect(h.identity.services).toEqual({
      pol: { type: "city", endpoint: "https://zuchiangmai.com" },
      ai: { type: "llm", endpoint: "https://ai.example" },
    });
    expect(cityHost(h.identity)).toBe("https://zuchiangmai.com");
  });

  test("a tombstone leaves no services; a pol service that is not a city's is no city host", () => {
    const gone = keyHistory(CITY, [
      entry(op({ pol: { type: "city", endpoint: "https://zuchiangmai.com" } }), "c1", "2026-11-01T00:00:00Z"),
      entry({ type: "plc_tombstone", prev: "c1" }, "c2", "2026-11-02T00:00:00Z"),
    ]);
    expect(gone.identity.services).toEqual({});
    expect(cityHost(gone.identity)).toBeUndefined();
    expect(cityHost({ services: { pol: { type: "host", endpoint: "https://h.example" } } })).toBeUndefined();
    // Entries that are not a service with a type and an endpoint are left out.
    expect(keyHistory(CITY, [entry(op({ a: "x", b: { type: 1 }, c: null }), "c1", "2026-11-01T00:00:00Z")]).identity.services).toEqual({});
  });

  test("a DID document's service list: by the name after #, the first of a name counts", () => {
    const id = readDidDocument(
      {
        id: CITY,
        service: [
          { id: "#pol", type: "city", serviceEndpoint: "https://zuchiangmai.com" },
          { id: `${CITY}#ai`, type: "llm", serviceEndpoint: "https://ai.example" },
          { id: "#pol", type: "city", serviceEndpoint: "https://second.example" },
          { id: "did:zu:someoneelse#x", type: "y", serviceEndpoint: "https://z.example" },
          { id: "#map", type: "z", serviceEndpoint: { many: true } },
        ],
      },
      CITY,
    );
    expect(id.services).toEqual({
      pol: { type: "city", endpoint: "https://zuchiangmai.com" },
      ai: { type: "llm", endpoint: "https://ai.example" },
    });
    expect(cityHost(id)).toBe("https://zuchiangmai.com");
  });
});

test("a fetch passed in as it is is called as a plain function, as a browser's own fetch must be", async () => {
  const ALICE_DID = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
  const log = v.history[0]?.log as AuditEntry[];
  // A browser's fetch throws "Illegal invocation" when called with any `this` but the window (here: undefined or globalThis).
  const strict = async function (this: unknown, input: RequestInfo | URL): Promise<Response> {
    if (this !== undefined && this !== globalThis) throw new TypeError("Illegal invocation");
    return String(input).endsWith("/log/audit") ? Response.json(log) : new Response("{}", { status: 404 });
  } as typeof fetch;
  const r = new DidResolver({ fetch: strict, checkLogs: false });
  expect((await r.identity(ALICE_DID)).did).toBe(ALICE_DID);
});
