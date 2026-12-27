import { archiveCreatorKey, archiveMaterialsUnit, checkUnit } from "@pol/app-kit";
import { type FakeService, failure, start } from "@pol/app-kit/testing";
import { blobRef } from "@pol/zu";
import { expect, test, vi } from "vitest";
import { articleBytes } from "../src/article.ts";
import { catalogQueue } from "../src/catalog-jobs.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel } from "../src/model.ts";
import { Prefs } from "../src/records.ts";
import { servicesOf } from "../src/services.ts";
import { driveArchive } from "./cmd-driver.ts";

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
  const api = driveArchive(device.model<ArchiveModel>("archive"));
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

const descriptions = [
  { lang: "zh-Hans", title: "睡眠规律性", summary: "介绍昼夜节律与睡眠时间。", keywords: ["生物钟", "外周时钟"] },
  {
    lang: "en",
    title: "Sleep Regularity",
    summary: "How daily rhythms affect sleep.",
    keywords: ["circadian timing", "peripheral clocks"],
  },
];
const catalogReply = () => ({
  text: JSON.stringify({ title: "睡眠规律性", entries: descriptions }),
  model: "m",
  tokens: 80,
  cut: false,
});
const upload = {
  channel: EVENT,
  kind: "file",
  name: "deck.pdf",
  type: "application/pdf",
  bytes: PDF,
  pages: 2,
  tidy: { lang: "en", text: "睡眠规律性\n昼夜节律与外周时钟" },
} as const;

const jobs = async (device: ReturnType<typeof open>["device"]) => (await Prefs.list(device.ctx.data)).filter((x) => x.value.job);
const gateOf = () => {
  let release = () => {};
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { wait, release };
};

test.each(["local", "missing"])("queue at most two local articles and prioritize opened files with %s notes", async (source) => {
  const { device, api } = open();
  const gate = gateOf();
  const slides = new Uint8Array([80, 75, 3, 4]);
  const { cid } = await device.ctx.files.put(slides, "application/vnd.openxmlformats-officedocument.presentationml.presentation");
  const notes: string[] = [];
  const read = device.ctx.files.read.bind(device.ctx.files);
  const started: string[] = [];
  const stop = api.sources.archive.subscribe(() => {});
  const remote = new Map<string, Uint8Array>();
  const local = source === "local";
  const selected = `${HOST}~notes1`;
  try {
    device.seed(HOST, { type: "arc/channel", key: "notes", to: CITY, body: { title: "Notes", about: "", status: "open" } });
    device.seed(HOST, {
      type: "arc/deck",
      key: "notes1",
      to: CITY,
      body: { title: "Talk", pages: 1, files: [{ cid, type: "application/pdf", size: slides.length }] },
    });
    device.seed(HOST, { type: "arc/connect", key: "filed", to: CITY, body: { chan: `${HOST}~notes`, to: selected } });
    vi.spyOn(device.ctx.files, "read").mockImplementation(async (file) => {
      started.push(file);
      if (remote.has(file)) return remote.get(file);
      if (notes.includes(file)) await gate.wait;
      return read(file);
    });
    for (const key of ["notes1", "notes2", "notes3", "notes4"]) {
      const bytes = articleBytes("en", { sections: [{ t: 0, slide: 1, paragraphs: [{ t: 0, text: key }] }] });
      const file = local ? (await device.ctx.files.put(bytes, "application/json")).cid : key;
      if (!local) remote.set(file, bytes);
      notes.push(file);
      device.seed(HOST, { type: "arc/article", key, to: CITY, body: { deck: `${HOST}~${key}`, file, size: bytes.length, lang: "en" } });
    }
    await device.settle();
    expect(started).toHaveLength(local ? 2 : 0);
    expect(new Set(started).size).toBe(local ? 2 : 0);
    const opened = api.readFile(cid);
    const model = device.model<ArchiveModel>("archive");
    const targeted = model.loadLinkCaches?.(["link"]);
    await device.settle();
    expect(started).toEqual(expect.arrayContaining([cid, "link"]));
    expect(await opened).toEqual(slides);
    await targeted;
    gate.release();
    await device.settle();
    const requests = () => started.filter((file) => notes.includes(file)).sort();
    expect(requests()).toEqual(local ? [...notes].sort() : []);
    await model.loadTapes?.([idOf(selected)]);
    await device.settle();
    expect(requests()).toEqual(local ? [...notes].sort() : ["notes1"]);
  } finally {
    gate.release();
    stop();
    device.dispose();
  }
});

test("a document is saved first, then indexed in all catalog languages without sending the PDF or replacing the author's description", async () => {
  const gate = gateOf();
  const { api, read, world, device } = open({
    services: {
      ai: async () => {
        await gate.wait;
        return catalogReply();
      },
    },
  });
  await read();
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  const { id } = added.data;
  expect(world().blocks.get(id)?.title).toBe("deck");
  await api.edit("b", id, "body", "Author's note");
  gate.release();
  await vi.waitFor(() => expect(world().blocks.get(id)?.title).toBe("睡眠规律性"));
  expect(world().blocks.get(id)?.body).toBe("Author's note");
  expect(device.records("arc/edit")[0]?.body).toMatchObject({ catalog: { entries: descriptions } });
  expect(device.calls.filter((x) => x.call === "chat")).toHaveLength(1);
  expect(JSON.stringify(device.calls.at(-1)?.input)).toContain("昼夜节律与外周时钟");
  expect(device.records("arc/file")[0]?.body).not.toHaveProperty("tidy");
  for (const query of ["PERIPHERAL CLOCKS", "生物钟", "daily rhythms", "Sleep Regularity"]) {
    expect(await api.commands.search.run({ query })).toMatchObject({ ok: true, data: { items: [{ id }] } });
    expect(await api.commands.list.run({ query })).toMatchObject({ ok: true, data: { blocks: [{ id }] } });
    expect(await api.commands.index.run({ query })).toMatchObject({ ok: true, data: { items: [{ id }] } });
  }
  device.dispose();
});

