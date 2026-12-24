import { describe, expect, it } from "vitest";
import {
  addDoc,
  initLibrary,
  listPacks,
  loadCatalog,
  packBegin,
  packDone,
  packDrop,
  packMembers,
  packRemove,
  packSetState,
  saveCatalog,
  searchLibrary,
} from "../src/client/lib/health/db/library.ts";
import { sha256Hex } from "../src/client/lib/health/packs.ts";
import {
  applyCatalog,
  fetchCatalog,
  installPack,
  LIB_PATH,
  type PackRpc,
  syncLibrary,
  withdrawnLookup,
} from "../src/client/library/pack-flow.ts";
import { nodeDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 9, 4);
const enc = new TextEncoder();
const BASE = "https://api.example";

const rpcOf = (db: ReturnType<typeof nodeDb>, now = () => NOW): PackRpc => ({
  libPacks: async () => listPacks(db),
  libCatalog: async () => loadCatalog(db),
  libSaveCatalog: async (a) => saveCatalog(db, a.body, now()),
  libPackBegin: async (a) => packBegin(db, { ...a, now: now() }),
  libPackFile: async (a) => addDoc(db, { ...a, now: now() }).parts,
  libPackMembers: async (a) => packMembers(db, a.pack),
  libPackDone: async (a) => packDone(db, { ...a, now: now() }),
  libPackState: async (a) => packSetState(db, a),
  libPackDrop: async (a) => packDrop(db, a),
  libPackRemove: async (a) => packRemove(db, a.id),
  libSubs: async () => [],
});

interface File {
  path: string;
  topic: string;
  text: string;
}

async function server(version: number, files: File[], over: { withdrawn?: string[]; mark?: boolean; tamper?: boolean } = {}) {
  const blobs = new Map<string, Uint8Array>();
  const put = async (b: Uint8Array) => {
    const sha = await sha256Hex(b);
    blobs.set(sha, b);
    return { sha256: sha, bytes: b.length };
  };
  const shaOf = async (t: string) => sha256Hex(enc.encode(t));
  const bundleFiles = await Promise.all(files.map(async (f) => ({ path: f.path, sha256: await shaOf(f.text), text: f.text })));
  if (over.tamper && bundleFiles[0]) bundleFiles[0].text += "!";
  const bundle = await put(enc.encode(JSON.stringify({ format: 1, id: "public.en", version, files: bundleFiles })));
  const topics = [...new Set(files.map((f) => f.topic))].map((id) => ({ id, title: id, chapter: "15", metrics: [], bytes: 1 }));
  const manifest = await put(
    enc.encode(
      JSON.stringify({
        format: 1,
        id: "public.en",
        kind: "public",
        access: "public",
        version,
        status: "active",
        title: "Common",
        reviewed: false,
        lang: "en",
        license: "CC-BY-4.0",
        topics,
        files: await Promise.all(
          files.map(async (f) => ({ path: f.path, sha256: await shaOf(f.text), bytes: enc.encode(f.text).length, topic: f.topic })),
        ),
        bundle,
        withdrawn: [],
        notices: [],
      }),
    ),
  );
  const index = JSON.stringify({
    format: 1,
    notices: [],
    packs: [
      {
        id: "public.en",
        kind: "public",
        access: "public",
        status: "active",
        title: "Common",
        publisher: { name: "Team", role: "team" },
        reviewed: false,
        lang: "en",
        license: "CC-BY-4.0",
        version,
        manifest,
        bundle,
        withdrawnFiles: over.withdrawn ?? [],
        topics,
      },
    ],
  });
  const seen: string[] = [];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    seen.push(`${u.replace(BASE + LIB_PATH, "")} ${init?.credentials ?? ""}`);
    const headers = over.mark === false ? {} : { "X-Zu-Lib": "1" };
    if (u === `${BASE}${LIB_PATH}/index`) return new Response(index, { status: 200, headers });
    const b = blobs.get(u.split("/b/")[1] ?? "");
    return b
      ? new Response(new Blob([new Uint8Array(b)]), { status: 200, headers })
      : new Response('{"err":"unknown"}', { status: 404, headers });
  };
  return { net: { fetch: fetchFn as typeof fetch, base: BASE }, seen, shaOf };
}

const GOUT = { path: "gout/overview.md", topic: "gout", text: "# Gout\n\nAllopurinol lowers urate." };
const DIET = { path: "gout/diet.md", topic: "gout", text: "# Diet\n\nCherries and purines." };
const LIPID = { path: "lipids/ldl.md", topic: "lipids", text: "# Lipids\n\nLDL cholesterol targets." };

