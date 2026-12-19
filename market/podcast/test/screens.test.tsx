// @vitest-environment happy-dom

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { type InternalRoute, readSafeFrom, withFrom } from "@pol/contract/routes";
import { appWords } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { SNAPSHOT } from "./fixture.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { PodcastPage } = await import("../src/client/page.tsx");
const { podcastStore } = await import("../src/client/store.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface PageOver {
  readonly search?: string;
  readonly go?: (to: string) => void;
  readonly toast?: (text: string) => void;
  readonly createEventDraft?: (event: string) => Promise<string>;
  readonly withBar?: boolean;
}

function page(sub: string, city?: Source<CityNow>, over: PageOver = {}): ReactNode {
  const store = podcastStore().create();
  const kit = standardKit({
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
    ...(city ? { useCity: hookOf(city) } : {}),
    ...(over.go ? { go: over.go } : {}),
    ...(over.toast ? { toast: over.toast } : {}),
    ...(over.withBar
      ? { renderFactorySlot: (_name: string, _owner: object, opts?: { fallback?: ReactNode }) => opts?.fallback ?? null }
      : {}),
  });
  const none = async (): Promise<void> => {};
  const search = over.search ?? "";
  return (
    <PodcastPage
      {...kit}
      sub={sub}
      renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
      useStudio={hookOf(SNAPSHOT)}
      useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
      usePlayer={hookOf({ playing: false, positionMs: 280_000, loading: false })}
      useWaves={hookOf(new Map<string, readonly number[]>())}
      useInputs={hookOf([])}
      useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
      useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
      useStore={hookOf(store)}
      actions={store.actions}
      createDraft={async () => "ep-43"}
      setFields={none}
      edit={none}
      undo={none}
      redo={none}
      bin={none}
      unbin={none}
      deleteDraft={none}
      addFiles={none}
      importTapeTake={none}
      createEventDraft={over.createEventDraft ?? (async () => "ev-1")}
      backTo={(fallback: InternalRoute) => readSafeFrom(search, fallback)}
      addKitMusic={none}
      refreshInputs={none}
      startRecording={none}
      markRecording={() => undefined}
      stopRecording={none}
      play={none}
      pause={() => undefined}
      seek={none}
      preparePlay={none}
      setDenoise={none}
      prepareNoise={none}
      exportEpisode={none}
      saveExport={none}
      copyNotes={async () => true}
      uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
      saveShow={none}
      setKit={none}
      transcribeEpisode={none}
      resumeTranscript={none}
      cancelTranscript={none}
      bookRoom={async () => ({ holdId: "h1", entryId: "e1" })}
      cancelRoomBooking={none}
      exportTranscript={none}
      t={appWords("podcast")}
    />
  );
}

async function draw(sub: string): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(page(sub)));
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

