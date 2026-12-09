import { describe, expect, it } from "vitest";
import {
  ABSENT_MS,
  cleanLine,
  cleanText,
  type Manifest,
  openBundle,
  parseCatalog,
  parseManifest,
  planCatalog,
  sha256Hex,
} from "../src/client/lib/health/packs.ts";

const H = (c: string) => c.repeat(64);
const NOW = Date.UTC(2026, 11, 9, 4);

const pack = (over: Record<string, unknown> = {}) => ({
  id: "public.en",
  kind: "public",
  access: "public",
  status: "active",
  title: "Common Conditions",
  description: "Plain-language references.",
  publisher: { name: "PhysiMind Team", role: "team" },
  reviewed: true,
  reviewer: "owner",
  lang: "en",
  license: "CC-BY-4.0",
  version: 7,
  updated: "2026-12-01T10:00:00Z",
  manifest: { sha256: H("a"), bytes: 100 },
  bundle: { sha256: H("b"), bytes: 200 },
  withdrawnFiles: [H("c")],
  topics: [
    {
      id: "gout",
      title: "Gout",
      icd11: {
        code: "FA25",
        uri: "http://id.who.int/icd/release/11/mms/395622227",
        browser: "https://icd.who.int/browse/2026-01/mms/en#395622227",
        who: { en: "Gout", zh: "WHO zh" },
      },
      chapter: "15",
      metrics: ["14933-6", "2345-7", "bad"],
      bytes: 24120,
    },
  ],
  ...over,
});

const catalog = (packs: unknown[], over: Record<string, unknown> = {}) =>
  JSON.stringify({
    format: 1,
    notices: ["ICD-11 notice"],
    icd11Release: "2026-01",
    loinc: {
      version: "2.83",
      terms: { "14933-6": { name: "Urate [Moles/volume] in Serum or Plasma", status: "ACTIVE" }, bad: { name: "x" } },
    },
    topicNames: { gout: { en: "Gout", "zh-Hans": "\u75db\u98ce", aka: { en: ["Gouty arthritis"] } }, "Bad Id": { en: "x" } },
    chapters: [{ id: "15", uri: "http://id.who.int/icd/release/11/mms/1", who: { en: "Musculoskeletal", zh: "zh" } }],
    packs,
    ...over,
  });