test("a resident's topic of the city takes documents too, also with no network; a topic of no city takes only pictures", async () => {
  const { device, api, read, world } = open();
  await read();
  const topic = await api.newChannel("读书");
  const chan = world().chans.get(topic);
  expect(chan?.may).toEqual({ add: true, file: true, auto: true, order: true, drop: true });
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
  expect(guest.world().chans.get(theirs)?.may).toEqual({ add: true, file: false, auto: true, order: true, drop: true });
  await expect(guest.api.addItem(theirs, { kind: "file", bytes: PDF, type: "application/pdf" })).rejects.toThrow(
    "Only images can be added here.",
  );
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
  const fullRes = await api.commands.design.run({ payload: { v: 1, mode: "poster", materials: [] } });
  expect(fullRes).toMatchObject({ ok: false, error: { code: "unavailable" } });

  device.serve("ai", undefined);
  expect((await read()).ai).toBe("");
  await expect(api.design({ v: 1, mode: "minutes" })).rejects.toThrow("AI isn’t turned on in this city.");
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
  await expect(api.design({ v: 1, mode: "tidy", polis: CITY, lang: "zh", items: [] })).rejects.toThrow(
    "The content isn’t in the right format.",
  );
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
  await expect(services.translate({ lang: "", segs: [] })).rejects.toThrow("The content isn’t in the right format.");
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

test("catalog jobs run serially and preserve both initial and late manual titles", async () => {
  const gate = gateOf();
  const ai = vi.fn(async () => {
    await gate.wait;
    return catalogReply();
  });
  const { api, read, world, device } = open({ services: { ai } });
  await read();
  const first = await api.commands.addItem.run(upload);
  const second = await api.commands.addItem.run({ ...upload, title: "Handwritten", tidy: { ...upload.tidy, keepTitle: true } });
  if (!first.ok || !second.ok) throw new Error("Add failed");
  await api.edit("b", first.data.id, "title", "Renamed after upload");
  expect(ai).toHaveBeenCalledTimes(1);
  gate.release();
  await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
  expect(ai).toHaveBeenCalledTimes(2);
  expect(world().blocks.get(first.data.id)).toMatchObject({ title: "Renamed after upload", catalog: { entries: descriptions } });
  expect(world().blocks.get(second.data.id)).toMatchObject({ title: "Handwritten", catalog: { entries: descriptions } });
  expect(await api.commands.search.run({ query: "外周时钟" })).toMatchObject({ ok: true, data: { items: [{}, {}] } });
  device.dispose();
});

test("private, disabled and textless uploads never go to the AI, keeping the file available", async () => {
  const ai = vi.fn(async () => catalogReply());
  const { api, read, world, device } = open({ services: { ai } });
  await read();
  await api.commands.addItem.run({ ...upload, private: true });
  await api.commands.addItem.run({ ...upload, title: "Scanned", tidy: { lang: "en" } });
  await api.setPref("tidy", false);
  await api.commands.addItem.run({ ...upload, title: "Disabled" });
  await device.settle();
  await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
  expect(ai).not.toHaveBeenCalled();
  expect(world().blocks.size).toBe(3);
  expect(device.records("arc/edit")).toHaveLength(0);
  device.dispose();
});

test.each(["mine", "drop", "disabled", "account"] as const)("discards a late catalog result after %s", async (change) => {
  const gate = gateOf();
  const ai = vi.fn(async () => {
    await gate.wait;
    return catalogReply();
  });
  const { api, read, device } = open({ services: { ai } });
  await read();
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(() => expect(ai).toHaveBeenCalledTimes(1));
  if (change === "disabled") await api.setPref("tidy", false);
  else if (change === "account") device.as(COORD);
  else await api.mark(added.data.id, change);
  gate.release();
  await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
  expect(device.records("arc/edit")).toHaveLength(0);
  expect(await api.commands.search.run({ query: "peripheral clocks" })).toMatchObject({ ok: true, data: { items: [] } });
  device.dispose();
});

test("cataloging uses retrieved article text, preserving the link card and excluding the URL from the AI request", async () => {
  const { api, read, world, device } = open({
    services: {
      link: async () => ({ title: "Original article", desc: "A preview", site: "Example", text: "睡眠规律性 and peripheral clocks" }),
      ai: async () => catalogReply(),
    },
  });
  await read();
  const added = await api.commands.addItem.run({
    channel: EVENT,
    kind: "link",
    url: "https://example.org/report?view=quiet",
    tidy: { lang: "ja" },
  });
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions));
  expect(world().blocks.get(added.data.id)).toMatchObject({
    title: "Original article",
    desc: "A preview",
    body: "睡眠规律性 and peripheral clocks",
  });
  const sent = JSON.stringify(device.calls.find((c) => c.call === "chat")?.input);
  expect(sent).toContain("peripheral clocks");
  expect(sent).toContain("ja");
  expect(sent).not.toContain("example.org");
  await api.edit("b", added.data.id, "title", "User title");
  expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions);
  device.dispose();
});