for (const [name, sub] of [
  ["home", ""],
  ["editor", "e/ep-42"],
  ["empty", "e/ep-41"],
  ["bin", "bin"],
] as const) {
  test(`podcast screen ${name} matches its snapshot`, async () => {
    const dir = join(import.meta.dirname, "screens");
    const p = join(dir, `${name}.html`);
    const got = await draw(sub);
    if (process.env.KEEP_SCREENS) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(p, got);
    }
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}

test("in a closed city the show's details are shown and cannot be changed, the music on this device still can; reopened, the form is back", async () => {
  const open: CityNow = { did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: Date.UTC(2026, 10, 20) });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(page("", city)));
  expect(box.textContent).toContain("山谷来信");
  const details = [...box.querySelectorAll("button")].find((b) => b.textContent === "节目资料") as HTMLButtonElement;
  await act(async () => details.click());
  const sheet = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("这座城已关闭，不能再修改节目资料。");
  expect(sheet.textContent).toContain("山谷来信");
  expect(sheet.textContent).toContain("阿泽");
  expect(sheet.querySelector("input[type=text], textarea, select")).toBeNull();
  expect([...sheet.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("保存");
  expect([...sheet.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("选择图片");
  expect(sheet.textContent).toContain("片头音乐");
  expect([...sheet.querySelectorAll("button")].some((b) => b.textContent === "选择音频" || b.textContent === "换一段")).toBe(true);

  act(() => city.set(open));
  const again = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(again.textContent).not.toContain("这座城已关闭");
  expect(again.querySelector("textarea")).not.toBeNull();
  expect([...again.querySelectorAll("button")].map((b) => b.textContent)).toContain("保存");
  act(() => root.unmount());
});

test("podcast editor filters field recordings by event tag and picks cover and shownotes from Archive materials", async () => {
  const fieldsSaved: { id: string; fields: unknown }[] = [];
  const richSnap = {
    ...SNAPSHOT,
    tapeTakes: [
      {
        key: "take-1",
        by: "did:zu:ada",
        title: "治理圆桌录音",
        start: SNAPSHOT.now - 7200_000,
        durationMs: 180_000,
        partCids: [{ cid: "bafy-t1", mime: "audio/webm", size: 1000, durMs: 180_000 }],
        marks: [],
        eventRef: "did:zu:host~ev1",
        eventTitle: "治理圆桌",
        tags: ["治理"],
      },
      {
        key: "take-2",
        by: "did:zu:ada",
        title: "音乐即兴夜",
        start: SNAPSHOT.now - 3600_000,
        durationMs: 120_000,
        partCids: [{ cid: "bafy-t2", mime: "audio/webm", size: 1000, durMs: 120_000 }],
        marks: [],
        eventRef: "did:zu:host~ev2",
        eventTitle: "即兴音乐会",
        tags: ["音乐"],
      },
    ],
    channels: [{ id: "did:zu:host~ev1", kind: "event" as const, title: "治理圆桌", at: SNAPSHOT.now - 7200_000, tags: ["治理"] }],
    archiveMaterials: [
      {
        id: "arc:did:zu:bob~img1",
        ref: "did:zu:bob~img1",
        source: "archive" as const,
        kind: "image" as const,
        workKind: "photo" as const,
        title: "治理圆桌海报",
        excerpt: "现场海报图",
        cid: "bafy-arc-cover",
        mime: "image/jpeg",
        tags: ["治理"],
        at: SNAPSHOT.now - 5000,
      },
      {
        id: "arc:did:zu:bob~note1",
        ref: "did:zu:bob~note1",
        source: "archive" as const,
        kind: "text" as const,
        workKind: "text" as const,
        title: "圆桌讨论要点",
        excerpt: "第一条关于数字主权的现场共识",
        fullText: "第一条关于数字主权的现场共识",
        tags: ["治理"],
        at: SNAPSHOT.now - 4000,
      },
    ],
    privateMaterials: [
      {
        id: "priv:did:zu:ada~n1",
        ref: "did:zu:ada~n1",
        source: "private" as const,
        kind: "text" as const,
        workKind: "text" as const,
        title: "未公开采访备忘",
        excerpt: "留给本期简介补充的背景说明",
        fullText: "留给本期简介补充的背景说明",
        tags: [],
        at: SNAPSHOT.now - 3000,
      },
    ],
  };

  const store = podcastStore().create();
  const kit = standardKit({
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
  });
  const none = async (): Promise<void> => {};
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <PodcastPage
        {...kit}
        sub="e/ep-41"
        renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
        useStudio={hookOf(richSnap)}
        useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
        usePlayer={hookOf({ playing: false, positionMs: 0, loading: false })}
        useWaves={hookOf(new Map<string, readonly number[]>())}
        useInputs={hookOf([])}
        useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
        useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
        useStore={hookOf(store)}
        actions={store.actions}
        createDraft={async () => "ep-43"}
        setFields={async (id, fields) => {
          fieldsSaved.push({ id, fields });
        }}
        edit={none}
        undo={none}
        redo={none}
        bin={none}
        unbin={none}
        deleteDraft={none}
        addFiles={none}
        importTapeTake={none}
        createEventDraft={async () => "ev-1"}
        backTo={(fallback: InternalRoute) => fallback}
        addKitMusic={none}
        refreshInputs={none}
        startRecording={none}
        markRecording={() => undefined}
        stopRecording={none}
        play={none}
        pause={() => undefined}
        seek={none}
        preparePlay={none}
        setDenoise={none}
        prepareNoise={none}
        exportEpisode={none}
        saveExport={none}
        copyNotes={async () => true}
        uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
        pickArchiveCover={async (cid, mime) => ({ cid, hash: "h-arc", mime, size: 42, path: "archive/cover" })}
        loadTapeQuotes={async () => []}
        saveShow={none}
        setKit={none}
        transcribeEpisode={none}
        resumeTranscript={none}
        cancelTranscript={none}
        exportTranscript={none}
        t={appWords("podcast")}
      />,
    ),
  );

  const tapeBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "现场录音") as HTMLButtonElement;
  await act(async () => tapeBtn.click());
  let dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog.textContent).toContain("治理圆桌录音");
  expect(dialog.textContent).toContain("音乐即兴夜");

  const musicChip = [...dialog.querySelectorAll(".pc-tag-chip")].find((b) => b.textContent === "#音乐") as HTMLButtonElement;
  await act(async () => musicChip.click());
  expect(dialog.textContent).not.toContain("治理圆桌录音");
  expect(dialog.textContent).toContain("音乐即兴夜");

  const closeBtn = dialog.querySelector('[aria-label="关闭"]') as HTMLButtonElement;
  await act(async () => closeBtn.click());

  const infoTab = [...box.querySelectorAll(".pc-side-tabs button")].find((b) => b.textContent?.includes("单集资料")) as HTMLButtonElement;
  await act(async () => infoTab.click());

  const pickCoverBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "从素材库选图") as HTMLButtonElement;
  await act(async () => pickCoverBtn.click());
  dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog.textContent).toContain("治理圆桌海报");
  const setCoverBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "设为封面") as HTMLButtonElement;
  await act(async () => setCoverBtn.click());
  expect(fieldsSaved.at(-1)).toMatchObject({
    id: "ep-41",
    fields: { cover: { cid: "bafy-arc-cover" } },
  });

  const citeNotesBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "引用档案素材") as HTMLButtonElement;
  await act(async () => citeNotesBtn.click());
  dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  const privTab = [...dialog.querySelectorAll(".ui-mp-src")].find((b) => b.textContent?.includes("不公开素材")) as HTMLButtonElement;
  await act(async () => privTab.click());
  expect(dialog.textContent).toContain("未公开采访备忘");
  const writeAboutBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "写入简介") as HTMLButtonElement;
  await act(async () => writeAboutBtn.click());
  expect((fieldsSaved.at(-1)?.fields as { about?: string })?.about).toContain("留给本期简介补充的背景说明");

  act(() => root.unmount());
});

