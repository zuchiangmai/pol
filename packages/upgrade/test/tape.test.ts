// Recordings and the archive's files, from a small made-up V0.2 city with
// fresh keys: a take converts to what V0.2's player displayed (fixes, a
// coordinator's filled-in sentences, the recorder's own winning at the same
// moment), what V0.3 cannot hold is cut and said, a file's bytes are named by
// CID and referred to as a blob only when V0.2 kept them, and the city's
// reading has an entry for each.

import { readFileSync } from "node:fs";
import { Parts, Takes, Texts } from "@pol/app-kit";
import { base64Encode, randomSecretKey, secretKeySigner, sha256, toHex, utf8, type ValueMap } from "@pol/zu";
import { beforeAll, expect, test } from "vitest";
import { type Conversion, type ConvertContext, convert } from "../src/convert.ts";
import { inlinePictures } from "../src/convert-tape.ts";
import { collect, type Line, withheld } from "../src/corpus.ts";
import { WRITES } from "../src/device.ts";
import { asBody, blobCidOf, standIn } from "../src/records.ts";
import { type Entry, fingerprint, identityOf, signV3 } from "../src/v02.ts";

const T0 = 1_760_000_000_000;
const CITY = "c".repeat(64);
const CITY_DID = "did:zu:cccccccccccccccccccccccc";

interface Person {
  readonly signer: ReturnType<typeof secretKeySigner>;
  readonly id: string;
}
const person = (): Person => {
  const signer = secretKeySigner(randomSecretKey());
  return { signer, id: identityOf(`did:key:${signer.pub}`) };
};

let lines: Line[];
const ids: Record<string, string> = {};
let host: Person;
let recorder: Person;
let coordinator: Person;
let stranger: Person;
const kept = toHex(sha256(utf8("the first five minutes")));
const lost = toHex(sha256(utf8("the second five minutes")));
const doc = toHex(sha256(utf8("a pdf")));
const picture = utf8("a small picture");

