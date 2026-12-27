import { driveArchive } from "./cmd-driver.ts";
// @vitest-environment happy-dom

import { cell, transcriptBytes, utf8 } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages, appWords } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { blobRef } from "@pol/zu";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { audioPartFileName, encodeWav16, formatTranscriptText, transcriptFileName } from "../src/client/lib/tape.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, ArcTape } from "../src/model.ts";
import { archiveOf as screenArchiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { choose, page, settle, unmount } = await import("./screens/draw.tsx");

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("formatTranscriptText includes timestamps, renamed speaker display names, default speaker labels, and revised text", () => {
  const tape: ArcTape = {
    ...data.TAPE,
    names: new Map([["1", "林夏"]]),
    segs: [
      { t: 1_000, d: 3_000, sp: "1", text: "大家好，今天讲可携带身份（修订版）。" },
      { t: 65_000, d: 4_000, sp: "2", text: "补充一个离线同步的例子。" },
      { t: 125_000, d: 2_000, sp: "", text: "全场鼓掌。" },
    ],
    tr: "",
    trText: [],
  };
  const out = formatTranscriptText(tape, "城邦夜谈：身份怎么带走", appWords("archive"));
  expect(out).toBe(
    [
      "城邦夜谈：身份怎么带走",
      "",
      "[0:01] 林夏: 大家好，今天讲可携带身份（修订版）。",
      "[1:05] 说话人 2: 补充一个离线同步的例子。",
      "[2:05] 全场鼓掌。",
      "",
    ].join("\n"),
  );
  expect(transcriptFileName("录音 / 城邦夜谈：身份怎么带走")).toBe("录音 - 城邦夜谈：身份怎么带走.txt");
  expect(audioPartFileName("城邦夜谈", { n: 0, file: "c1", size: 100, t0: 0, dur: 1000, mime: "audio/mp4", lv: "" }, 1, 0)).toBe(
    "城邦夜谈.m4a",
  );
  expect(audioPartFileName("城邦夜谈", { n: 5, file: "c2", size: 100, t0: 1000, dur: 1000, mime: "audio/mpeg", lv: "" }, 2, 1)).toBe(
    "城邦夜谈-part-2.mp3",
  );
});

test("encodeWav16 builds a valid RIFF/WAVE PCM header and interleaved samples", () => {
  const wav = encodeWav16([new Float32Array([0, 0.5, -0.5, 1])], 16_000);
  const magic = String.fromCharCode(...wav.subarray(0, 4));
  const wave = String.fromCharCode(...wav.subarray(8, 12));
  expect(magic).toBe("RIFF");
  expect(wave).toBe("WAVE");
  expect(wav.byteLength).toBe(44 + 4 * 2);
});

test("single-part recording page offers direct audio download and transcript download; missing audio keeps transcript download", async () => {
  const savedTexts: { name: string; text: string }[] = [];
  const renamedTape: ArcTape = {
    ...data.TAPE,
    names: new Map([["1", "阿达"]]),
    segs: [
      { t: 1_000, d: 3_000, sp: "1", text: "修订后的第一句。" },
      { t: 6_000, d: 2_000, sp: "", text: "第二句。" },
    ],
  };
  const base = screenArchiveOf({});
  const custom: Archive = { ...base, tapes: new Map([[renamedTape.id, renamedTape]]) };

  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(custom)),
    saveText: (text, name) => savedTexts.push({ name, text }),
  });

  const audioLink = box.querySelector<HTMLAnchorElement>('a[download$=".webm"]');
  expect(audioLink).not.toBeNull();
  expect(audioLink?.getAttribute("href")).toBe("blob:bafy-audio");
  expect(audioLink?.textContent).toContain("下载录音");

  const txtBtn = [...box.querySelectorAll<HTMLButtonElement>(".ar-ftop button")].find((b) => b.textContent?.includes("下载转写稿"));
  expect(txtBtn).toBeDefined();
  await act(async () => txtBtn?.click());
  expect(savedTexts).toHaveLength(1);
  expect(savedTexts[0]?.name).toBe("全程录音.txt");
  expect(savedTexts[0]?.text).toContain("[0:01] 阿达: 修订后的第一句。");
  expect(savedTexts[0]?.text).toContain("[0:06] 第二句。");
  await unmount();

  const missingBox = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(custom)),
    useFile: () => undefined,
    missing: async () => true,
    online: () => false,
    saveText: (text, name) => savedTexts.push({ name, text }),
  });
  const disabledAudio = [...missingBox.querySelectorAll<HTMLButtonElement>(".ar-ftop button")].find((b) =>
    b.textContent?.includes("下载录音"),
  );
  expect(disabledAudio?.disabled).toBe(true);
  expect(missingBox.textContent).toContain("录音文件尚未同步");

  const offlineTxtBtn = [...missingBox.querySelectorAll<HTMLButtonElement>(".ar-ftop button")].find((b) =>
    b.textContent?.includes("下载转写稿"),
  );
  expect(offlineTxtBtn?.disabled).toBe(false);
  await act(async () => offlineTxtBtn?.click());
  expect(savedTexts).toHaveLength(2);
});

