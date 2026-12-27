import { createCanvas } from "@napi-rs/canvas";
import type { ArchiveMaterialItem } from "@pol/app-kit/kinds";
import { blobRef, type Cid } from "@pol/zu";
import { expect, test } from "vitest";
import { createArticleDelivery } from "../src/article-delivery.ts";
import { warmPublicRecaps } from "../src/public-preview.ts";

function fixture() {
  const storage = new Map<string, Uint8Array>();
  const put = (bytes: Uint8Array) => {
    const cid = blobRef(bytes, "application/octet-stream").ref.toString();
    storage.set(cid, bytes);
    return cid;
  };
  const image = createCanvas(12, 8).toBuffer("image/png");
  const cover = put(image);
  const inline = put(createCanvas(7, 5).toBuffer("image/png"));
  const edition = (figures: object[]) => {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        lang: "en",
        title: "Writing",
        sections: [{ title: "First", paragraphs: [{ text: "Paragraph" }, ...figures.map((p) => ({ kind: "figure", text: "", ...p }))] }],
      }),
    );
    return { lang: "en", cid: put(bytes), size: bytes.length, key: "one", by: "writer" };
  };
  const proof = createArticleDelivery(
    async (id: Cid) => storage.get(id.toString()),
    undefined,
    undefined,
    (cid) => storage.has(cid.toString()),
  );
  return { storage, put, cover, inline, edition, proof };
}
test("startup verifies recent default recaps first, stops on invalidation and never caches visibility", async () => {
  const { storage, inline, edition } = fixture();
  const current = edition([{ cid: inline }]);
  const earlier = edition([]);
  const reads: string[] = [];
  const delivery = createArticleDelivery(
    async (cid) => {
      reads.push(cid.toString());
      return storage.get(cid.toString());
    },
    undefined,
    undefined,
    (cid) => storage.has(cid.toString()),
  );
  function recap(at: number, record: typeof current): ArchiveMaterialItem {
    const ref = `work:${at}`;
    return {
      id: ref,
      ref,
      source: "archive",
      kind: "text",
      workKind: "recap",
      title: "Writing",
      excerpt: "",
      fileCid: record.cid,
      fileMime: "application/json",
      size: record.size,
      tags: [],
      at,
      article: { workKey: ref, kind: "recap", pages: 0, from: [], articles: [{ ...record, lang: "fr", cid: "other" }, record] },
    };
  }
  const blocks = [recap(1, earlier), recap(2, current)].map((item) => ({ id: item.id, item }));
  await warmPublicRecaps({ blocks, materials: [] }, delivery, () => !reads.length);
  expect(reads).toEqual([current.cid, inline]);
  const selection = { current, pages: 0, photos: new Map(), slides: new Map() };
  expect((await delivery.resolve(selection))?.images.size).toBe(1);
  expect(reads).toEqual([current.cid, inline]);
  storage.delete(inline);
  expect(await delivery.resolve(selection)).toBeUndefined();
  expect(reads).toEqual([current.cid, inline, inline]);
});

test("a missing file keeps the previous edition visible until readback succeeds", async () => {
  const { storage, cover, inline, edition, proof } = fixture();
  const old = edition([]);
  const current = edition([{ photo: "photo", cid: inline }]);
  const data = storage.get(inline);
  if (!data) throw Error("missing fixture");
  storage.delete(inline);
  const check = () =>
    proof.resolve({ current, cover, prior: [{ ref: old, cover }], photos: new Map([["photo", inline]]), slides: new Map() });
  expect((await check())?.ref.cid).toBe(old.cid);
  storage.set(inline, data);
  const result = await check();
  expect(result?.ref.cid).toBe(current.cid);
  expect(result?.images.get(cover)).toMatchObject({ w: 12, h: 8 });
  expect(result?.images.get(inline)).toMatchObject({ w: 7, h: 5 });
  storage.delete(inline);
  expect((await check())?.ref.cid).toBe(old.cid);
  storage.delete(old.cid);
  expect(await check()).toBeUndefined();
});
test("a deleted photo, incomplete body, corrupt file or wrong CID cannot be published", async () => {
  const { storage, cover, inline, edition, proof, put } = fixture();
  const resolve = (current: ReturnType<typeof edition>) => proof.resolve({ current, cover, photos: new Map(), slides: new Map() });
  expect(await resolve(edition([{ photo: "removed", cid: inline }]))).toBeUndefined();
  expect(await resolve(edition([{ slide: 9 }]))).toBeUndefined();
  expect(await resolve(edition([{}]))).toBeUndefined();
  const broken = put(new Uint8Array([1, 2, 3]));
  expect(await resolve(edition([{ cid: broken }]))).toBeUndefined();
  const wrong = storage.get(cover);
  if (!wrong) throw Error("missing fixture");
  storage.set(inline, wrong);
  expect(await resolve(edition([{ cid: inline }]))).toBeUndefined();
});