describe("library catalog, manifest and bundle", () => {
  it("reads a catalog, keeps WHO data together, ignores unknown languages and fields, and treats reviewer as owner unless medical", () => {
    const r = parseCatalog(
      catalog([
        pack(),
        pack({ id: "public.zh-hant", lang: "zh-Hant" }),
        pack({ id: "expert.a.diet", kind: "expert", reviewed: true, reviewer: "medical", publisher: { name: "A", role: "dietitian" } }),
        pack({ id: "public.zh-hans", lang: "zh-Hans", reviewer: "medical", extra: 1 }),
        pack({ id: "expert.b.x", access: "invite" }),
        pack({ id: "public.en" }),
      ]),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.packs.map((p) => p.id)).toEqual(["public.en", "expert.a.diet", "public.zh-hans"]);
    const [en, expert, hans] = r.value.packs;
    expect(en).toMatchObject({ reviewed: true, reviewer: "owner", withdrawnFiles: [H("c")] });
    expect(expert).toMatchObject({ kind: "expert", reviewed: false, reviewer: null, publisher: { role: "dietitian" } });
    expect(hans).toMatchObject({ reviewer: "medical" });
    expect(en?.topics[0]).toEqual({
      id: "gout",
      title: "Gout",
      icd11: {
        code: "FA25",
        uri: "http://id.who.int/icd/release/11/mms/395622227",
        browser: "https://icd.who.int/browse/2026-01/mms/en#395622227",
        who: { en: "Gout", zh: "WHO zh" },
      },
      chapter: "15",
      metrics: [{ code: "14933-6", name: "Urate [Moles/volume] in Serum or Plasma" }],
      bytes: 24120,
    });
    expect(Object.keys(r.value.topicNames)).toEqual(["gout"]);
    expect(r.value.topicNames.gout?.aka).toEqual(["Gouty arthritis"]);
  });

  it("refuses a newer format, a catalog with no active library, and a link that is not WHO's", () => {
    expect(parseCatalog(catalog([pack()], { format: 2 }))).toEqual({ ok: false, why: "format" });
    expect(parseCatalog(catalog([pack({ status: "withdrawn" })]))).toEqual({ ok: false, why: "bad" });
    expect(parseCatalog(catalog([]))).toEqual({ ok: false, why: "bad" });
    expect(parseCatalog("<html>")).toEqual({ ok: false, why: "bad" });
    const r = parseCatalog(
      catalog([
        pack({ topics: [{ id: "gout", icd11: { code: "FA25", uri: "https://evil.example/x", who: {} }, chapter: "15" }] }),
        pack({ id: "public.zh-hans", lang: "zh-Hans", status: "withdrawn", manifest: undefined, bundle: undefined, version: undefined }),
      ]),
    );
    expect(r.ok && r.value.packs[0]?.topics[0]?.icd11).toBeNull();
    expect(r.ok && r.value.packs[1]).toMatchObject({ status: "withdrawn", version: 0 });
  });

  it("strips invisible and direction characters from every line it shows or sends", () => {
    const tag = String.fromCodePoint(0xe0041, 0xe0042);
    expect(cleanLine(`Gout‮ guide${tag}​\n  ok\u0085`)).toBe("Gout guide ok");
    expect(cleanText("a\r\nb⁦c⁩\td")).toBe("a\nbc\td");
    expect([...cleanLine("x".repeat(300))]).toHaveLength(200);
  });

  const manifest = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      format: 1,
      id: "public.en",
      kind: "public",
      access: "public",
      version: 7,
      status: "active",
      title: "Common Conditions",
      reviewed: false,
      lang: "en",
      license: "CC-BY-4.0",
      attribution: "PhysiMind Team, CC BY 4.0",
      topics: [{ id: "gout", title: "Gout", chapter: "15", metrics: [], bytes: 10 }],
      files: [{ path: "gout/overview.md", sha256: H("d"), bytes: 10, topic: "gout" }],
      bundle: { sha256: H("e"), bytes: 99 },
      withdrawn: [{ sha256: H("f"), path: "gout/old.md", reason: "Outdated", at: "2026-11-30T09:00:00Z" }],
      notices: [],
      sig: null,
      ...over,
    });

  it("checks that a manifest is the version the catalog named, that its files are safe and consistent, and keeps a LOINC code only with its name", () => {
    const ok = parseManifest(manifest(), { id: "public.en", version: 7 });
    expect(ok.ok && ok.value.withdrawn).toEqual([{ sha256: H("f"), path: "gout/old.md", reason: "Outdated" }]);
    const named = parseManifest(
      manifest({
        topics: [{ id: "gout", title: "Gout", chapter: "15", metrics: ["14933-6", "2345-7"], bytes: 10 }],
        loinc: { version: "2.83", terms: { "14933-6": { name: "Urate [Moles/volume] in Serum or Plasma", status: "ACTIVE" } } },
      }),
      { id: "public.en", version: 7 },
    );
    expect(named.ok && named.value.topics[0]?.metrics).toEqual([{ code: "14933-6", name: "Urate [Moles/volume] in Serum or Plasma" }]);
    expect(parseManifest(manifest(), { id: "public.en", version: 8 }).ok).toBe(false);
    expect(parseManifest(manifest(), { id: "public.zh-hans", version: 7 }).ok).toBe(false);
    expect(parseManifest(manifest({ format: 3 }), { id: "public.en", version: 7 })).toEqual({ ok: false, why: "format" });
    for (const path of ["../x.md", "/x.md", "a/../b.md", "A.md"])
      expect(
        parseManifest(manifest({ files: [{ path, sha256: H("d"), bytes: 1, topic: "gout" }] }), { id: "public.en", version: 7 }).ok,
      ).toBe(false);
    expect(
      parseManifest(manifest({ files: [{ path: "x.md", sha256: H("d"), bytes: 1, topic: "nope" }] }), { id: "public.en", version: 7 }).ok,
    ).toBe(false);
    expect(
      parseManifest(manifest({ files: [{ path: "x.md", sha256: H("f"), bytes: 1, topic: "gout" }] }), { id: "public.en", version: 7 }).ok,
    ).toBe(false);
  });

  it("opens a bundle only when its hash, size, order and every file hash match the manifest", async () => {
    const enc = new TextEncoder();
    const text = "# Gout\n\nUrate.";
    const fileSha = await sha256Hex(enc.encode(text));
    const body = (t: string, path = "gout/overview.md") =>
      enc.encode(JSON.stringify({ format: 1, id: "public.en", version: 7, files: [{ path, sha256: fileSha, text: t }] }));
    const good = body(text);
    const m = (bytes: Uint8Array): Promise<Manifest> =>
      sha256Hex(bytes).then((sha) => {
        const r = parseManifest(
          manifest({
            files: [{ path: "gout/overview.md", sha256: fileSha, bytes: text.length, topic: "gout" }],
            bundle: { sha256: sha, bytes: bytes.length },
          }),
          { id: "public.en", version: 7 },
        );
        if (!r.ok) throw new Error("manifest");
        return r.value;
      });
    const files = await openBundle(good, await m(good));
    expect(files?.map((f) => [f.sha256, f.topic, new TextDecoder().decode(f.raw)])).toEqual([[fileSha, "gout", text]]);
    const tampered = body("# Gout\n\nUrate!");
    expect(await openBundle(tampered, await m(tampered))).toBeNull();
    expect(await openBundle(good.slice(1), await m(good))).toBeNull();
    const moved = body(text, "gout/other.md");
    expect(await openBundle(moved, await m(moved))).toBeNull();
  });

  it("plans each held library from a valid catalog: withdraw, restore, update only upward, and wait a day before trusting an absence", () => {
    const r = parseCatalog(
      catalog([
        pack({ version: 9 }),
        pack({ id: "public.zh-hans", lang: "zh-Hans", status: "withdrawn" }),
        pack({ id: "expert.a.diet", kind: "expert", version: 2 }),
      ]),
    );
    if (!r.ok) throw new Error("catalog");
    const steps = planCatalog(
      [
        { id: "public.en", version: 7, state: "withdrawn", missing: NOW - 5 },
        { id: "public.zh-hans", version: 3, state: "active", missing: null },
        { id: "expert.a.diet", version: 5, state: "active", missing: null },
        { id: "expert.gone.a", version: 1, state: "active", missing: null },
        { id: "expert.gone.b", version: 1, state: "active", missing: NOW - ABSENT_MS + 1 },
        { id: "expert.gone.c", version: 1, state: "active", missing: NOW - ABSENT_MS },
      ],
      r.value,
      NOW,
    );
    expect(steps.map((s) => [s.id, s.state, s.missing, s.withdraw.length, s.update?.version ?? null])).toEqual([
      ["public.en", "active", null, 1, 9],
      ["public.zh-hans", "withdrawn", null, 0, null],
      ["expert.a.diet", "active", null, 1, null],
      ["expert.gone.a", "active", NOW, 0, null],
      ["expert.gone.b", "active", NOW - ABSENT_MS + 1, 0, null],
      ["expert.gone.c", "withdrawn", NOW - ABSENT_MS, 0, null],
    ]);
  });
});