test("a malformed AI answer does not undo the upload or prevent the next catalog entry", async () => {
  let calls = 0;
  const { api, read, device, world } = open({
    services: { ai: async () => (++calls === 1 ? { ...catalogReply(), text: "??" } : catalogReply()) },
  });
  await read();
  const first = await api.commands.addItem.run(upload);
  const second = await api.commands.addItem.run({ ...upload, name: "next.pdf" });
  if (!first.ok || !second.ok) throw new Error("Add failed");
  await vi.waitFor(() => expect(world().blocks.get(second.data.id)?.catalog?.entries).toEqual(descriptions));
  expect(world().blocks.get(first.data.id)?.title).toBe("deck");
  expect(world().blocks.get(first.data.id)?.catalog).toBeUndefined();
  device.dispose();
});

test("a restarted queue drains every saved item once, including batches larger than 64", async () => {
  const { device, read } = open();
  await read();
  const data = device.ctx.data;
  const ids = Array.from({ length: 66 }, (_, index) => String(index).padStart(64, "0"));
  for (const id of ids) await Prefs.put(data, `catalog-${id}`, { job: { id, by: ADA, city: CITY, title: "deck", input: upload.tidy } });
  const seen = new Set<string>();
  const run = vi.fn(async ({ id }: { id: string }) => {
    seen.add(id);
  });
  const queue = catalogQueue({ data, ready: Promise.resolve(), active: () => true, run, pause: async () => {} });
  try {
    await vi.waitFor(() => expect(seen.size).toBe(ids.length));
    expect(run).toHaveBeenCalledTimes(ids.length);
    expect(await jobs(device)).toHaveLength(0);
  } finally {
    queue.dispose();
    device.dispose();
  }
});

test("a temporary AI outage retries without a second upload and the next reader sees the saved entry", async () => {
  let attempts = 0;
  const { api, read, device } = open({
    services: {
      ai: async () => {
        if (!attempts++) throw failure("busy");
        return catalogReply();
      },
    },
  });
  await read();
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
  expect(attempts).toBe(2);
  expect(device.records("arc/file")).toHaveLength(1);
  device.as(HOST);
  const after = await read();
  expect(after.blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions);
  expect(await api.commands.search.run({ query: "peripheral clocks" })).toMatchObject({
    ok: true,
    data: { items: [{ id: added.data.id }] },
  });
  device.dispose();
});

test("offline public uploads wait locally and are cataloged as soon as the item syncs", async () => {
  const ai = vi.fn(async () => catalogReply());
  const { api, read, world, device } = open({ services: { ai } });
  await read();
  device.online(false);
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  await device.settle();
  expect(world().blocks.get(added.data.id)?.pending).toBe(true);
  expect(await jobs(device)).toHaveLength(1);
  expect(device.calls.filter((x) => x.call === "chat")).toHaveLength(0);
  device.online(true);
  await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions));
  expect(ai).toHaveBeenCalledTimes(1);
  expect(await jobs(device)).toHaveLength(0);
  device.dispose();
});

test("a partial language response is completed with only the missing languages", async () => {
  const { api, read, world, device } = open({
    services: {
      ai: async (_call, input) => {
        const request = JSON.parse((input as { messages: { content: string }[] }).messages[1]?.content ?? "{}");
        const missing = request.languages.length === 1 && request.languages[0] === "en";
        return { ...catalogReply(), text: JSON.stringify({ title: "睡眠规律性", entries: [descriptions[missing ? 1 : 0]] }) };
      },
    },
  });
  await read();
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions));
  expect(device.calls.filter((x) => x.call === "chat")).toHaveLength(2);
  device.dispose();
});

test("search and index hide saved multilingual metadata when a public item becomes private", async () => {
  const { api, read, world, device } = open({ services: { ai: async () => catalogReply() } });
  await read();
  const added = await api.commands.addItem.run(upload);
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions));
  await api.mark(added.data.id, "mine");
  device.as("did:zu:reader");
  await read();
  for (const query of ["peripheral clocks", "生物钟"]) {
    expect(await api.commands.search.run({ query })).toMatchObject({ ok: true, data: { items: [] } });
    expect(await api.commands.index.run({ query })).toMatchObject({ ok: true, data: { items: [] } });
    expect(await api.commands.list.run({ query })).toMatchObject({ ok: true, data: { blocks: [] } });
  }
  device.dispose();
});

test("an AI service busy for more than three attempts recovers without reopening Archive", async () => {
  let tries = 0;
  const { api, read, device, world } = open({
    services: {
      ai: async () => {
        if (++tries <= 3) throw failure("busy");
        return catalogReply();
      },
    },
  });
  try {
    await read();
    const saved = await api.commands.addItem.run(upload);
    if (!saved.ok) throw new Error(saved.error.code);
    await vi.waitFor(() => expect(world().blocks.get(saved.data.id)?.catalog?.entries).toEqual(descriptions));
    expect(tries).toBe(4);
    expect(await jobs(device)).toHaveLength(0);
    expect(device.records("arc/file")).toHaveLength(1);
    expect(await api.commands.search.run({ query: "peripheral clocks" })).toMatchObject({
      ok: true,
      data: { items: [{ id: saved.data.id }] },
    });
  } finally {
    device.dispose();
  }
});

test("busy catalog requests back off to a maximum interval of five minutes", async () => {
  const { device, read } = open();
  await read();
  const attempts: number[] = [];
  let elapsed = 0;
  const queue = catalogQueue({
    data: device.ctx.data,
    ready: Promise.resolve(),
    active: () => true,
    async run() {
      attempts.push(elapsed);
      if (attempts.length < 6) throw failure("busy");
    },
    async pause(ms) {
      elapsed += ms;
    },
  });
  try {
    await queue.add({ id: "1".repeat(64), by: ADA, city: CITY, title: "deck", input: upload.tidy });
    await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
    expect(attempts).toEqual([0, 3000, 18000, 78000, 378000, 678000]);
  } finally {
    queue.dispose();
    device.dispose();
  }
});