describe("installing and updating a library", () => {
  it("installs only the picked diseases from one whole bundle, with every request free of credentials", async () => {
    const db = nodeDb();
    initLibrary(db);
    const rpc = rpcOf(db);
    const s = await server(1, [GOUT, LIPID]);
    const cat = await fetchCatalog(s.net);
    if (!cat.ok) throw new Error(cat.why);
    const p = cat.catalog.packs[0];
    if (!p) throw new Error("pack");
    expect(await installPack(rpc, s.net, p, ["gout"])).toEqual({ ok: true, files: 1 });
    expect(listPacks(db)[0]).toMatchObject({ id: "public.en", state: "active", version: 1, docs: 1 });
    expect(searchLibrary(db, [["allopurinol"]])).toHaveLength(1);
    expect(searchLibrary(db, [["LDL"]])).toEqual([]);
    expect(s.seen.every((x) => x.endsWith(" omit"))).toBe(true);
    expect(s.seen.filter((x) => x.startsWith("/b/"))).toHaveLength(2);
  });

  it("updates to a newer version, dropping files that left it and adding new ones, and applies withdrawals from the catalog alone", async () => {
    const db = nodeDb();
    initLibrary(db);
    const rpc = rpcOf(db);
    const v1 = await server(1, [GOUT, LIPID]);
    const c1 = await fetchCatalog(v1.net);
    if (!c1.ok || !c1.catalog.packs[0]) throw new Error("catalog");
    await installPack(rpc, v1.net, c1.catalog.packs[0], "all");
    const v3 = await server(3, [DIET, LIPID], { withdrawn: [await v1.shaOf(LIPID.text)] });
    const c3 = await fetchCatalog(v3.net);
    if (!c3.ok) throw new Error("catalog");
    const steps = await applyCatalog(rpc, c3.body, c3.catalog, NOW);
    expect(steps[0]?.update?.version).toBe(3);
    expect(searchLibrary(db, [["LDL"]])).toEqual([]);
    if (!steps[0]?.update) throw new Error("update");
    expect(await installPack(rpc, v3.net, steps[0].update, "all")).toMatchObject({ ok: true });
    expect(listPacks(db)[0]).toMatchObject({ version: 3, state: "active" });
    expect(searchLibrary(db, [["LDL"]])).toEqual([]);
    expect(searchLibrary(db, [["allopurinol"]])).toEqual([]);
    expect(searchLibrary(db, [["cherries"]])).toHaveLength(1);
    expect(loadCatalog(db)?.body).toBe(c3.body);
  });

  it("refuses a catalog without the library marker and a bundle that does not match, leaving the library hidden until a good install", async () => {
    const db = nodeDb();
    initLibrary(db);
    const rpc = rpcOf(db);
    expect(await fetchCatalog((await server(1, [GOUT], { mark: false })).net)).toEqual({ ok: false, why: "offline" });
    const bad = await server(1, [GOUT], { tamper: true });
    const cat = await fetchCatalog(bad.net);
    if (!cat.ok || !cat.catalog.packs[0]) throw new Error("catalog");
    expect(await installPack(rpc, bad.net, cat.catalog.packs[0], "all")).toEqual({ ok: false, why: "bad" });
    expect(listPacks(db)[0]).toMatchObject({ state: "installing" });
    expect(searchLibrary(db, [["allopurinol"]])).toEqual([]);
    const good = await server(1, [GOUT]);
    const again = await fetchCatalog(good.net);
    if (!again.ok || !again.catalog.packs[0]) throw new Error("catalog");
    expect(await installPack(rpc, good.net, again.catalog.packs[0], "all")).toMatchObject({ ok: true });
    expect(searchLibrary(db, [["allopurinol"]])).toHaveLength(1);
  });
});