const TALK = "did:zu:host~talk/2026";

async function mount(node: ReactNode): Promise<{ box: HTMLElement; root: ReturnType<typeof createRoot> }> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  return { box, root };
}

test("an event's episode address makes the episode once and opens it, keeping the way back to the event", async () => {
  const from = `/events/${TALK}/recap`;
  const search = `?from=${encodeURIComponent(from)}`;
  const went: string[] = [];
  const asked: string[] = [];
  const createEventDraft = async (event: string): Promise<string> => {
    asked.push(event);
    return "ev-abc";
  };
  const { root } = await mount(page(`from-event/${TALK}`, undefined, { search, go: (to) => void went.push(to), createEventDraft }));
  await vi.waitFor(() => expect(went).toEqual([withFrom("/podcast/e/ev-abc", from)]));
  expect(asked).toEqual([TALK]);
  act(() => root.unmount());

  const editor = await mount(page("e/ep-42", undefined, { search, go: (to) => void went.push(to), withBar: true }));
  const back = editor.box.querySelector<HTMLButtonElement>(".v2bar > .sq.dark");
  expect(back?.getAttribute("aria-label")).toBe("返回");
  await act(async () => back?.click());
  expect(went.at(-1)).toBe(from);
  act(() => editor.root.unmount());

  const home = await mount(page("", undefined, { search, go: (to) => void went.push(to), withBar: true }));
  const bar = home.box.querySelector<HTMLButtonElement>("button[aria-label^='返回']");
  expect(bar?.getAttribute("aria-label")).toBe("返回");
  await act(async () => bar?.click());
  expect(went.at(-1)).toBe(from);
  act(() => home.root.unmount());
});

test("an event with no recording the person may use lands on 播客 with the reason, still keeping the way back", async () => {
  const from = `/events/${TALK}/recap`;
  const went: string[] = [];
  const toasts: string[] = [];
  const node = page(`from-event/${TALK}`, undefined, {
    search: `?from=${encodeURIComponent(from)}`,
    go: (to) => void went.push(to),
    toast: (text) => void toasts.push(text),
    createEventDraft: async () => {
      throw new Error("这场活动没有你能用的录音");
    },
  });
  const { root } = await mount(node);
  await vi.waitFor(() => expect(went).toEqual([withFrom("/podcast", from)]));
  expect(toasts).toEqual(["这场活动没有你能用的录音"]);
  act(() => root.unmount());
});