test("a delayed catalog retry lets the next upload through and is canceled on close", async () => {
  const { device, read } = open();
  await read();
  const delayed = gateOf();
  const calls: string[] = [];
  const first = { id: "1".repeat(64), by: ADA, city: CITY, title: "first", input: upload.tidy };
  const second = { ...first, id: "2".repeat(64), title: "second" };
  const queue = catalogQueue({
    data: device.ctx.data,
    ready: Promise.resolve(),
    active: () => true,
    async run(job) {
      calls.push(job.title);
      if (job.id === first.id) throw failure("offline");
    },
    pause: () => delayed.wait,
  });
  try {
    await queue.add(first);
    await queue.add(second);
    await device.settle();
    expect(calls).toEqual(["first", "second"]);
    expect((await jobs(device)).map((x) => x.value.job?.id)).toEqual([first.id]);
    queue.dispose();
    delayed.release();
    await device.settle();
    expect(calls).toEqual(["first", "second"]);
    expect(await jobs(device)).toHaveLength(1);
  } finally {
    queue.dispose();
    delayed.release();
    device.dispose();
  }
});

test("a temporarily unavailable link still gets a summary from its article after recovery", async () => {
  let reads = 0;
  const { api, read, world, device } = open({
    services: {
      link: async () => {
        if (++reads === 1) throw failure("busy");
        return { title: "Clock study", text: "睡眠规律性 and peripheral clocks" };
      },
      ai: async () => catalogReply(),
    },
  });
  try {
    await read();
    const added = await api.commands.addItem.run({ channel: EVENT, kind: "link", url: "https://example.org/study", tidy: { lang: "en" } });
    if (!added.ok) throw new Error(added.error.code);
    await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.catalog?.entries).toEqual(descriptions));
    expect(reads).toBe(2);
    expect(world().blocks.get(added.data.id)?.body).toBe("睡眠规律性 and peripheral clocks");
    expect(device.calls.filter((c) => c.call === "chat")).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

test.each(["private", "disabled"] as const)("a delayed retry is canceled when the upload becomes %s", async (change) => {
  const gate = gateOf();
  const ai = vi.fn(async () => {
    throw failure("busy");
  });
  const { api, read, device, world } = open({ services: { ai } });
  const paused = vi.fn(() => gate.wait);
  const clock = vi.spyOn(device.ctx.clock, "pause").mockImplementation(async (ms) => {
    if (ms) await paused();
  });
  try {
    await read();
    const added = await api.commands.addItem.run(upload);
    if (!added.ok) throw new Error(added.error.code);
    await vi.waitFor(() => expect(paused).toHaveBeenCalled());
    if (change === "private") await api.mark(added.data.id, "mine");
    else await api.setPref("tidy", false);
    await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
    gate.release();
    await device.settle();
    expect(ai).toHaveBeenCalledTimes(1);
    expect(world().blocks.get(added.data.id)?.catalog).toBeUndefined();
  } finally {
    device.dispose();
    gate.release();
    clock.mockRestore();
  }
});

test("the queue does not automatically repeat an AI request declined by the city", async () => {
  const ai = vi.fn(async () => {
    throw failure("deny");
  });
  const { api, read, device, world } = open({ services: { ai } });
  try {
    await read();
    const added = await api.commands.addItem.run(upload);
    if (!added.ok) throw new Error(added.error.code);
    await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
    expect(ai).toHaveBeenCalledTimes(1);
    expect(world().blocks.get(added.data.id)?.title).toBe("deck");
  } finally {
    device.dispose();
  }
});

test("an offline language fill keeps the first summary and retries only the missing language", async () => {
  const gate = gateOf();
  const languages: string[][] = [];
  const { api, read, device, world } = open({
    services: {
      ai: async (_call, input) => {
        const payload = JSON.parse((input as { messages: { content: string }[] }).messages[1]?.content ?? "{}");
        languages.push(payload.languages);
        if (languages.length === 2) throw failure("offline");
        return {
          ...catalogReply(),
          text: JSON.stringify({ title: "睡眠规律性", entries: [descriptions[languages.length === 1 ? 0 : 1]] }),
        };
      },
    },
  });
  const clock = vi.spyOn(device.ctx.clock, "pause").mockImplementation(async (ms) => {
    if (ms) await gate.wait;
  });
  try {
    await read();
    const added = await api.commands.addItem.run(upload);
    if (!added.ok) throw new Error(added.error.code);
    const { id } = added.data;
    await vi.waitFor(() => expect(world().blocks.get(id)?.catalog?.entries).toEqual([descriptions[0]]));
    expect(await jobs(device)).toHaveLength(1);
    await api.edit("b", id, "title", "Reader's copy");
    gate.release();
    await vi.waitFor(() => expect(world().blocks.get(id)?.catalog?.entries).toEqual(descriptions));
    expect(languages).toEqual([["zh-Hans", "en"], ["en"], ["en"]]);
    expect(world().blocks.get(id)?.title).toBe("Reader's copy");
    expect(await jobs(device)).toHaveLength(0);
    expect(device.records("arc/file")).toHaveLength(1);
    expect(await api.commands.search.run({ query: "peripheral clocks" })).toMatchObject({ ok: true, data: { items: [{ id }] } });
  } finally {
    device.dispose();
    gate.release();
    clock.mockRestore();
  }
});

test.each(["busy", "waiting"] as const)("a full buffer of %s items still lets the next ready upload through", async (mode) => {
  const { device, read } = open();
  await read();
  const data = device.ctx.data;
  const gate = gateOf();
  let blocked = true;
  const done = new Set<string>();
  const queue = catalogQueue({
    data,
    ready: Promise.resolve(),
    active: () => true,
    state: ({ id }) => (blocked && id !== "ready" && mode === "waiting" ? "waiting" : "ready"),
    async run({ id }) {
      if (blocked && id !== "ready") throw failure("busy");
      done.add(id);
    },
    pause: () => gate.wait,
  });
  try {
    const add = (id: string) => queue.add({ id, by: ADA, city: CITY, title: "deck", input: upload.tidy });
    for (let i = 0; i < 64; i++) await add(String(i));
    await add("ready");
    await device.settle();
    expect([...done]).toEqual(["ready"]);
    expect(await jobs(device)).toHaveLength(64);
    blocked = false;
    queue.wake();
    gate.release();
    await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
    expect(done.size).toBe(65);
  } finally {
    queue.dispose();
    gate.release();
    device.dispose();
  }
});

const creditReply = () => ({
  ...catalogReply(),
  text: JSON.stringify({
    entries: descriptions,
    byline: [
      { name: "Pine Studio", role: "Written by", evidence: "Written by Pine Studio", did: HOST },
      { name: "Echo", role: "编辑", evidence: "编辑：Echo" },
      { name: "Nobody", role: "作者", evidence: "作者：Nobody" },
    ],
  }),
});
const sourceText = "Sleep Regularity\nWritten by Pine Studio\n编辑：Echo\n讨论睡眠。";
test("public files get verified credits and searchable tags from one catalog call, with corrections shared across projections", async () => {
  const ai = vi.fn(async () => creditReply());
  const { api, read, device, world } = open({ services: { ai } });
  await read();
  const added = await api.commands.addItem.run({ ...upload, tidy: { lang: "en", text: sourceText, keepTitle: true } });
  if (!added.ok) throw new Error(added.error.code);
  const id = added.data.id;
  const item = () => world().blocks.get(id);
  const materials = async () =>
    checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(device.ctx.city.now()).archiveMaterials;
  const creator = [
    { name: "Pine Studio", roleName: "Writing" },
    { name: "Echo", roleName: "编辑" },
  ];
  await vi.waitFor(() => expect(item()?.creator).toEqual(creator));
  expect(ai).toHaveBeenCalledTimes(1);
  expect(item()?.by).toBe(ADA);
  expect((await materials())[0]).toMatchObject({ creator, tags: expect.arrayContaining(["生物钟"]) });
  for (const query of ["Pine Studio", "编辑", "生物钟"]) {
    expect(await api.commands.search.run({ query })).toMatchObject({ ok: true, data: { items: [{ id }] } });
  }
  const edit = (keywords: string[]) => api.commands.edit.run({ kind: "b", id, key: "keywords", keywords });
  device.as(HOST);
  await read();
  expect((await edit(["wrong"])).ok).toBe(false);
  device.as(ADA);
  await read();
  expect((await edit(["rest", "rest"])).ok).toBe(true);
  expect(item()?.catalog?.keywords).toEqual(["rest"]);
  expect((await materials())[0]?.tags).toContain("rest");
  expect((await materials())[0]?.tags).not.toContain("生物钟");
  expect(await api.commands.search.run({ query: "生物钟" })).toMatchObject({ ok: true, data: { items: [] } });
  expect((await edit([])).ok).toBe(true);
  expect((await api.commands.setCredits.run({ id, clear: true })).ok).toBe(true);
  expect(item()?.creator).toBeUndefined();
  expect(item()?.catalog?.byline).toBeUndefined();
  expect((await materials())[0]?.creator).toBeUndefined();
  expect((await materials())[0]?.tags).not.toContain("rest");
  expect(await api.commands.search.run({ query: "Pine Studio" })).toMatchObject({ ok: true, data: { items: [] } });
  device.dispose();
});
test("manual credits take priority over an in-flight catalog suggestion", async () => {
  const gate = gateOf();
  const ai = vi.fn(async () => {
    await gate.wait;
    return creditReply();
  });
  const { api, read, device, world } = open({ services: { ai } });
  await read();
  const args = { channel: EVENT, kind: "text", body: sourceText, tidy: { lang: "en", keepTitle: true } } as const;
  const added = await api.commands.addItem.run({ ...args, title: "Note" });
  if (!added.ok) throw new Error(added.error.code);
  const id = added.data.id;
  await vi.waitFor(() => expect(ai).toHaveBeenCalled());
  const creator = [{ name: "Other" }];
  expect((await api.commands.setCredits.run({ id, creator })).ok).toBe(true);
  gate.release();
  await vi.waitFor(() => expect(world().blocks.get(id)?.catalog?.entries).toEqual(descriptions));
  expect(world().blocks.get(id)?.creator).toEqual(creator);
  expect(world().blocks.get(id)?.catalog?.byline).toBeUndefined();
  device.dispose();
});
test("cataloging a photo uses only local metadata, and ignores private notes and images", async () => {
  const ai = vi.fn(async () => creditReply());
  const { api, read, device, world } = open({ services: { ai } });
  await read();
  const image = {
    channel: EVENT,
    kind: "image",
    picture: { bytes: PNG, type: "image/png", w: 1, h: 1 },
    tidy: { lang: "en", photo: { names: ["Fern", "Fern"], keywords: ["forest"] } },
  } as const;
  const added = await api.commands.addItem.run(image);
  if (!added.ok) throw new Error(added.error.code);
  await vi.waitFor(() => expect(world().blocks.get(added.data.id)?.creator).toEqual([{ name: "Fern", roleName: "摄影" }]));
  expect(world().blocks.get(added.data.id)?.catalog?.keywords).toEqual(["forest"]);
  for (const args of [image, { channel: EVENT, kind: "text", body: sourceText, tidy: { lang: "en" } } as const]) {
    const priv = await api.commands.addItem.run({ ...args, private: true });
    if (!priv.ok) throw new Error(priv.error.code);
    expect(world().blocks.get(priv.data.id)?.catalog).toBeUndefined();
  }
  await device.settle();
  expect(await jobs(device)).toHaveLength(0);
  expect(ai).not.toHaveBeenCalled();
  device.dispose();
});

test("offline note bylines appear only after sync and never replace a manual byline", async () => {
  const ai = vi.fn(async () => creditReply());
  const { api, read, device, world } = open({ services: { ai } });
  await read();
  device.online(false);
  const note = { channel: EVENT, kind: "text", title: "Note", body: sourceText, tidy: { lang: "en", keepTitle: true } } as const;
  const a = await api.commands.addItem.run(note);
  device.tick(5);
  const b = await api.commands.addItem.run({ ...note, title: "Another note", creator: [{ name: "Manual" }] });
  if (!a.ok || !b.ok) throw new Error("Upload failed");
  await device.settle();
  expect(await jobs(device)).toHaveLength(2);
  expect(ai).not.toHaveBeenCalled();
  device.online(true);
  await vi.waitFor(() => expect(world().blocks.get(b.data.id)?.catalog?.entries).toEqual(descriptions));
  expect(world().blocks.get(a.data.id)?.creator?.[0]).toEqual({ name: "Pine Studio", roleName: "Writing" });
  expect(world().blocks.get(b.data.id)?.creator).toEqual([{ name: "Manual" }]);
  expect(world().blocks.get(b.data.id)?.catalog?.byline).toBeUndefined();
  device.dispose();
});

test("late credits and tags are discarded when the note changes", async () => {
  const gate = gateOf();
  const ai = vi.fn(async () => {
    await gate.wait;
    return creditReply();
  });
  const { api, read, device, world } = open({ services: { ai } });
  await read();
  const a = await api.commands.addItem.run({ channel: EVENT, kind: "text", title: "Note", body: sourceText, tidy: { lang: "en" } });
  if (!a.ok) throw new Error(a.error.code);
  await vi.waitFor(() => expect(ai).toHaveBeenCalled());
  await api.edit("b", a.data.id, "body", "Edited note");
  gate.release();
  await vi.waitFor(async () => expect(await jobs(device)).toHaveLength(0));
  const note = world().blocks.get(a.data.id);
  expect(note?.body).toBe("Edited note");
  expect(note?.creator).toBeUndefined();
  expect(note?.catalog).toBeUndefined();
  device.dispose();
});

const cohost = "did:zu:cohost";
const photo = {
  kind: "image",
  title: "Community gathering",
  picture: { bytes: PNG, type: "image/png", w: 4, h: 3 },
  tidy: { lang: "en" },
} as const;
const photographer = [{ name: "River Studio", roleName: "Photography" }];

test.each([HOST, cohost, COORD])("a photo without evidence stays unsigned until %s adds the photographer", async (who) => {
  const { api, device, read, world } = open();
  device.seed(HOST, { type: "ev/hosts", key: HOST + "~e1", to: CITY, at: now - 90000000, body: { hosts: [HOST, cohost] } });
  await read();
  const result = await api.commands.addItem.run({ ...photo, channel: EVENT });
  if (!result.ok) throw new Error(result.error.code);
  const { id } = result.data;
  const published = async () =>
    checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(device.ctx.city.now()).archiveMaterials[0];
  const block = () => world().blocks.get(id);
  await device.settle();
  expect(block()?.creator).toBeUndefined();
  expect((await published())?.creator).toBeUndefined();
  expect(device.records("arc/sharer")).toHaveLength(0);
  expect(device.calls.some((c) => c.call === "chat")).toBe(false);
  device.as(who, who === COORD ? ["coordinator"] : []);
  await read();
  if (who !== COORD) {
    expect(block()?.may.share).toBe(false);
    expect(block()?.may.addCreator).toBe(true);
    expect((await api.commands.edit.run({ id, kind: "b", key: "sharer", sharerWho: "Extra" })).ok).toBe(false);
    expect((await api.commands.setCredits.run({ id, clear: true })).ok).toBe(false);
  }
  device.online(false);
  expect((await api.commands.setCredits.run({ id, creator: photographer })).ok).toBe(true);
  expect(block()?.creator).toEqual(photographer);
  expect(block()?.by).toBe(ADA);
  await read();
  expect((await published())?.creator).toEqual(photographer);
  if (who !== COORD) {
    expect((await api.commands.setCredits.run({ id, creator: [{ name: "Other" }] })).ok).toBe(false);
    expect((await api.commands.setCredits.run({ id, clear: true })).ok).toBe(false);
  }
  device.dispose();
});

test("a host can fill a missing photographer without modifying existing contributions", async () => {
  const { api, device, read, world } = open();
  const credits = { agent: [{ name: "Studio", roleName: "Retouching" }], contributor: [{ name: "Editor" }] };
  await read();
  const result = await api.commands.addItem.run({ ...photo, channel: EVENT, ...credits });
  if (!result.ok) throw new Error(result.error.code);
  const { id } = result.data;
  device.as(HOST);
  await read();
  device.online(false);
  expect((await api.commands.setCredits.run({ id, creator: photographer, agent: [{ name: "Another", roleName: "Camera" }] })).ok).toBe(
    false,
  );
  expect((await api.commands.setCredits.run({ id, creator: photographer, remove: ["agent"] })).ok).toBe(false);
  expect((await api.commands.setCredits.run({ id, creator: photographer })).ok).toBe(true);
  expect(world().blocks.get(id)).toMatchObject({ ...credits, creator: photographer });
  expect(device.records("arc/sharer")[0]?.body).toEqual({ credits: { creator: photographer } });
  device.dispose();
});

test("hosting another event or adding a link to it does not grant creator rights", async () => {
  const { api, read, device, world } = open();
  const stranger = "did:zu:other";
  device.seed(stranger, {
    type: "ev/event",
    key: "other",
    to: CITY,
    at: now - 99000000,
    body: { title: "Other event", start: now - 86000000, end: now - 80000000, place: "Square", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: stranger + "~other", to: CITY, at: now - 98000000, body: { ok: true } });
  await read();
  const result = await api.commands.addItem.run({ ...photo, channel: EVENT });
  if (!result.ok) throw new Error(result.error.code);
  const { id } = result.data;
  const block = () => world().blocks.get(id);
  const source = block()?.ref;
  if (!source) throw new Error("Missing source");
  device.seed(stranger, { type: "arc/connect", key: "cross", to: CITY, at: now + 1, body: { chan: stranger + "~other", to: source } });
  device.as(stranger);
  await read();
  expect(block()?.in.some((c) => c.chan === idOf(stranger + "~other"))).toBe(true);
  expect(block()?.may.addCreator).toBeFalsy();
  expect((await api.commands.setCredits.run({ id, creator: photographer })).ok).toBe(false);
  device.seed(stranger, {
    type: "arc/sharer",
    key: archiveCreatorKey(source),
    to: CITY,
    at: now + 2,
    body: { credits: { creator: photographer } },
  });
  await read();
  expect(block()?.creator).toBeUndefined();
  const m = checkUnit(archiveMaterialsUnit(CITY), await device.ctx.store.query({ to: CITY })).resolve(
    device.ctx.city.now(),
  ).archiveMaterials;
  expect(m[0]?.creator).toBeUndefined();
  device.dispose();
});

test("hosts cannot reassign an existing photographer or add credits to private photos", async () => {
  const { api, read, world, device } = open();
  await read();
  const named = await api.commands.addItem.run({ ...photo, channel: EVENT, creator: photographer });
  device.tick(2);
  const personal = await api.commands.addItem.run({ ...photo, channel: EVENT, private: true });
  if (!named.ok || !personal.ok) throw new Error("Upload failed");
  device.as(HOST);
  await read();
  for (const {
    data: { id },
  } of [named, personal]) {
    expect(world().blocks.get(id)?.may.addCreator).toBeFalsy();
    expect((await api.commands.setCredits.run({ id, creator: [{ name: "Someone" }] })).ok).toBe(false);
  }
  expect(world().blocks.get(named.data.id)?.creator).toEqual(photographer);
  device.dispose();
});

test("a cold recap reads eligible files in the requested language and keeps an edited manuscript ahead of slides", async () => {
  const { device, world } = open();
  const model = device.model<ArchiveModel>("archive");
  const remote = new Map<string, Uint8Array>();
  const files = vi.spyOn(device.ctx.files, "read").mockImplementation(async (key) => remote.get(key));
  const records = [
    ["en", "a", "Edited", true],
    ["en", "b", "Transcript", false],
    ["zh-Hans", "c", "中文", true],
  ] as const;
  for (const [lang, file, title, edited] of records) {
    const bytes = articleBytes(lang, {
      ...(edited ? { title } : {}),
      sections: [{ ...(edited ? { title: "Part" } : {}), slide: 1, t: 0, paragraphs: [{ t: 0, text: "Sample" }] }],
    });
    remote.set(file, bytes);
    device.seed(HOST, {
      type: "arc/article",
      key: file,
      to: CITY,
      at: now - 700000 + remote.size,
      body: { work: "probe", kind: "recap", event: `${HOST}~e1`, lang, file, size: bytes.length, title },
    });
  }
  await device.settle();
  const id = idOf("work:probe");
  expect(world().blocks.get(id)?.articleCredits?.get("zh-Hans")?.title).toBe("中文");
  await model.loadArticles?.([id], "en");
  await device.settle();
  expect(world().blocks.get(id)?.articles?.get("en")?.title).toBe("Edited");
  expect(files).not.toHaveBeenCalledWith("c");
  device.dispose();
});

async function coldEditions() {
  const { device, world } = open();
  const model = device.model<ArchiveModel>("archive");
  const remote = new Map<string, Uint8Array>();
  for (const lang of ["zh-Hans", "en", "hi"]) {
    const bytes = articleBytes(lang, {
      title: lang,
      sections: [{ title: "Part", slide: 1, t: 0, paragraphs: [{ t: 0, text: lang }] }],
    });
    const file = blobRef(bytes, "application/json").ref.toString();
    remote.set(lang, bytes);
    device.seed(HOST, {
      type: "arc/article",
      key: lang,
      to: CITY,
      body: { work: "editions", kind: "recap", event: `${HOST}~e1`, lang, file, size: bytes.length, title: lang },
    });
  }
  await device.settle();
  const id = idOf("work:editions");
  const block = () => world().blocks.get(id);
  const file = (lang: string) => block()?.articleCredits?.get(lang)?.file;
  return { device, model, remote, id, block, file };
}

test("default previews read English alone and allow a second attempt after a miss", async () => {
  const { device, model, remote, id, file, block } = await coldEditions();
  const read = vi.spyOn(device.ctx.files, "read").mockResolvedValueOnce(undefined).mockResolvedValue(remote.get("en"));
  await model.loadArticles?.([id]);
  expect(read.mock.calls).toEqual([[file("en")]]);
  await model.loadArticles?.([id]);
  expect(block()?.articles?.get("en")?.title).toBe("en");
  expect(read.mock.calls).toEqual([[file("en")], [file("en")]]);
  device.dispose();
});

test("a targeted read publishes a parsed edition even while another language is stalled", async () => {
  const { device, model, remote, id, file, block } = await coldEditions();
  const gate = gateOf();
  vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid) => {
    if (cid === file("hi")) await gate.wait;
    return remote.get(cid === file("zh-Hans") ? "zh-Hans" : "en");
  });
  const all = model.loadTapes?.([id]);
  try {
    await device.settle();
    expect(await model.commands.readRange.run({ ref: "work:editions", lang: "zh-Hans", part: "article", limit: 1 })).toMatchObject({
      ok: true,
    });
    expect(block()?.articles?.get("zh-Hans")?.title).toBe("zh-Hans");
  } finally {
    gate.release();
    await all;
    device.dispose();
  }
});