test("multi-part recording offers full merged download and per-part downloads, and hides audio download when parts are empty", async () => {
  const downloads: { mode: string; cids: string[]; title: string }[] = [];
  const multiTape: ArcTape = {
    ...data.TAPE,
    dur: 240_000,
    parts: [
      { n: 0, file: "bafy-part-0", size: 600_000, t0: 0, dur: 120_000, mime: "audio/webm", lv: "12345" },
      { n: 1, file: "bafy-part-1", size: 700_000, t0: 120_000, dur: 120_000, mime: "audio/webm", lv: "54321" },
    ],
  };
  const base = screenArchiveOf({});
  const multiArchive: Archive = { ...base, tapes: new Map([[multiTape.id, multiTape]]) };

  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(multiArchive)),
    saveRecording: async (parts, title, merged) => {
      downloads.push({ mode: merged ? "full" : "part", cids: parts.map((p) => p.file), title });
      return true;
    },
  });

  const trigger = [...box.querySelectorAll<HTMLButtonElement>(".ar-ftop button")].find((b) => b.textContent?.includes("下载录音"));
  expect(trigger).toBeDefined();
  await act(async () => {
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  const menuItems = [...document.querySelectorAll<HTMLElement>(".ui-menu-item")];
  expect(menuItems.length).toBe(3);
  await choose(menuItems, "全程录音（WAV）");
  expect(downloads[0]).toEqual({
    mode: "full",
    cids: ["bafy-part-0", "bafy-part-1"],
    title: "全程录音",
  });

  await act(async () => {
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  const partItems = [...document.querySelectorAll<HTMLElement>(".ui-menu-item")];
  const secondPart = partItems.find((el) => el.textContent?.includes("第 2 段"));
  expect(secondPart).toBeDefined();
  await act(async () => secondPart?.click());
  await settle();
  expect(downloads[1]).toEqual({
    mode: "part",
    cids: ["bafy-part-1"],
    title: "全程录音",
  });
  await unmount();

  const textOnlyTape: ArcTape = { ...data.TAPE, parts: [] };
  const textOnlyArchive: Archive = { ...base, tapes: new Map([[textOnlyTape.id, textOnlyTape]]) };
  const noAudioBox = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(textOnlyArchive)),
  });
  expect([...noAudioBox.querySelectorAll("button, a")].some((el) => el.textContent?.includes("下载录音"))).toBe(false);
  expect([...noAudioBox.querySelectorAll("button")].some((el) => el.textContent?.includes("下载转写稿"))).toBe(true);
});

test("offline device reads synced transcript and locally cached recording bytes while reporting uncached recording parts as unsynced", async () => {
  vi.useRealTimers();
  const device = start(archive, { me: ADA, residents: [HOST, ADA, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: NOW - 100_000_000,
    body: { title: "离线研讨会", start: NOW - 3_600_000, end: NOW + 3_600_000, place: "主会场", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: NOW - 99_000_000, body: { ok: true } });

  const cachedAudioBytes = utf8("WEBM-CACHED-AUDIO-PART-0");
  const cachedAudioCid = blobRef(cachedAudioBytes, "audio/webm").ref.toString();
  device.files.set(cachedAudioCid, { bytes: cachedAudioBytes, type: "audio/webm", state: "sent" });
  const transcriptRaw = transcriptBytes({
    segs: [
      { t: 2_000, d: 3_000, sp: "1", text: "离线也能导出整份文字稿。" },
      { t: 8_000, d: 2_000, sp: "2", text: "已缓存的录音分段同样离线可取。" },
    ],
  });
  const transcriptCid = blobRef(transcriptRaw, "application/json").ref.toString();
  device.files.set(transcriptCid, { bytes: transcriptRaw, type: "application/json", state: "sent" });
  const remoteUncachedCid = "bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  device.seed(ADA, {
    type: "tape/take",
    key: "take-offline",
    to: CITY,
    at: NOW - 1_800_000,
    body: {
      event: `${HOST}~e1`,
      title: "离线研讨会录音",
      start: NOW - 1_800_000,
      end: NOW - 1_200_000,
      speakers: [
        { sp: "1", name: "主持人陈默" },
        { sp: "2", name: "嘉宾林夏" },
      ],
      parts: [
        { n: 0, file: cachedAudioCid, size: cachedAudioBytes.byteLength, t0: 0, dur: 300_000, mime: "audio/webm", lv: "3456" },
        { n: 1, file: remoteUncachedCid, size: 512_000, t0: 300_000, dur: 300_000, mime: "audio/webm", lv: "4567" },
      ],
      text: { file: transcriptCid, size: transcriptRaw.byteLength },
    },
  });

  const api = driveArchive(device.model<ArchiveModel>("archive"));
  await device.settle();
  await api.loadTapes?.([`${ADA}~take-offline`]);
  await device.settle();

  device.online(false);

  const snap = api.sources.archive.getSnapshot();
  const tape = snap.tapes.get(`${ADA}~take-offline`);
  expect(tape).toBeDefined();
  if (!tape) throw new Error("missing synced tape");

  const exportedText = formatTranscriptText(tape, "离线研讨会录音", appWords("archive"));
  expect(exportedText).toContain("[0:02] 主持人陈默: 离线也能导出整份文字稿。");
  expect(exportedText).toContain("[0:08] 嘉宾林夏: 已缓存的录音分段同样离线可取。");

  expect(await api.readFile(cachedAudioCid)).toEqual(cachedAudioBytes);
  expect(await api.readFile(remoteUncachedCid)).toBeUndefined();
});

