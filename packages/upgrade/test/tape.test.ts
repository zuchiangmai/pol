// Recordings and the archive's files, from a small made-up V0.2 city with
// fresh keys: a take converts to one record and a few files (app-kit
// kinds/tape.ts) holding what V0.2's player displayed (fixes, a coordinator's
// filled-in sentences, the recorder's own winning at the same moment), what
// V0.3 cannot hold is cut and said, a file's bytes are named by CID and
// referred to as a blob only when V0.2 kept them, the transcript's and the
// translations' bytes come with the record, and the city's reading has an
// entry for each.

import { readFileSync } from "node:fs";
import { readTranscript, readTranslation, TAPE_FILE_TYPE, Takes } from "@pol/app-kit";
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

test("a take converts to one record and a few files holding what V0.2 displayed, its files named by CID, what V0.3 cannot hold cut and said", () => {
  const plan = convert(collect(lines), context(standIn));
  const takeKey = `v02-${ids.take}`;
  const take = one(plan.done, "tape/take");
  expect(take).toMatchObject({ author: recorder.id, key: takeKey });
  // Everything the recording is made of in V0.2 is one record now: the take, its end, files, sentences, names, marks.
  expect(new Set(take.from)).toEqual(
    new Set([ids.take, ids.end, ids["part-0"], ids["part-1"], ids["text-1"], ids.fix, ids["text-filled"], ids.who, ids.tr, ids.mark]),
  );
  expect(plan.done.filter((x) => x.type.startsWith("tape/")).map((x) => x.type)).toEqual(["tape/take"]);
  expect(take.body).toMatchObject({
    event: `${standIn(host.id)}~v02-${ids.event}`,
    // The name V0.2 showed for a take: its event's title, as the event's host last left it.
    title: "开幕之夜",
    start: T0 + 1000,
    end: expect.any(Number),
    mime: "audio/webm",
    tr: "en",
    marks: [{ at: 65_001 }],
    speakers: [{ sp: "1", name: "主持人" }],
    v02: { id: ids.take, at: expect.any(Number), cut: ["cap"] },
  });
  expect(Takes.fits(take.body)).toBe(true);

  // The recorder's parts only, the first of each number; the bytes by CID, a blob only where V0.2 kept them.
  const parts = take.body.parts as ValueMap[];
  expect(parts.map((p) => [p.n, p.file, p.dur, p.lv, p.blob !== undefined])).toEqual([
    [0, blobCidOf(kept).toString(), 300_000, "123", true],
    [1, blobCidOf(lost).toString(), 120_500, "456", false],
  ]);

  // The transcript as V0.2 displayed it, one file: fixed, emptied sentences gone, the coordinator's filling the gaps.
  const files = new Map((take.files ?? []).map((f) => [blobCidOf(f.file.hash).toString(), f]));
  const text = take.body.text as ValueMap;
  const transcriptFile = files.get(text.file as string);
  expect(transcriptFile?.file).toMatchObject({ mime: TAPE_FILE_TYPE, size: transcriptFile?.bytes.length });
  expect(text.blob).toBeDefined();
  const transcript = readTranscript(transcriptFile?.bytes ?? new Uint8Array());
  expect(transcript?.segs.map((x) => [x.t, x.sp, x.text])).toEqual([
    [1000, "1", "大家好"],
    [5000, "2", "改好的话"],
    [400_000, "2-1", "补上的一句"],
  ]);
  expect(transcript?.tr).toEqual([{ t: 9000, text: "Hello everyone" }]);
  // Each language's translation, one file.
  const translations = take.body.translations as ValueMap[];
  expect(translations.map((x) => x.lang)).toEqual(["en"]);
  const english = readTranslation(files.get(translations[0]?.file as string)?.bytes ?? new Uint8Array());
  expect(english).toEqual({ lang: "en", segs: [{ t: 1000, text: "Hi all", of: "00000000" }] });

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
  expect(entries.filter((e) => e.type === "tape/take")).toHaveLength(1);
  expect(entries.every((e) => typeof (e.body.v02 as ValueMap | undefined)?.by === "string")).toBe(true);
});

test("the recorder signs their own again, the same files the city keeps; a take whose event's host has not upgraded names the event's stand-in", () => {
  const did = "did:zu:recorder";
  const plan = convert(
    collect(lines),
    context((id) => (id === recorder.id ? did : undefined)),
    recorder.id,
  );
  expect(plan.done.every((x) => x.author === recorder.id)).toBe(true);
  const take = one(plan.done, "tape/take");
  expect(take.body.event).toBe(`${standIn(host.id)}~v02-${ids.event}`);
  // The same transcript and translation files the city's reading names: the device signs them again, byte for byte.
  const reading = one(convert(collect(lines), context(standIn)).done, "tape/take");
  expect(take.body.text).toEqual(reading.body.text);
  expect(take.body.translations).toEqual(reading.body.translations);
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
  const aloneTake = one(alone.done, "tape/take");
  const aloneText = (aloneTake.files ?? []).find((f) => blobCidOf(f.file.hash).toString() === (aloneTake.body.text as ValueMap).file);
  expect(readTranscript(aloneText?.bytes ?? new Uint8Array())?.segs.map((x) => x.text)).toEqual(["大家好", "改好的话"]);
});

test("the upgrade row on a device may sign every type these conversions give, and the device bundle grants it those", () => {
  const plan = convert(collect(lines), context(standIn));
  for (const type of new Set(plan.done.map((x) => x.type))) expect(WRITES).toContain(type);
  // The bundle's row is read as text: the bundle depends on this package, not the other way round.
  const bundle = readFileSync(new URL("../../bundle-device/src/index.ts", import.meta.url), "utf8");
  for (const type of WRITES) expect(bundle).toContain(`"${type}"`);
});