test("a later local file arrival recovers a missed edition without reopening the reader", async () => {
  const { device, model, remote, id, block } = await coldEditions();
  await model.loadArticles?.([id], "zh-Hans");
  expect(block()?.articles?.has("zh-Hans")).toBeFalsy();
  const bytes = remote.get("zh-Hans");
  if (!bytes) throw new Error("Missing test edition");
  await device.ctx.files.put(bytes, "application/json");
  await device.settle();
  expect(block()?.articles?.get("zh-Hans")?.title).toBe("zh-Hans");
  device.dispose();
});

test("a preview and a foreground request share one active read and can retry a stalled edition", async () => {
  const { device, model, remote, id, block } = await coldEditions();
  const gate = gateOf();
  const read = vi.spyOn(device.ctx.files, "read").mockImplementation(async () => {
    await gate.wait;
    return undefined;
  });
  const preview = model.loadArticles?.([id], "en");
  try {
    await device.settle();
    const opened = model.loadEdition?.(id, "en");
    await device.settle();
    expect(read).toHaveBeenCalledTimes(1);
    device.tick(16_000);
    await device.settle();
    read.mockResolvedValue(remote.get("en"));
    expect(await model.loadEdition?.(id, "en")).toBe("ready");
    expect(read).toHaveBeenCalledTimes(2);
    expect(block()?.articles?.get("en")?.title).toBe("en");
    gate.release();
    await Promise.all([opened, preview]);
    expect(block()?.articles?.get("en")?.title).toBe("en");
  } finally {
    gate.release();
    device.dispose();
  }
});