test("recordings prefer a complete language and never mix raw or stale lines into the selected text or download", async () => {
  const saved = vi.fn();
  const tape: ArcTape = {
    ...data.TAPE,
    tr: "",
    trText: [],
    langs: new Map([
      [
        "zh-Hans",
        new Map([
          [1000, { text: "身份与迁移", of: "" }],
          [6000, { text: "旧译", of: "stale" }],
        ]),
      ],
      [
        "en",
        new Map([
          [1000, { text: "Identity.", of: "" }],
          [6000, { text: "Migration.", of: "" }],
        ]),
      ],
    ]),
  };
  const w = { ...screenArchiveOf({}), tapes: new Map([[tape.id, tape]]) };
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, { pref: { tr: "" } }, undefined, [], {
    useArchive: hookOf(cell(w)),
    saveText: saved,
  });
  const download = [...box.querySelectorAll<HTMLButtonElement>(".ar-ftop button")].find((button) =>
    button.textContent?.includes("下载转写稿"),
  );
  expect(box.querySelector(".ar-lang-btn")?.textContent).toBe("English");
  expect(box.querySelector(".ar-script")?.textContent).toContain("Migration.");
  await act(async () => download?.click());
  expect(saved.mock.calls[0]?.[0]).toContain("Migration.");
  expect(saved.mock.calls[0]?.[0]).not.toContain("先从迁移说起");
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await act(async () => document.body.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="zh-Hans"]')?.click());
  expect(box.querySelector(".ar-script")?.textContent).toContain("身份与迁移");
  expect(box.querySelector(".ar-script")?.textContent).not.toContain("先从迁移说起");
  expect(box.querySelector(".ar-script")?.textContent).not.toContain("旧译");
  await act(async () => download?.click());
  expect(saved.mock.calls[1]?.[0]).toContain("身份与迁移");
  expect(saved.mock.calls[1]?.[0]).not.toContain("先从迁移说起");
});

function recordingPanel(id: string, initial: string) {
  const path = `/archive/b/${id}`;
  const panel = cell({
    activePanelId: "archive",
    app: "archive",
    rest: `b/${id}`,
    path,
    search: initial,
    hash: "",
    from: undefined,
    missing: null,
    move: 1,
    moved: true,
    y: 0,
  });
  const go = async (search: string) => {
    const info = panel.getSnapshot();
    await act(async () => panel.set({ ...info, search, move: info.move + 1 }));
  };
  return { panel, go };
}