beforeAll(async () => {
  host = person();
  recorder = person();
  coordinator = person();
  stranger = person();
  lines = [];
  let clock = T0;
  const put = async (name: string, who: Person, type: string, body: unknown, links: string[] = [], tag = `polis:${CITY.slice(0, 16)}`) => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    ids[name] = fingerprint(entry);
    lines.push({ tag, raw: JSON.stringify(await signV3(who.signer, entry)) });
    return ids[name] as string;
  };
  const event = await put("event", host, "ev/event", { polis: CITY, title: "开幕夜", start: T0, end: T0 + 7_200_000, tz: "UTC" });
  await put("event-edit", host, "ev/edit", { title: "开幕之夜" }, [event]);
  const et = `ev:${event.slice(0, 16)}`;
  const take = await put(
    "take",
    recorder,
    "tape/take",
    { mime: "audio/webm", started: T0 + 1000, cap: "did:key:zCap", tr: "en" },
    [event],
    et,
  );
  await put(
    "part-0",
    recorder,
    "tape/part",
    { n: 0, file: kept, size: 22, t0: 0, dur: 300_000, mime: "audio/webm", lv: "123" },
    [take],
    et,
  );
  await put(
    "part-1",
    recorder,
    "tape/part",
    { n: 1, file: lost, size: 23, t0: 300_000, dur: 120_500.4, mime: "audio/webm", lv: "45x6" },
    [take],
    et,
  );
  await put("part-1-again", recorder, "tape/part", { n: 1, file: kept, size: 1, t0: 0, dur: 1, mime: "audio/webm", lv: "" }, [take], et);
  await put(
    "part-stranger",
    stranger,
    "tape/part",
    { n: 2, file: kept, size: 1, t0: 420_000, dur: 1, mime: "audio/webm", lv: "" },
    [take],
    et,
  );
  await put(
    "text-1",
    recorder,
    "tape/text",
    {
      segs: [
        { t: 1000, d: 2000, sp: "1", text: "大家好" },
        { t: 5000, d: 1000, sp: "2", text: "说错的话" },
        { t: 9000, d: 1000, sp: "1", text: "要删掉的一句" },
      ],
      tr: "Hello everyone",
    },
    [take],
    et,
  );
  // A coordinator fills in what the recorder missed; the recorder's sentence wins at the same moment.
  await put(
    "text-filled",
    coordinator,
    "tape/text",
    {
      segs: [
        { t: 5000, d: 1000, sp: "", text: "补的同一句" },
        { t: 400_000, d: 3000, sp: "2-1", text: "补上的一句" },
      ],
    },
    [take],
    et,
  );
  await put("text-stranger", stranger, "tape/text", { segs: [{ t: 7000, d: 1000, sp: "", text: "外人写的" }] }, [take], et);
  await put("fix", recorder, "tape/fix", { t: 5000, text: "改好的话" }, [take], et);
  await put("fix-empty", recorder, "tape/fix", { t: 9000, text: "  " }, [take], et);
  await put("who", recorder, "tape/who", { sp: "1", name: "主持人" }, [take], et);
  await put("tr", coordinator, "tape/tr", { lang: "en", segs: [{ t: 1000, of: "00000000", text: "Hi all" }] }, [take], et);
  await put("mark", recorder, "tape/mark", { t: 65_000.6 }, [take], et);
  await put("end", recorder, "tape/end", {}, [take], et);
  const audio = await put("audio", recorder, "arc/block", { kind: "audio", title: "录音 · 开幕夜", take, dur: 421_000 }, [take]);
  await put("audio-in", recorder, "arc/connect", {}, [event, audio]);

  // Files in the archive: a picture by hash (not kept), one written into the record, a document (kept).
  await put("image", recorder, "arc/block", { kind: "image", title: "", file: lost, type: "image/png", size: 23, w: 640, h: 480 });
  await put("inline", host, "arc/block", {
    kind: "image",
    title: "手绘",
    src: `data:image/png;base64,${base64Encode(picture)}`,
    w: 10,
    h: 10,
  });
  const pdf = { file: doc, size: 5, type: "application/pdf", name: "讲稿.pdf" };
  const file = await put("file", recorder, "arc/block", {
    kind: "file",
    title: "讲稿",
    pages: 3,
    files: [pdf],
    file: lost,
    type: "image/png",
    size: 23,
    w: 100,
    h: 141,
  });
  await put("file-in", recorder, "arc/connect", {}, [event, file]);
  await put("file-edit", recorder, "arc/edit", { body: "会上发的讲稿", sharer: { who: "讲者", url: "https://example.org/s" } }, [file]);
  await put("qa", host, "arc/block", { kind: "qa", title: "问", body: "一个问题", ups: 2, done: false });
});

const context = (successor: (id: string) => string | undefined): ConvertContext => {
  const corpus = collect(lines);
  return {
    city: CITY,
    cityDid: CITY_DID,
    successor,
    withheld: withheld(corpus),
    kept: (hash) => (hash === kept || hash === doc ? 5 : undefined),
    coordinators: new Set([coordinator.id]),
  };
};
const one = (done: readonly Conversion[], type: string): Conversion => {
  const found = done.filter((x) => x.type === type);
  expect(found).toHaveLength(1);
  return found[0] as Conversion;
};

