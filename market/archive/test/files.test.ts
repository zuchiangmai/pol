import { type FakeService, failure, start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, test } from "vitest";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { servicesOf } from "../src/services.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const now = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = idOf(`${HOST}~e1`);
const PNG = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
const PDF = new Uint8Array([37, 80, 68, 70, 45, 49]);

function open(options: { offline?: boolean; services?: Record<string, FakeService>; me?: string } = {}) {
  const device = start(archive, { me: options.me ?? ADA, residents: [HOST, ADA, COORD], now, ...options });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: now - 100_000_000,
    body: { title: "开幕夜", start: now - 86_400_000, end: now - 80_000_000, place: "广场", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${HOST}~e1~archive`,
    to: CITY,
    at: now - 98_500_000,
    body: { event: `${HOST}~e1`, capability: "archive", enabled: true },
  });
  const api = device.model<ArchiveModel>("archive");
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return api.sources.archive.getSnapshot();
  };
  const world = (): Archive => api.sources.archive.getSnapshot();
  return { device, api, read, world };
}

test("a picture is kept on the device, its record refers to it with a blob reference, and the block shows it by its CID", async () => {
  const { device, api, read } = open();
  await read();
  const id = await api.addItem(EVENT, { kind: "image", title: "合影", picture: { bytes: PNG, type: "image/png", w: 4, h: 3 } });
  const [cid, file] = [...device.files][0] ?? [];
  expect(file?.type).toBe("image/png");
  const body = device.records("arc/file")[0]?.body as { file: { cid: string; blob: { $type: string; mime: string; size: number } } };
  expect(body.file.cid).toBe(cid);
  expect(body.file.blob).toMatchObject({ $type: "blob", mime: "image/png", size: PNG.length });
  expect(String((body.file.blob as unknown as { ref: unknown }).ref)).toBe(cid);
  const b = (await read()).blocks.get(id);
  expect(b?.pic).toBe(cid);
  expect(b?.picType).toBe("image/png");
  expect([b?.w, b?.h]).toEqual([4, 3]);
  expect(b?.pending).toBe(false);
  expect(await api.readFile(cid as string)).toEqual(PNG);
});

test("offline, a picture is kept and its record waits with it: the block is unsent until both reach the city", async () => {
  const { device, api, read, world } = open();
  await read();
  device.online(false);
  const id = await api.addItem(EVENT, { kind: "image", picture: { bytes: PNG, type: "image/png", w: 1, h: 1 } });
  expect([...device.files.values()][0]?.state).toBe("pending");
  expect(device.records("arc/file")[0]?.pending).toBe(true);
  expect(world().blocks.get(id)?.pending).toBe(true);
  expect(world().blocks.get(id)?.pic).not.toBe("");
  device.online(true);
  await device.settle();
  expect([...device.files.values()][0]?.state).toBe("sent");
  expect(world().blocks.get(id)?.pending).toBe(false);
});

test("a document goes into an event with its first page as the cover", async () => {
  const { device, api, read, world } = open();
  await read();
  const id = await api.addItem(EVENT, {
    kind: "file",
    bytes: PDF,
    type: "application/pdf",
    name: "slides.pdf",
    pages: 12,
    picture: { bytes: PNG, type: "image/webp", w: 640, h: 360 },
  });
  expect(device.files.size).toBe(2);
  const b = world().blocks.get(id);
  expect(b?.title).toBe("slides");
  expect(b?.files?.[0]).toMatchObject({ type: "application/pdf", name: "slides.pdf", size: PDF.length });
  expect(b?.pages).toBe(12);
  expect(b?.picType).toBe("image/webp");
});

test("a resident's topic of the city takes documents too, also with no network; a topic of no city takes only pictures", async () => {
  const { device, api, read, world } = open();
  await read();
  const topic = await api.newChannel("读书");
  const chan = world().chans.get(topic);
  expect(chan?.may).toEqual({ add: true, file: true });
  expect(world().dests.find((d) => d.id === topic)).toMatchObject({ kind: "topic", files: true });
  device.online(false);
  const id = await api.addItem(topic, { kind: "file", bytes: PDF, type: "application/pdf", name: "notes.pdf", pages: 3 });
  expect(world().blocks.get(id)?.files?.[0]).toMatchObject({ type: "application/pdf", name: "notes.pdf" });
  expect(world().blocks.get(id)?.pending).toBe(true);
  expect(
    world()
      .blocks.get(id)
      ?.in.map((k) => k.chan),
  ).toEqual([topic]);
  device.online(true);
  await device.settle();
  expect(world().blocks.get(id)?.pending).toBe(false);

  const guest = open({ me: "did:zu:guest" });
  await guest.read();
  const theirs = await guest.api.newChannel("旅途");
  expect(guest.world().chans.get(theirs)?.may).toEqual({ add: true, file: false });
  await expect(guest.api.addItem(theirs, { kind: "file", bytes: PDF, type: "application/pdf" })).rejects.toThrow("仅支持图片");
});

test("a link's card comes from the city's link service; without it there is none and the link keeps its address", async () => {
  const link: FakeService = async () => ({
    url: "https://example.org/a",
    kind: "page",
    title: "Opening night",
    desc: "What happened",
    site: "Example",
    image: "https://example.org/a.png",
  });
  const { device, api, read } = open({ services: { link } });
  expect((await read()).cards).toBe(true);
  expect(await api.card("https://example.org/a")).toEqual({ title: "Opening night", desc: "What happened", site: "Example" });
  expect(device.calls.at(-1)).toMatchObject({ service: "link", call: "card", input: { url: "https://example.org/a" } });

  const id = await api.addItem(EVENT, { kind: "link", url: "https://example.org/a" });
  await api.fillCard(id);
  const filled = (await read()).blocks.get(id);
  expect([filled?.title, filled?.desc, filled?.site]).toEqual(["Opening night", "What happened", "Example"]);

  device.serve("link", undefined);
  expect((await read()).cards).toBe(false);
  expect(await api.card("https://example.org/b")).toBeNull();
});

test("the design assistant is on only while the city runs it, for a resident; minutes go with V0.2's prompt and come back checked", async () => {
  const ai: FakeService = async () => ({ text: '```json\n{"title": "纪要", "text": "一、开场"}\n```', model: "m", tokens: 10, cut: false });
  const { device, api, read } = open({ services: { ai } });
  const w = await read();
  expect(w.ai).toBe(CITY);
  expect(w.chans.get(EVENT)?.city).toBe(CITY);
  const got = await api.design({ v: 1, mode: "minutes", materials: [{ id: "m1", kind: "text", name: "笔记", text: "开场" }] });
  expect(got).toEqual({ title: "纪要", text: "一、开场" });
  const call = device.calls.at(-1);
  expect(call).toMatchObject({ service: "ai", call: "chat", input: { json: true, max: 6000, think: true } });
  const messages = call?.input.messages as { role: string; content: string }[];
  expect(messages[0]?.content.startsWith("你是书记官。")).toBe(true);
  expect(messages[1]?.content).toBe("主人没说想要什么样子，你来挑。\n\n素材：\n\n【m1 · 文字 · 笔记】\n开场");

  device.serve("ai", async () => {
    throw failure("full");
  });
  await expect(api.design({ v: 1, mode: "poster", materials: [] })).rejects.toThrow(failure("full").message);

  device.serve("ai", undefined);
  expect((await read()).ai).toBe("");
  await expect(api.design({ v: 1, mode: "minutes" })).rejects.toThrow("本城尚未启用设计助手");
});

test("AI tidy keeps only what was asked for, as V0.2's server checked it", async () => {
  const ai: FakeService = async () => ({
    text: JSON.stringify({
      items: [
        { id: "a", tr: "开幕夜的回顾", generic: false },
        { id: "a", tr: "again" },
        { id: "b", title: "Q3 报告", generic: true },
        { id: "c", tr: "<b>no</b>" },
        { id: "zz", tr: "not asked" },
      ],
    }),
    model: "m",
    tokens: 1,
    cut: false,
  });
  const { device, api, read } = open({ services: { ai } });
  await read();
  const payload = {
    v: 1,
    mode: "tidy",
    polis: CITY,
    lang: "zh",
    items: [
      { id: "a", kind: "link", title: "Opening\nnight", host: "example.org" },
      { id: "b", kind: "file", title: "q3.pdf", text: "Quarterly report" },
      { id: "c", kind: "link", title: "x" },
    ],
  };
  expect(await api.design(payload)).toEqual({
    items: [
      { id: "a", tr: "开幕夜的回顾" },
      { id: "b", generic: true, title: "Q3 报告" },
    ],
  });
  const messages = device.calls.at(-1)?.input.messages as { content: string }[];
  expect(messages[1]?.content).toBe(
    "看的人的语言：zh\n材料（共 3 项）：\n【a · link】标题：Opening night；域名：example.org\n【b · file】标题：q3.pdf；第一页：Quarterly report\n【c · link】标题：x",
  );
  expect(device.calls.at(-1)?.input).toMatchObject({ max: 3000, think: false });
  await expect(api.design({ v: 1, mode: "tidy", polis: CITY, lang: "zh", items: [] })).rejects.toThrow("看不懂这个请求");
});

test("speech to text: started with the recording's blob reference, then asked after, once each time", async () => {
  const stt: FakeService = async (call, input) =>
    call === "start" ? { job: "j1" } : input.job === "j1" ? { done: true, text: "大家好", tokens: [] } : { done: false };
  const { device } = open({ services: { stt } });
  const services = servicesOf(device.ctx as unknown as Parameters<typeof servicesOf>[0], () => ({ did: CITY, resident: true }));
  expect(services.transcribing()).toBe(true);
  const recording = blobRef(new Uint8Array([1, 2, 3]), "audio/webm");
  expect(await services.transcribe(recording)).toBe("j1");
  expect(device.calls[0]?.input).toEqual({ ref: recording.ref, mime: "audio/webm" });
  expect(await services.transcript("j1")).toEqual({ done: true, text: "大家好", tokens: [] });
  await expect(services.translate({})).rejects.toThrow("recordings are not carried yet");
});

test("remote absent transcripts are not fetched on initial archive fold and load on demand via loadTapes", async () => {
  const { device, api, read, world } = open();
  await read();
  let remoteReads = 0;
  const origRead = device.ctx.files.read;
  device.ctx.files.read = async (cid: string) => {
    remoteReads += 1;
    if (cid === "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa") {
      return new TextEncoder().encode(JSON.stringify({ v: 1, segs: [{ t: 1000, d: 500, sp: "1", text: "按需载入" }] }));
    }
    return origRead(cid);
  };
  const absentTranscript = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  device.seed(HOST, {
    type: "tape/take",
    key: "t-lazy",
    to: CITY,
    at: now - 50_000,
    body: {
      event: `${HOST}~e1`,
      title: "讲座",
      start: now - 60_000,
      parts: [],
      text: { file: absentTranscript, size: 42 },
    },
  });
  await read();
  expect(remoteReads).toBe(0);
  expect(world().tapes.get(`${HOST}~t-lazy`)?.segs).toEqual([]);

  await api.loadTapes?.([`${HOST}~t-lazy`]);
  expect(remoteReads).toBe(1);
  expect(
    world()
      .tapes.get(`${HOST}~t-lazy`)
      ?.segs.map((s) => s.text),
  ).toEqual(["按需载入"]);
});

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 0]);

test("a recording goes into an event offline as an audio file, plays from its block without a take, and waits until it reaches the city", async () => {
  const { device, api, read, world } = open();
  await read();
  device.online(false);
  const id = await api.addItem(EVENT, { kind: "audio", bytes: MP3, type: "audio/mpeg; codecs=mp3", name: "开场致辞.mp3", dur: 65_400.4 });
  const body = device.records("arc/file")[0]?.body;
  expect(body).toMatchObject({
    kind: "audio",
    title: "开场致辞",
    dur: 65_400,
    event: `${HOST}~e1`,
    file: { type: "audio/mpeg", name: "开场致辞.mp3", size: MP3.length },
  });
  expect(device.records("arc/file")[0]?.pending).toBe(true);
  const b = world().blocks.get(id);
  expect(b).toMatchObject({ kind: "audio", take: "", dur: 65_400, pending: true });
  expect(b?.files?.[0]).toMatchObject({ type: "audio/mpeg", name: "开场致辞.mp3", size: MP3.length });
  expect(
    world()
      .chans.get(EVENT)
      ?.list.map((x) => x.block),
  ).toContain(id);
  expect(await api.readFile(b?.files?.[0]?.file ?? "")).toEqual(MP3);
  device.online(true);
  await device.settle();
  expect(world().blocks.get(id)?.pending).toBe(false);

  await expect(api.addItem(EVENT, { kind: "audio", bytes: MP3, type: "audio/midi", name: "x.mid" })).rejects.toThrow(
    "仅支持图片、视频、录音、PDF 和 PPTX",
  );
  await expect(api.addItem(EVENT, { kind: "audio", bytes: new Uint8Array(), type: "audio/mpeg" })).rejects.toThrow("无法读取此文件");
  expect(device.records("arc/file")).toHaveLength(1);
});
