// @vitest-environment happy-dom

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell, type Source } from "@pol/app-kit";
import { type InternalRoute, readSafeFrom, withFrom } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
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
      t={domain("podcast")}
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
        t={domain("podcast")}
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

  const editor = await mount(page("e/ep-42", undefined, { search, go: (to) => void went.push(to) }));
  const back = editor.box.querySelector<HTMLButtonElement>(".pc-back");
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

    const editor = await mount(page("e/ep-42", undefined, { search, go: (to) => void went.push(to) }));
    const back = editor.box.querySelector<HTMLButtonElement>(".pc-back");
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