test("a take converts to what V0.2 displayed, its files named by CID, what V0.3 cannot hold cut and said", () => {
  const plan = convert(collect(lines), context(standIn));
  const takeKey = `v02-${ids.take}`;
  const takeRef = `${standIn(recorder.id)}~${takeKey}`;
  const take = one(plan.done, "tape/take");
  expect(take).toMatchObject({ author: recorder.id, key: takeKey, from: [ids.take, ids.end] });
  expect(take.body).toEqual({
    event: `${standIn(host.id)}~v02-${ids.event}`,
    // The name V0.2 showed for a take: its event's title, as the event's host last left it.
    title: "开幕之夜",
    start: T0 + 1000,
    end: expect.any(Number),
    mime: "audio/webm",
    tr: "en",
    v02: { id: ids.take, at: expect.any(Number), cut: ["cap"] },
  });
  expect(Takes.fits(take.body)).toBe(true);
  // Speaker names and translations by sentence are records of their own (zumind 0166), about the take.
  const whos = plan.done.filter((x) => x.type === "tape/speaker");
  expect(whos.length).toBeGreaterThan(0);
  for (const w of whos) expect(w.body).toMatchObject({ take: takeRef, sp: expect.any(String), name: expect.any(String) });
  const trs = plan.done.filter((x) => x.type === "tape/translation");
  expect(trs.length).toBeGreaterThan(0);
  for (const tr of trs) expect(tr.body).toMatchObject({ take: takeRef, lang: expect.any(String), segs: expect.any(Array) });

  // The recorder's parts only, the first of each number; the bytes by CID, a blob only where V0.2 kept them.
  const parts = plan.done.filter((x) => x.type === "tape/part").sort((a, b) => (a.body.n as number) - (b.body.n as number));
  expect(parts.map((p) => [p.key, p.body.n, p.body.file, p.body.dur, p.body.lv, p.body.blob !== undefined])).toEqual([
    [`${takeKey}-p0`, 0, blobCidOf(kept).toString(), 300_000, "123", true],
    [`${takeKey}-p1`, 1, blobCidOf(lost).toString(), 120_500, "456", false],
  ]);
  for (const p of parts) expect(Parts.fits(p.body)).toBe(true);
  expect(parts[0]?.body.take).toBe(takeRef);

  // The transcript as V0.2 displayed it: fixed, emptied sentences gone, the coordinator's filling the gaps.
  const firstAt = (x: Conversion): number => ((x.body.segs as ValueMap[])[0]?.t as number) ?? 0;
  const texts = plan.done.filter((x) => x.type === "tape/text").sort((a, b) => firstAt(a) - firstAt(b));
  expect(texts.map((x) => [x.key, x.from])).toEqual([
    [`v02-${ids["text-1"]}`, [ids["text-1"], ids.fix]],
    [`v02-${ids["text-filled"]}`, [ids["text-filled"]]],
  ]);
  const shown = texts.flatMap((x) => (x.body.segs as ValueMap[]).map((s) => [s.t, s.sp, s.text]));
  expect(shown).toEqual([
    [1000, "1", "大家好"],
    [5000, "2", "改好的话"],
    [400_000, "2-1", "补上的一句"],
  ]);
  expect(texts[0]?.body.tr).toBe("Hello everyone");
  for (const x of texts) expect(Texts.fits(x.body)).toBe(true);
  expect(one(plan.done, "tape/mark").body).toEqual({ take: takeRef, at: 65_001, v02: { id: ids.mark, at: expect.any(Number) } });

  // The take in the archive: the note 录制 writes for a finished take, in its event.
  const note = plan.done.find((x) => x.type === "arc/item" && x.key === `tape-${takeKey}`);
  expect(note?.body).toMatchObject({
    kind: "note",
    title: "录音 · 开幕夜",
    text: "时长 07:01\n\n01:05 重点",
    event: `${standIn(host.id)}~v02-${ids.event}`,
    tags: ["录制"],
  });
});