test.each(["audio", "deck"] as const)("%s follows successive search hits in place, including zero and another part", async (kind) => {
  const base = screenArchiveOf({});
  const id = kind === "deck" ? data.DOC : data.AUDIO;
  const block = base.blocks.get(id);
  if (!block) throw new Error("Missing recording");
  const tape: ArcTape = {
    ...data.TAPE,
    parts: [
      { n: 0, file: "first", size: 512, t0: 0, dur: 30_000, mime: "audio/webm", lv: "" },
      { n: 1, file: "second", size: 512, t0: 30_000, dur: 30_000, mime: "audio/webm", lv: "" },
    ],
  };
  const state = cell<Archive>({
    ...base,
    blocks: new Map(base.blocks).set(id, { ...block, kind, take: tape.id }),
    tapes: new Map([[tape.id, tape]]),
  });
  const { panel, go } = recordingPanel(id, "?t=12.35");
  const box = await page(`b/${id}`, {}, undefined, [], { usePanelInfo: hookOf(panel), useArchive: hookOf(state) });
  const audio = box.querySelector("audio");
  if (!audio) throw new Error("Missing player");
  const loaded = async () => {
    Object.defineProperty(audio, "readyState", { configurable: true, value: 1 });
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
  };
  await loaded();
  expect(audio.currentTime).toBe(12.35);
  await go("?t=23.5");
  expect(box.querySelector("audio")).toBe(audio);
  expect(audio.currentTime).toBe(23.5);
  await go("?t=0");
  expect(audio.currentTime).toBe(0);
  await go("?t=42.35");
  expect(audio.getAttribute("src")).toBe("blob:second");
  Object.defineProperty(audio, "readyState", { configurable: true, value: 0 });
  await go("?t=44.75");
  await loaded();
  expect(audio.currentTime).toBe(14.75);
  expect(audio.paused).toBe(true);
  audio.currentTime = 18;
  await act(async () => state.set({ ...state.getSnapshot(), tapes: new Map([[tape.id, { ...tape }]]) }));
  expect(audio.currentTime).toBe(18);
  await go("?t=invalid");
  expect(audio.currentTime).toBe(18);
});

test("an open recording fetches new translations only once per revision, including failed reads", async () => {
  const base = screenArchiveOf({});
  const withTape = (revision: string): Archive => ({
    ...base,
    tapes: new Map([[data.TAPE.id, { ...data.TAPE, revision }]]),
  });
  const state = cell(withTape("first"));
  const loadTapes = vi.fn(async () => undefined);
  await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], { useArchive: hookOf(state), loadTapes });
  expect(loadTapes).toHaveBeenCalledWith([data.TAPE.id]);
  await act(async () => state.set(withTape("first")));
  expect(loadTapes).toHaveBeenCalledTimes(1);
  loadTapes.mockRejectedValueOnce(new Error("offline"));
  await act(async () => state.set(withTape("translation")));
  expect(loadTapes).toHaveBeenCalledTimes(2);
  await act(async () => state.set(withTape("translation")));
  expect(loadTapes).toHaveBeenCalledTimes(2);
});

test("an open deck loads its own articles on publication even without a recording", async () => {
  const base = screenArchiveOf({});
  const slide = base.blocks.get(data.DOC);
  if (!slide) throw new Error("Missing slide");
  const withDeck = (revision: string, recording = ""): Archive => ({
    ...base,
    blocks: new Map(base.blocks).set(data.DOC, { ...slide, kind: "deck", take: recording ? data.TAPE.id : "", revision }),
    tapes: new Map([[data.TAPE.id, { ...data.TAPE, revision: recording }]]),
  });
  const state = cell(withDeck("first"));
  const loadTapes = vi.fn(async () => undefined);
  await page(`c/${data.EVENT}/b/${data.DOC}`, {}, undefined, [], { useArchive: hookOf(state), loadTapes });
  expect(loadTapes).toHaveBeenCalledWith([data.DOC]);
  await act(async () => state.set(withDeck("article")));
  await act(async () => state.set(withDeck("article")));
  expect(loadTapes).toHaveBeenCalledTimes(2);
  await act(async () => state.set(withDeck("article", "recording")));
  await act(async () => state.set(withDeck("article", "translation")));
  expect(loadTapes).toHaveBeenCalledTimes(4);
  expect(loadTapes).toHaveBeenLastCalledWith([data.DOC]);
});