test("an unsafe ?from= is never followed: 播客 goes back to its list and to the desktop instead", async () => {
  for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/%2F%2Fevil.com", "/events\u0000x"]) {
    const search = `?from=${encodeURIComponent(bad)}`;
    const went: string[] = [];
    const routed = await mount(page(`from-event/${TALK}`, undefined, { search, go: (to) => void went.push(to) }));
    await vi.waitFor(() => expect(went).toEqual(["/podcast/e/ev-1"]));
    act(() => routed.root.unmount());

    const editor = await mount(page("e/ep-42", undefined, { search, go: (to) => void went.push(to), withBar: true }));
    const back = editor.box.querySelector<HTMLButtonElement>(".v2bar > .sq.dark");
    expect(back?.getAttribute("aria-label"), bad).toBe("返回单集列表");
    await act(async () => back?.click());
    expect(went.at(-1)).toBe("/podcast");
    act(() => editor.root.unmount());

    const home = await mount(page("", undefined, { search, go: (to) => void went.push(to), withBar: true }));
    const bar = home.box.querySelector<HTMLButtonElement>("button[aria-label^='返回']");
    expect(bar?.getAttribute("aria-label"), bad).toBe("返回桌面");
    await act(async () => bar?.click());
    expect(went.at(-1)).toBe("/");
    expect(went.some((w) => w.includes("evil") || w.includes("javascript"))).toBe(false);
    act(() => home.root.unmount());
  }
});