test("the same bytes cannot be offered under an unrelated language", async () => {
  const { edition, proof } = fixture();
  const en = edition([]);
  const select = (lang: string) => proof.resolve({ current: { ...en, lang }, photos: new Map(), slides: new Map() });
  expect((await select("en"))?.ref.cid).toBe(en.cid);
  expect(await select("zh-Hans")).toBeUndefined();
});

test("approved repairs are limited to the edition and a currently public photo", async () => {
  const { storage, inline, edition } = fixture();
  const current = edition([{ photo: "lost" }]);
  const proof = createArticleDelivery(
    async (cid) => storage.get(cid.toString()),
    undefined,
    async (body, photo) => (body === current.cid && photo === "lost" ? inline : undefined),
  );
  const select = (photos: Map<string, string>) => proof.resolve({ current, photos, slides: new Map() });
  expect(await select(new Map())).toBeUndefined();
  expect((await select(new Map([[inline, inline]])))?.photos.get("lost")).toBe(inline);
  expect(await select(new Map())).toBeUndefined();
});

test("a previous edition resolves the original deck, never the candidate's page", async () => {
  const { storage, cover, inline, edition } = fixture();
  const prior = edition([{ slide: 2 }]);
  const current = edition([{ photo: "missing" }]);
  const proof = createArticleDelivery(
    async (cid) => storage.get(cid.toString()),
    async (deck, page) => (deck === "old" && page === 2 ? inline : undefined),
  );
  const resolved = await proof.resolve({
    current,
    slides: new Map([[2, cover]]),
    photos: new Map(),
    deck: "new",
    prior: [{ ref: prior, deck: "old" }],
  });
  expect(resolved?.slides.get(2)).toBe(inline);
});

test("delivery diagnostics distinguish missing bytes, failed reads, corruption, decode errors and recovery", async () => {
  const { storage, inline, edition, put } = fixture();
  const current = edition([{ cid: inline }]);
  const original = storage.get(inline);
  if (!original) throw Error("missing fixture");
  const reports: string[] = [];
  let unreadable = false;
  const delivery = createArticleDelivery(
    async (cid) => {
      if (unreadable && cid.toString() === inline) throw Error("failed read");
      return storage.get(cid.toString());
    },
    undefined,
    undefined,
    (cid) => storage.has(cid.toString()),
    (id, stage, pos) => {
      expect(id.length).toBeLessThan(current.cid.length);
      reports.push(`${stage}/${pos}`);
    },
  );
  const check = (ref = current) => delivery.resolve({ current: ref, photos: new Map(), slides: new Map() });
  storage.delete(inline);
  await check();
  await check();
  unreadable = true;
  await check();
  unreadable = false;
  storage.set(inline, new Uint8Array([5]));
  await check();
  storage.set(inline, original);
  expect((await check())?.ref.cid).toBe(current.cid);
  await check();
  await check(edition([{ cid: put(new Uint8Array([1, 2, 3])) }]));
  await check(edition([{ photo: "gone" }]));
  expect(reports).toEqual(["missing/1", "read/1", "integrity/1", "recovered/-1", "decode/1", "reference/1"]);
});