test.each([
  ["", "en", "en"],
  ["?article=zh-Hans", "zh-Hans", "zh-Hans"],
  ["?article=orig", "und", ""],
  ["", "en", ""],
])("the published body stays readable while other editions arrive first (%s, %s, %s)", async (search, lang, key) => {
  const base = screenArchiveOf({});
  const item = base.blocks.get(data.DOC);
  if (!item) throw new Error("Missing item");
  const blocks = new Map(base.blocks);
  blocks.delete(item.id);
  const state = cell<Archive>({ ...base, blocks });
  const { panel } = recordingPanel(item.id, search);
  const body = (text: string) => ({
    title: "Field notes",
    lead: "Lead",
    sections: [{ title: "Findings", t: 0, slide: 0, paragraphs: [{ text, t: 0 }] }],
  });
  const loadEdition = vi.fn(() => new Promise<never>(() => {}));
  const box = await page(`b/${item.id}`, {}, undefined, [], {
    useArchive: hookOf(state),
    usePanelInfo: hookOf(panel),
    readPublicArticle: async () => ({ lang, article: body("Published text") }),
    loadEdition,
  });
  function check(text: string, label = lang) {
    expect(box.querySelector("article")?.lang).toBe(label);
    expect(box.querySelector("article")?.textContent).toContain(text);
    expect(box.querySelector(".ar-ms-wait")).toBeNull();
  }
  check("Published text");
  const receive = async (languages: string[], ready = false) => {
    const block = {
      ...item,
      kind: "article" as const,
      articleCredits: new Map(languages.map((code) => [code, { by: item.by, key: code, lang: code, file: code }])),
      articles: new Map([["de", body("Andere Sprache")], ...(ready ? [[key, body("Local text")] as const] : [])]),
    };
    await act(async () => state.set({ ...base, blocks: new Map(base.blocks).set(item.id, block) }));
  };
  await receive(["de"]);
  check("Published text");
  expect(loadEdition).not.toHaveBeenCalled();
  await receive(["de", key]);
  check("Published text");
  expect(loadEdition).toHaveBeenCalledWith(item.id, key);
  await receive(["de", key], true);
  check("Local text", key);
});

test.each(["recap", "article"] as const)("an open %s fetches only its selected edition even when linked to a recording", async (kind) => {
  const base = screenArchiveOf({});
  const slide = base.blocks.get(data.DOC);
  if (!slide) throw new Error("Missing slide");
  const block = {
    ...slide,
    kind,
    take: data.TAPE.id,
    articleCredits: new Map(["en", "zh-Hans"].map((lang) => [lang, { by: slide.by, key: lang, lang, file: lang }])),
  };
  const { panel, go } = recordingPanel(data.DOC, "");
  const loadTapes = vi.fn(async () => undefined);
  const loadEdition = vi.fn(async () => "missing" as const);
  await page(`c/${data.EVENT}/b/${data.DOC}`, {}, undefined, [], {
    useArchive: hookOf(cell({ ...base, blocks: new Map(base.blocks).set(data.DOC, block) })),
    usePanelInfo: hookOf(panel),
    loadTapes,
    loadEdition,
  });
  expect(loadTapes).not.toHaveBeenCalled();
  expect(loadEdition.mock.calls).toEqual([[data.DOC, "en"]]);
  await go("?article=zh-Hans");
  expect(loadEdition).toHaveBeenLastCalledWith(data.DOC, "zh-Hans");
  await go("?article=zh-Hans&t=42");
  expect(loadEdition).toHaveBeenCalledTimes(2);
  await go("?article=zh-CN");
  expect(loadEdition).toHaveBeenCalledTimes(2);
  await go("?article=en-US");
  expect(loadEdition).toHaveBeenLastCalledWith(data.DOC, "en");
  await go("");
  expect(loadEdition).toHaveBeenLastCalledWith(data.DOC, "en");
  expect(loadTapes).not.toHaveBeenCalled();
});

test("the reader heading and summary follow the edition even if another record arrived first", async () => {
  const base = screenArchiveOf({});
  const slide = base.blocks.get(data.DOC);
  if (!slide) throw new Error("Missing slide");
  const records = ["fr", "en", "zh-Hans"];
  const block = {
    ...slide,
    kind: "recap" as const,
    by: HOST,
    title: "First title",
    body: "First summary",
    may: { ...slide.may, mine: false },
    articleCredits: new Map(
      records.map((lang) => [lang, { by: HOST, key: lang, lang, file: lang, title: `${lang} title`, about: `${lang} summary` }]),
    ),
  };
  const { panel, go } = recordingPanel(data.DOC, "");
  const state = cell({ ...base, blocks: new Map(base.blocks).set(data.DOC, block) });
  const box = await page(`b/${data.DOC}`, {}, undefined, [], {
    useArchive: hookOf(state),
    usePanelInfo: hookOf(panel),
    loadEdition: vi.fn(async () => "unavailable" as const),
  });
  const check = (code: string) => {
    expect(box.querySelector("h1")?.textContent).toContain(`${code} title`);
    expect(box.querySelector(".ar-about")?.textContent).toContain(`${code} summary`);
  };
  check("en");
  await go("?article=zh-Hans");
  check("zh-Hans");
  await act(async () => box.querySelector<HTMLButtonElement>(".ar-lang-btn")?.click());
  await act(async () => document.querySelector<HTMLButtonElement>('.ar-lang-opt[lang="fr"]')?.click());
  check("fr");
  await act(async () => state.set({ ...state.getSnapshot(), me: "" }));
  check("zh-Hans");
});