test("podcast transcript view searches, jumps playhead, renames speakers, separates correct vs ignore/delete, exports, and notes video extraction", async () => {
  const fillInput = async (input: HTMLInputElement, value: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const edits: unknown[] = [];
  const played: number[] = [];
  const sought: number[] = [];
  const exported: string[] = [];
  const resumed: string[] = [];
  const cancelled: string[] = [];

  const ep = SNAPSHOT.drafts.find((d) => d.id === "ep-42");
  if (!ep) throw new Error("missing ep-42 fixture");
  const baseDraft = {
    ...ep,
    sessions: [{ id: "s1", at: ep.sessions[0]?.at ?? 0, durationMs: 200_000 }],
    clips: [
      { id: "c1", session: "s1", fromMs: 0, toMs: 2000 },
      { id: "c2", session: "s1", fromMs: 7000, toMs: 20_000 },
    ],
    transcript: {
      segs: [
        { id: "g1", session: "s1", fromMs: 500, toMs: 2000, speaker: "1", text: "今天聊播克" },
        { id: "g2", session: "s1", fromMs: 2000, toMs: 4000, speaker: "1", text: "口头语" },
        { id: "g3", session: "s1", fromMs: 4000, toMs: 7000, speaker: "2", text: "被删除的一句" },
        { id: "g4", session: "s1", fromMs: 7000, toMs: 12_000, speaker: "2", text: "第二句重点内容" },
      ],
      speakers: { "1": "阿泽" },
    },
    ignoredSegs: ["g2"],
  };

  const snapCell = cell({ ...SNAPSHOT, sttAvailable: true, drafts: [baseDraft] });
  const playerCell = cell({ playing: false, positionMs: 5000, loading: false });
  const store = podcastStore().create();
  const kit = standardKit({
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
  });
  const none = async (): Promise<void> => {};

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const renderNow = async (): Promise<void> => {
    await act(async () =>
      root.render(
        <PodcastPage
          {...kit}
          sub="e/ep-42"
          renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
          useStudio={hookOf(snapCell)}
          useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
          usePlayer={hookOf(playerCell)}
          useWaves={hookOf(new Map<string, readonly number[]>())}
          useInputs={hookOf([])}
          useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
          useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
          useStore={hookOf(store)}
          actions={store.actions}
          createDraft={async () => "ep-43"}
          createEventDraft={async () => "ev-1"}
          backTo={(fallback: InternalRoute) => fallback}
          setFields={none}
          edit={async (_id, op) => {
            edits.push(op);
          }}
          undo={none}
          redo={none}
          bin={none}
          unbin={none}
          deleteDraft={none}
          addFiles={none}
          importTapeTake={none}
          addKitMusic={none}
          refreshInputs={none}
          startRecording={none}
          markRecording={() => undefined}
          stopRecording={none}
          play={async (_d, ms) => {
            if (ms !== undefined) played.push(ms);
          }}
          pause={() => undefined}
          seek={async (_d, ms) => {
            sought.push(ms);
          }}
          preparePlay={none}
          setDenoise={none}
          prepareNoise={none}
          exportEpisode={none}
          saveExport={none}
          copyNotes={async () => true}
          uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
          saveShow={none}
          setKit={none}
          transcribeEpisode={none}
          resumeTranscript={async (id) => {
            resumed.push(id);
          }}
          cancelTranscript={async (id) => {
            cancelled.push(id);
          }}
          exportTranscript={async (_d, fmt) => {
            exported.push(fmt);
          }}
          t={appWords("podcast")}
        />,
      ),
    );
  };

  await renderNow();
  const trTab = [...box.querySelectorAll('.pc-center-tabs button[role="tab"]')].find((b) =>
    b.textContent?.includes("文稿"),
  ) as HTMLButtonElement;
  await act(async () => trTab.click());

  expect(box.querySelector(".pc-tr-row.is-playing")?.textContent).toContain("第二句重点内容");
  expect(box.querySelector(".pc-tr-row.is-ignored del")?.textContent).toBe("口头语");
  expect(box.querySelector(".pc-tr-row.is-deleted")?.textContent).toContain("已剪掉：被删除的一句");

  const activeTextBtn = [...box.querySelectorAll(".pc-tr-text")].find((b) =>
    b.textContent?.includes("第二句重点内容"),
  ) as HTMLButtonElement;
  await act(async () => activeTextBtn.click());
  expect(played).toEqual([2000]);

  const searchInput = box.querySelector('input[aria-label="搜索文稿"]') as HTMLInputElement;
  await fillInput(searchInput, "重点");
  expect(box.querySelector(".pc-tr-hit")?.textContent).toBe("重点");
  expect(box.textContent).toContain("第 1/1 处");
  await act(async () => (box.querySelector('button[aria-label="下一处"]') as HTMLButtonElement).click());
  expect(sought).toEqual([2000]);
  await fillInput(searchInput, "");

  const spBtn = [...box.querySelectorAll(".pc-tr-speaker")].find((b) => b.textContent === "阿泽") as HTMLButtonElement;
  await act(async () => spBtn.click());
  const spInput = box.querySelector('input[aria-label="说话人名称"]') as HTMLInputElement;
  await fillInput(spInput, "主播阿泽");
  await act(async () => {
    (box.querySelector(".pc-tr-speaker-form button[type='submit']") as HTMLButtonElement).click();
  });
  expect(edits.at(-1)).toEqual({ op: "renameSpeaker", speakerId: "1", name: "主播阿泽" });

  const correctBtn = box.querySelector('button[title="只改错字，不动声音"]') as HTMLButtonElement;
  await act(async () => correctBtn.click());
  const editInput = box.querySelector('input[aria-label="更正文字"]') as HTMLInputElement;
  await fillInput(editInput, "今天聊播客");
  await act(async () => {
    (box.querySelector(".pc-tr-edit button[type='submit']") as HTMLButtonElement).click();
  });
  expect(edits.at(-1)).toEqual({ op: "correctTranscript", segId: "g1", text: "今天聊播客" });

  const ignoreBtn = box.querySelector('button[title="保留删除线并跳过这段声音"]') as HTMLButtonElement;
  await act(async () => ignoreBtn.click());
  expect(edits.at(-1)).toEqual({ op: "ignoreTranscript", segIds: ["g1"] });

  const deleteBtn = box.querySelector('button[title="同时删掉文字和这段声音"]') as HTMLButtonElement;
  await act(async () => deleteBtn.click());
  expect(edits.at(-1)).toEqual({ op: "deleteTranscript", segIds: ["g1"] });

  const restoreIgnoredBtn = box.querySelector(".pc-tr-row.is-ignored .pc-link") as HTMLButtonElement;
  await act(async () => restoreIgnoredBtn.click());
  expect(edits.at(-1)).toEqual({ op: "restoreTranscript", segIds: ["g2"] });

  const exportButtons = [...box.querySelectorAll(".pc-tr-exports button")] as HTMLButtonElement[];
  for (const btn of exportButtons) {
    await act(async () => btn.click());
  }
  expect(exported).toEqual(["txt", "srt", "vtt"]);

  snapCell.set({
    ...snapCell.getSnapshot(),
    drafts: [
      {
        ...baseDraft,
        transcriptJob: {
          status: "failed",
          session: "s1",
          jobId: "j1",
          chunkIndex: 0,
          totalChunks: 2,
          chunkStartMs: 0,
          startedAt: SNAPSHOT.now,
          error: "转写等待超时，请点击重试",
        },
      },
    ],
  });
  await renderNow();
  expect(box.textContent).toContain("转写等待超时，请点击重试");
  const saidBefore = snapCell.getSnapshot();
  snapCell.set({
    ...saidBefore,
    drafts: saidBefore.drafts.map((d) =>
      d.transcriptJob ? { ...d, transcriptJob: { ...d.transcriptJob, error: "Transcription timed out. Choose Retry to continue." } } : d,
    ),
  });
  await renderNow();
  expect(box.textContent).toContain("转写等待超时，请点击重试");
  const retryBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "重试转写") as HTMLButtonElement;
  await act(async () => retryBtn.click());
  expect(resumed).toEqual(["ep-42"]);
  const cancelBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "取消") as HTMLButtonElement;
  await act(async () => cancelBtn.click());
  expect(cancelled).toEqual(["ep-42"]);

  const fileInput = box.querySelector('input[type="file"][multiple]') as HTMLInputElement;
  expect(fileInput.accept).toContain(".mp4");
  expect(fileInput.accept).toContain(".mov");
  expect(fileInput.accept).toContain(".mkv");
  const vidFile = new File(["VID"], "panel-talk.mp4", { type: "video/mp4" });
  Object.defineProperty(fileInput, "files", { value: [vidFile], configurable: true });
  await act(async () => void fileInput.dispatchEvent(new Event("change", { bubbles: true })));
  const sheet = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("视频 · 自动提取音轨");
  expect(sheet.textContent).toContain("视频文件会自动提取主音轨并保存为轻量音频，原视频不会留在设备上。");

  act(() => root.unmount());
});