test("pictures and documents become arc/file with their bytes by CID; live questions become arc/question", () => {
  const plan = convert(collect(lines), context(standIn));
  const files = plan.done.filter((x) => x.type === "arc/file");
  expect(new Set(files.map((x) => x.from[0]))).toEqual(new Set([ids.file, ids.image, ids.inline]));
  const image = files.find((x) => x.from[0] === ids.image)?.body;
  expect(image).toMatchObject({
    kind: "image",
    title: "图片",
    w: 640,
    h: 480,
    file: { cid: blobCidOf(lost).toString(), type: "image/png", size: 23 },
  });
  expect(((image?.file ?? {}) as ValueMap).blob).toBeUndefined();
  const inline = files.find((x) => x.from[0] === ids.inline)?.body;
  const hash = toHex(sha256(picture));
  expect(inline).toMatchObject({ kind: "image", title: "手绘", file: { cid: blobCidOf(hash).toString(), size: picture.length } });
  expect(((inline?.file ?? {}) as ValueMap).blob).toBeDefined();
  expect([...inlinePictures(collect(lines), new Map()).keys()]).toEqual([hash]);
  const file = files.find((x) => x.from[0] === ids.file)?.body;
  expect(file).toMatchObject({
    kind: "file",
    title: "讲稿",
    about: "会上发的讲稿",
    pages: 3,
    sharer: { who: "讲者", url: "https://example.org/s" },
    file: { cid: blobCidOf(doc).toString(), type: "application/pdf", size: 5, name: "讲稿.pdf" },
    cover: { cid: blobCidOf(lost).toString(), w: 100, h: 141 },
    event: `${standIn(host.id)}~v02-${ids.event}`,
  });
  expect(((file?.file ?? {}) as ValueMap).blob).toBeDefined();
  expect(((file?.cover ?? {}) as ValueMap).blob).toBeUndefined();
  // A live question is a record of its own (zumind 0166).
  const qa = plan.done.find((x) => x.from.includes(ids.qa as string));
  expect(qa).toMatchObject({ type: "arc/question", body: { done: expect.any(Boolean), ups: expect.any(Number) } });

  // Each becomes an entry of the city's reading.
  const entries = plan.done.map((x) => ({ type: x.type, body: asBody(x) }));
  expect(entries.filter((e) => e.type === "arc/file")).toHaveLength(3);
  expect(entries.filter((e) => e.type === "tape/part")).toHaveLength(2);
  expect(entries.every((e) => typeof (e.body.v02 as ValueMap | undefined)?.by === "string")).toBe(true);
});

test("the recorder signs their own again; a take whose event's host has not upgraded names the event's stand-in", () => {
  const did = "did:zu:recorder";
  const plan = convert(
    collect(lines),
    context((id) => (id === recorder.id ? did : undefined)),
    recorder.id,
  );
  expect(plan.done.every((x) => x.author === recorder.id)).toBe(true);
  const take = one(plan.done, "tape/take");
  expect(take.body.event).toBe(`${standIn(host.id)}~v02-${ids.event}`);
  expect(plan.done.filter((x) => x.type === "tape/part").every((p) => p.body.take === `${did}~v02-${ids.take}`)).toBe(true);
  // A document's event follows the rule for links and notes: cut until the event's host has upgraded.
  const file = plan.done.find((x) => x.type === "arc/file" && x.from[0] === ids.file);
  expect(file?.body.event).toBeUndefined();
  expect(((file?.body.v02 ?? {}) as ValueMap).cut).toEqual(["event"]);
  // Without the roster's coordinators, the filled-in sentences are not the recorder's to sign.
  const alone = convert(
    collect(lines),
    { ...context((id) => (id === recorder.id ? did : undefined)), coordinators: new Set() },
    recorder.id,
  );
  expect(alone.done.filter((x) => x.type === "tape/text").map((x) => x.from[0])).toEqual([ids["text-1"]]);
});

test("the upgrade row on a device may sign every type these conversions give, and the device bundle grants it those", () => {
  const plan = convert(collect(lines), context(standIn));
  for (const type of new Set(plan.done.map((x) => x.type))) expect(WRITES).toContain(type);
  // The bundle's row is read as text: the bundle depends on this package, not the other way round.
  const bundle = readFileSync(new URL("../../bundle-device/src/index.ts", import.meta.url), "utf8");
  for (const type of WRITES) expect(bundle).toContain(`"${type}"`);
});