test("a selected edition distinguishes absent, invalid and stale reads after a viewer change", async () => {
  const { device, model, remote, id } = await coldEditions();
  const gate = gateOf();
  const read = vi.spyOn(device.ctx.files, "read").mockResolvedValue(new Uint8Array([1, 2]));
  expect(await model.loadEdition?.(id, "es")).toBe("missing");
  expect(read).not.toHaveBeenCalled();
  expect(await model.loadEdition?.(id, "en")).toBe("invalid");
  read.mockImplementation(async () => {
    await gate.wait;
    return remote.get("zh-Hans");
  });
  const opened = model.loadEdition?.(id, "zh-Hans");
  await device.settle();
  device.as(COORD);
  gate.release();
  expect(await opened).toBe("stale");
  read.mockResolvedValue(undefined);
  expect(await model.loadEdition?.(id, "zh-Hans")).toBe("unavailable");
  device.dispose();
});

test("closing a work while it downloads prevents delivery and later requests", async () => {
  const { device, model, remote, id, block } = await coldEditions();
  const gate = gateOf();
  const read = vi.spyOn(device.ctx.files, "read").mockImplementation(async () => {
    await gate.wait;
    return remote.get("en");
  });
  const opened = model.loadEdition?.(id, "en");
  await device.settle();
  device.seed(HOST, { type: "arc/mark", key: "work:editions", to: CITY, at: now + 10, body: { to: "drop" } });
  await device.settle();
  gate.release();
  expect(await opened).toBe("forbidden");
  expect(block()?.may.see).toBeFalsy();
  expect(await model.loadEdition?.(id, "en")).toBe("forbidden");
  expect(read).toHaveBeenCalledTimes(1);
  device.dispose();
});

test("a revised edition stays selected after an older request finishes", async () => {
  const { device, model, remote, id, block } = await coldEditions();
  const gate = gateOf();
  const revised = articleBytes("en", {
    title: "Revised",
    sections: [{ title: "Part", slide: 1, t: 0, paragraphs: [{ t: 0, text: "Revised edition" }] }],
  });
  const file = blobRef(revised, "application/json").ref.toString();
  vi.spyOn(device.ctx.files, "read").mockImplementation(async (cid) => {
    if (cid === file) return revised;
    await gate.wait;
    return remote.get("en");
  });
  const opened = model.loadEdition?.(id, "en");
  await device.settle();
  device.seed(HOST, {
    type: "arc/article",
    key: "en",
    to: CITY,
    at: now + 10,
    body: { work: "editions", kind: "recap", event: `${HOST}~e1`, lang: "en", file, size: revised.length, title: "Revised" },
  });
  await device.settle();
  try {
    expect(await model.loadEdition?.(id, "en")).toBe("ready");
    gate.release();
    expect(await opened).toBe("stale");
    expect(block()?.articles?.get("en")?.title).toBe("Revised");
  } finally {
    gate.release();
    device.dispose();
  }
});