test("podcast home room booking dialog renders schedule, blocks conflicts, validates screening form, submits, and lists bookings", async () => {
  const bookedCalls: Array<{ spaceId: string; title: string; answers: Readonly<Record<string, unknown>> }> = [];
  const cancelledCalls: string[] = [];
  const hour = 3_600_000;
  const roomSnap = {
    ...SNAPSHOT,
    zone: 0,
    room: {
      spaces: [
        {
          id: "sp-pod",
          name: "101 播客间",
          place: "B1",
          kind: "room" as const,
          cap: 4,
          hours: "09:00-22:00",
          rule: "review" as const,
          about: "隔音录音室",
          screenForm: "space-screen:podcast",
          order: 0,
          by: "did:zu:city",
          at: SNAPSHOT.now - 10 * hour,
          pending: false,
        },
      ],
      holds: [
        {
          id: "did:zu:city~h-busy",
          key: "h-busy",
          cid: "cid-busy",
          space: "sp-pod",
          start: SNAPSHOT.now + hour,
          end: SNAPSHOT.now + 2 * hour,
          tz: "",
          title: "早间录播",
          by: "did:zu:city",
          at: SNAPSHOT.now - 5 * hour,
          standing: "ok" as const,
          why: "",
          reviewBy: "",
          reviewAt: 0,
          from: "spaces",
          ref: "",
          screen: false,
          eventHold: false,
          pending: false,
        },
      ],
      defs: new Map(),
      mine: [
        {
          hold: {
            id: "did:zu:ada~h-mine",
            key: "h-mine",
            cid: "cid-mine",
            space: "sp-pod",
            start: SNAPSHOT.now + 4 * hour,
            end: SNAPSHOT.now + 5 * hour,
            tz: "",
            title: "已预约场次",
            by: "did:zu:ada",
            at: SNAPSHOT.now - hour,
            standing: "wait" as const,
            why: "",
            reviewBy: "",
            reviewAt: 0,
            from: "podcast",
            ref: "",
            screen: true,
            eventHold: false,
            pending: false,
          },
          entry: {
            id: "did:zu:ada~en-mine",
            by: "did:zu:ada",
            key: "en-mine",
            at: SNAPSHOT.now - hour,
            form: "space-screen:podcast",
            target: "did:zu:ada~h-mine",
            scope: "space-screen" as const,
            ref: "did:zu:ada~h-mine",
            answers: { topic: "AI 与社区", outline: "https://example.org/notes" },
            pending: false,
            status: "wait" as const,
            note: "",
            reviewBy: "",
            reviewAt: 0,
            reviewRec: "",
          },
        },
      ],
    },
  };

  const snapCell = cell(roomSnap);
  const store = podcastStore().create();
  const kit = standardKit({ useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]) });
  const none = async (): Promise<void> => {};
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const renderHome = async () => {
    await act(async () =>
      root.render(
        <PodcastPage
          {...kit}
          sub=""
          renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
          useStudio={hookOf(snapCell)}
          useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
          usePlayer={hookOf({ playing: false, positionMs: 0, loading: false })}
          useWaves={hookOf(new Map<string, readonly number[]>())}
          useInputs={hookOf([])}
          useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
          useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
          useStore={hookOf(store)}
          actions={store.actions}
          createDraft={async () => "ep-43"}
          createEventDraft={async () => "ev-1"}
          backTo={(fallback: InternalRoute) => fallback}
          setFields={none}
          edit={none}
          undo={none}
          redo={none}
          bin={none}
          unbin={none}
          deleteDraft={none}
          addFiles={none}
          importTapeTake={none}
          addKitMusic={none}
          refreshInputs={none}
          startRecording={none}
          markRecording={() => undefined}
          stopRecording={none}
          play={none}
          pause={() => undefined}
          seek={none}
          preparePlay={none}
          setDenoise={none}
          prepareNoise={none}
          exportEpisode={none}
          saveExport={none}
          copyNotes={async () => true}
          uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
          saveShow={none}
          setKit={none}
          transcribeEpisode={none}
          resumeTranscript={none}
          cancelTranscript={none}
          bookRoom={async (input) => {
            bookedCalls.push({ spaceId: input.spaceId, title: input.title, answers: input.answers });
            return { holdId: "h-new", entryId: "e-new" };
          }}
          cancelRoomBooking={async (holdId) => {
            cancelledCalls.push(holdId);
          }}
          exportTranscript={none}
          t={appWords("podcast")}
        />,
      ),
    );
  };

  await renderHome();
  const entryBtn = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("预约播客室")) as HTMLButtonElement;
  expect(entryBtn.textContent).toContain("1");
  await act(async () => entryBtn.click());

  const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(dialog).not.toBeNull();
  expect(dialog.querySelector(".ui-space-panel")?.textContent).toContain("早间录播");
  expect(dialog.textContent).toContain("与《早间录播》（09:00–10:00）时间冲突");
  const submitBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent?.includes("提交预约")) as HTMLButtonElement;
  expect(submitBtn.disabled).toBe(true);

  const selects = [...dialog.querySelectorAll("select")];
  const startSel = selects[2] as HTMLSelectElement;
  const endSel = selects[3] as HTMLSelectElement;
  await act(async () => {
    startSel.value = "10:00";
    startSel.dispatchEvent(new Event("change", { bubbles: true }));
    endSel.value = "11:00";
    endSel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(submitBtn.disabled).toBe(false);

  await act(async () => submitBtn.click());
  expect(dialog.textContent).toContain("请填写用途");

  const inputs = [...dialog.querySelectorAll("input")];
  const purposeInput = inputs[0] as HTMLInputElement;
  const topicInput = dialog.querySelector('[data-field="topic"]') as HTMLInputElement;
  const bgInput = dialog.querySelector('[data-field="background"]') as HTMLTextAreaElement;
  const setVal = (el: HTMLInputElement | HTMLTextAreaElement, val: string) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, val);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  await act(async () => {
    setVal(purposeInput, "E13 对谈");
    setVal(topicInput, "数字城邦对话");
    setVal(bgInput, "主播与两位常驻学者");
  });
  await act(async () => submitBtn.click());
  expect(bookedCalls).toEqual([
    {
      spaceId: "sp-pod",
      title: "E13 对谈",
      answers: { topic: "数字城邦对话", background: "主播与两位常驻学者" },
    },
  ]);

  expect(dialog.textContent).toContain("已预约场次");
  const viewScreenBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "查看筛查表") as HTMLButtonElement;
  await act(async () => viewScreenBtn.click());
  expect(dialog.textContent).toContain("AI 与社区");
  expect(dialog.querySelector('a[href="https://example.org/notes"]')).not.toBeNull();
  const cancelBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "取消预约") as HTMLButtonElement;
  await act(async () => cancelBtn.click());
  expect(cancelledCalls).toEqual(["did:zu:ada~h-mine"]);

  act(() => root.unmount());
});