describe("keeping the library in step with the person's subscriptions", () => {
  const setup = (subs: { pack: string; picked: "all" | string[] | null }[], clock = { now: NOW }) => {
    const db = nodeDb();
    initLibrary(db);
    const rpc: PackRpc = { ...rpcOf(db, () => clock.now), libSubs: async () => subs };
    return { db, rpc, clock };
  };

  it("installs what is subscribed, then changes the picked diseases and follows a newer version", async () => {
    const subs: { pack: string; picked: "all" | string[] | null }[] = [{ pack: "public.en", picked: ["gout"] }];
    const { db, rpc, clock } = setup(subs);
    const v1 = await server(1, [GOUT, LIPID]);
    expect(await syncLibrary(rpc, v1.net, clock.now)).toEqual({ fetched: true, installed: ["public.en"], removed: [], failed: [] });
    expect(searchLibrary(db, [["LDL"]])).toEqual([]);
    expect(await syncLibrary(rpc, v1.net, clock.now)).toEqual({ fetched: false, installed: [], removed: [], failed: [] });
    subs[0] = { pack: "public.en", picked: "all" };
    expect((await syncLibrary(rpc, v1.net, clock.now)).installed).toEqual(["public.en"]);
    expect(searchLibrary(db, [["LDL"]])).toHaveLength(1);
    const v2 = await server(2, [GOUT, DIET, LIPID]);
    expect((await syncLibrary(rpc, v2.net, clock.now, { autoOff: new Set(["public.en"]) })).installed).toEqual([]);
    clock.now += 86_400_000;
    expect(await syncLibrary(rpc, v2.net, clock.now)).toEqual({ fetched: true, installed: ["public.en"], removed: [], failed: [] });
    expect(listPacks(db)[0]).toMatchObject({ version: 2, docs: 3 });
  });

  it("keeps a withdrawn file out without downloading again, and changes the picked diseases within the held version when updates are off", async () => {
    const subs: { pack: string; picked: "all" | string[] | null }[] = [{ pack: "public.en", picked: "all" }];
    const { db, rpc, clock } = setup(subs);
    const v1 = await server(1, [GOUT, LIPID]);
    await syncLibrary(rpc, v1.net, clock.now);
    subs[0] = { pack: "public.en", picked: ["gout"] };
    const v2 = await server(2, [GOUT, DIET, LIPID]);
    const both = {
      base: BASE,
      fetch: (async (u: string | URL | Request, i?: RequestInit) => {
        const r = await v2.net.fetch(u, i);
        return r.status === 404 ? v1.net.fetch(u, i) : r;
      }) as typeof fetch,
    };
    expect((await syncLibrary(rpc, both, clock.now, { force: true, autoOff: new Set(["public.en"]) })).installed).toEqual(["public.en"]);
    expect(listPacks(db)[0]).toMatchObject({ version: 1, docs: 1 });
    expect(searchLibrary(db, [["cherries"]])).toEqual([]);
    subs[0] = { pack: "public.en", picked: "all" };
    const gone = await server(1, [GOUT, LIPID], { withdrawn: [await v1.shaOf(LIPID.text)] });
    expect((await syncLibrary(rpc, gone.net, clock.now, { force: true })).installed).toEqual([]);
    expect(searchLibrary(db, [["LDL"]])).toEqual([]);
    const again = await syncLibrary(rpc, gone.net, clock.now, { force: true });
    expect(again.installed).toEqual([]);
    expect(gone.seen.filter((x) => x.includes("/b/"))).toEqual([]);
  });

  it("a storage error on one library is reported and the rest of the sync goes on", async () => {
    const { db, rpc } = setup([
      { pack: "public.en", picked: "all" },
      { pack: "public.old", picked: null },
    ]);
    packBegin(db, { id: "public.old", kind: "public", version: 1, manifest: "{}", now: NOW });
    const broken: PackRpc = { ...rpc, libPackDone: () => Promise.reject(new Error("disk full")) };
    expect(await syncLibrary(broken, (await server(1, [GOUT])).net, NOW)).toEqual({
      fetched: true,
      installed: [],
      removed: ["public.old"],
      failed: [{ id: "public.en", why: "save" }],
    });
  });

  it("a failed look at the withdrawn files keeps the last answer and looks again next time", async () => {
    let clock = NOW;
    let up = true;
    let asked = 0;
    const gone = withdrawnLookup(
      { libWithdrawn: () => (asked++, up ? Promise.resolve({ a: "Gout" }) : Promise.reject(new Error("busy"))) },
      () => clock,
    );
    expect(await gone("a")).toBe("Gout");
    up = false;
    clock += 300_001;
    expect(await gone("a")).toBe("Gout");
    expect(await gone("a")).toBe("Gout");
    expect(asked).toBe(3);
    up = true;
    expect(await gone("b")).toBeNull();
    expect(await gone("b")).toBeNull();
    expect(asked).toBe(4);
  });

  it("removes a library once it is unsubscribed, even offline, and keeps the person's own files", async () => {
    const subs: { pack: string; picked: "all" | string[] | null }[] = [{ pack: "public.en", picked: "all" }];
    const { db, rpc, clock } = setup(subs);
    const v1 = await server(1, [GOUT]);
    await syncLibrary(rpc, v1.net, clock.now);
    addDoc(db, { sha: "a".repeat(64), name: "Mine", raw: enc.encode("# Mine\n\nAllopurinol notes."), now: NOW });
    subs[0] = { pack: "public.en", picked: null };
    const offline = { fetch: (async () => Promise.reject(new Error("offline"))) as typeof fetch, base: BASE };
    expect(await syncLibrary(rpc, offline, clock.now, { force: true })).toEqual({
      fetched: false,
      installed: [],
      removed: ["public.en"],
      failed: [],
    });
    expect(listPacks(db)).toEqual([]);
    expect(searchLibrary(db, [["allopurinol"]]).map((h) => h.pack)).toEqual(["user"]);
  });
});