test("appendToAbout keeps appended text while setFields is pending and preserves user typing when echo arrives", async () => {
  const initialDraft = SNAPSHOT.drafts.find((d) => d.id === "ep-41");
  if (!initialDraft) throw new Error("missing fixture ep-41");
  const richSnap = {
    ...SNAPSHOT,
    archiveMaterials: [
      {
        id: "arc:did:zu:bob~note1",
        ref: "did:zu:bob~note1",
        source: "archive" as const,
        kind: "text" as const,
        workKind: "text" as const,
        title: "圆桌讨论要点",
        excerpt: "第一条关于数字主权的现场共识",
        fullText: "第一条关于数字主权的现场共识",
        tags: ["治理"],
        at: SNAPSHOT.now - 4000,
      },
    ],
  };
  const studioCell = cell(richSnap);
  let resolveSave: (() => void) | undefined;
  let savedAbout = "";
  const store = podcastStore().create();
  const kit = standardKit({
    useApps: hookOf([{ id: "pod", name: "podcast", title: "播客", publisher: "pol", enabled: true }]),
  });
  const none = async (): Promise<void> => {};
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <PodcastPage
        {...kit}
        sub="e/ep-41"
        renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
        useStudio={hookOf(studioCell)}
        useRecorder={hookOf({ active: false, elapsedMs: 0, levelDb: -60, marks: [] })}
        usePlayer={hookOf({ playing: false, positionMs: 0, loading: false })}
        useWaves={hookOf(new Map<string, readonly number[]>())}
        useInputs={hookOf([])}
        useWork={hookOf(cell({ kind: "" as const, share: 0 }).getSnapshot())}
        useNoise={hookOf({ model: { state: "ready" as const, share: 1 }, tracks: new Map() })}
        useStore={hookOf(store)}
        actions={store.actions}
        createDraft={async () => "ep-43"}
        setFields={(_id, fields) => {
          savedAbout = fields.about ?? "";
          return new Promise<void>((resolve) => {
            resolveSave = resolve;
          });
        }}
        edit={none}
        undo={none}
        redo={none}
        bin={none}
        unbin={none}
        deleteDraft={none}
        addFiles={none}
        importTapeTake={none}
        createEventDraft={async () => "ev-1"}
        backTo={(fallback: InternalRoute) => fallback}
        addKitMusic={none}
        refreshInputs={none}
        startRecording={none}
        markRecording={() => undefined}
        stopRecording={none}
        play={none}
        pause={() => undefined}
        seek={none}
        preparePlay={none}
        setDenoise={none}
        prepareNoise={none}
        exportEpisode={none}
        saveExport={none}
        copyNotes={async () => true}
        uploadImage={async () => ({ cid: "c", hash: "h", mime: "image/png", size: 1, path: "p" })}
        loadTapeQuotes={async () => []}
        saveShow={none}
        setKit={none}
        transcribeEpisode={none}
        resumeTranscript={none}
        cancelTranscript={none}
        exportTranscript={none}
        t={appWords("podcast")}
      />,
    ),
  );

  const infoTab = [...box.querySelectorAll(".pc-side-tabs button")].find((b) => b.textContent?.includes("单集资料")) as HTMLButtonElement;
  await act(async () => infoTab.click());

  const citeNotesBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === "引用档案素材") as HTMLButtonElement;
  await act(async () => citeNotesBtn.click());
  const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  const writeAboutBtn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "写入简介") as HTMLButtonElement;
  await act(async () => writeAboutBtn.click());

  const expectedAppended = `${initialDraft.about}\n\n圆桌讨论要点\n第一条关于数字主权的现场共识`;
  const textarea = box.querySelector("#pc-about-ep-41") as HTMLTextAreaElement;
  expect(savedAbout).toBe(expectedAppended);
  expect(textarea.value).toBe(expectedAppended);

  const withUserTyping = `${expectedAppended} + 补充尾注`;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(textarea, withUserTyping);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(textarea.value).toBe(withUserTyping);

  await act(async () => {
    studioCell.set({
      ...richSnap,
      drafts: richSnap.drafts.map((d) => (d.id === "ep-41" ? { ...d, about: savedAbout } : d)),
    });
    resolveSave?.();
  });
  expect(textarea.value).toBe(withUserTyping);

  await act(async () => {
    studioCell.set({
      ...richSnap,
      drafts: richSnap.drafts.map((d) => (d.id === "ep-41" ? { ...d, about: "远端同步的新简介" } : d)),
    });
  });
  expect(textarea.value).toBe("远端同步的新简介");

  act(() => root.unmount());
});
