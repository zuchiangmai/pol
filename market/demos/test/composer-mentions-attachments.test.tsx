// @vitest-environment happy-dom

import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { AGENT_ATTACHMENT_MAX_BYTES, DEMOS_SERVICE } from "@pol/contract/svc/demos";
import * as locale from "@pol/locale";
import { applyLanguages, appWords } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { argsOf, retOf, type ValueMap, valueProblem } from "@pol/zu";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from "vitest";
import { errorMessage } from "../src/bus.ts";
import {
  AttachmentThumbnail,
  clearStagedAttachments,
  hasStagedAttachmentBlob,
  prepareImageFile,
  prepareWireAttachments,
  readBrowserFileAttachment,
  releaseStagedAttachment,
  stageBrowserFileAttachment,
  stageBytesAttachment,
  stagedPreviewUrl,
  useChatAttachments,
} from "../src/client/attachment-input.tsx";
import { HomeComposer } from "../src/client/composer.tsx";
import * as client from "../src/client/index.ts";
import { Markdown } from "../src/client/markdown.tsx";
import { buildMentionEntityMap, clearInstalledMentionSkills, type MentionSkillInput } from "../src/client/mention-capsule.tsx";
import { chatMentions } from "../src/client/mentions.tsx";
import { UserText } from "../src/client/message-actions.tsx";
import type { DemosFace } from "../src/client/shared.ts";
import { demosUiStore, draftFor, draftOwner } from "../src/client/store.ts";
import * as demos from "../src/index.ts";
import type { DemosAttachment, DemosBot, DemosModel, DemosSnapshot } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

beforeAll(async () => {
  await applyLanguages(["en"]);
  await applyLanguages(["zh-Hans"]);
  await applyLanguages(["en"]);
}, 20_000);

afterEach(() => {
  clearStagedAttachments();
  clearInstalledMentionSkills();
  vi.restoreAllMocks();
});

function mountDom(node: ReactNode): {
  readonly box: HTMLElement;
  readonly rerender: (next: ReactNode) => void;
} {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  onTestFinished(() => {
    root.unmount();
    box.remove();
  });
  flushSync(() => root.render(node));
  return {
    box,
    rerender: (next) => flushSync(() => root.render(next)),
  };
}

const TEST_BOTS: readonly DemosBot[] = [
  {
    id: "demos",
    name: "Demos",
    icon: "tholos:emerald",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    updatedAt: 1,
  },
  {
    id: "editor",
    name: "Editor",
    icon: "stylus:aegean",
    scope: "self",
    role: "general",
    prompt: "Edit manuscripts",
    plugins: [],
    updatedAt: 2,
  },
  {
    id: "curator",
    name: "Curator",
    icon: "seal:amber",
    scope: "self",
    role: "general",
    prompt: "Curate archive",
    plugins: [],
    updatedAt: 3,
  },
  {
    id: "restored-old",
    name: "Archived",
    icon: "stele:slate",
    scope: "self",
    role: "general",
    prompt: "",
    plugins: [],
    restored: true,
    updatedAt: 4,
  },
];

const SAMPLE_SKILLS: readonly MentionSkillInput[] = [
  {
    slug: "fact-check",
    name: "Fact Check",
    summary: "Verify claims and speaker citations against primary sources",
  },
  {
    slug: "bilingual-edition",
    name: "Bilingual Edition",
    summary: "Produce aligned English and Chinese sections",
  },
];

function makeSnapshot(overrides: Partial<DemosSnapshot> = {}): DemosSnapshot {
  return {
    ready: true,
    mode: "agent",
    connection: "ready",
    busy: false,
    webEnabled: true,
    me: "did:zu:coord",
    city: "did:zu:city",
    cityClosed: false,
    canManageCity: true,
    scope: "self",
    activeBot: TEST_BOTS[0] as DemosBot,
    bots: TEST_BOTS,
    deletedBots: [],
    managedBotIds: [],
    botStatuses: {},
    memories: [],
    routines: [
      {
        id: "rtn-morning",
        owner: "did:zu:coord",
        bot: "demos",
        role: "general",
        name: "Morning Brief",
        prompt: "Check today",
        enabled: true,
        triggerKind: "schedule",
        schedule: "daily:09:00",
        createdAt: 1,
        updatedAt: 1,
      },
    ],
    imChannels: [],
    plugins: [
      { app: "events", title: "Events", summary: "Calendar", commands: {} },
      { app: "archive", title: "Archive", summary: "Archive", commands: {} },
    ],
    disabledPlugins: [],
    pinnedBots: ["demos"],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    tasks: [],
    libraryTasks: [],
    starredItems: [],
    receipts: [],
    ...overrides,
  };
}

test("@all and @skill appear in chatMentions, filter in English and Chinese, render MentionCapsules, and dispatch collaborators cleanly", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const snap = makeSnapshot();

  const mentionsEn = chatMentions(snap, tEn, false, undefined, SAMPLE_SKILLS);
  expect(mentionsEn.find((m) => m.kind === "all")).toEqual({
    kind: "all",
    id: "all",
    name: "all",
    count: 3,
    subtitle: "All Bots",
  });
  expect(mentionsEn.filter((m) => m.kind === "skill")).toEqual([
    {
      kind: "skill",
      id: "fact-check",
      name: "Fact Check",
      subtitle: "Verify claims and speaker citations against primary sources",
    },
    {
      kind: "skill",
      id: "bilingual-edition",
      name: "Bilingual Edition",
      subtitle: "Produce aligned English and Chinese sections",
    },
  ]);

  const entities = buildMentionEntityMap({
    bots: snap.bots,
    routines: snap.routines,
    plugins: snap.plugins,
    skills: SAMPLE_SKILLS,
    t: tEn,
  });
  const { box: capsuleBox } = mountDom(
    <div>
      <UserText text="Ask @all to run @Fact Check on @Events, skipping `@Fact Check` and mail@all.org" entities={entities} />
      <Markdown text="Coordinated with **@all** using @Bilingual Edition." entities={entities} t={tEn} />
    </div>,
  );
  const pills = [...capsuleBox.querySelectorAll(".dm-mention-pill")].map((el) => ({
    kind: el.getAttribute("data-mention-kind"),
    id: el.getAttribute("data-mention-id"),
    text: el.textContent,
  }));
  expect(pills).toEqual([
    { kind: "all", id: "all", text: "@all" },
    { kind: "skill", id: "fact-check", text: "@Fact Check" },
    { kind: "app", id: "events", text: "@Events" },
    { kind: "all", id: "all", text: "@all" },
    { kind: "skill", id: "bilingual-edition", text: "@Bilingual Edition" },
  ]);

  const store = demosUiStore().create();
  const owner = draftOwner(snap);
  const dispatch = vi.fn(async () => ({
    ok: true as const,
    data: {
      job: "job-1",
      bot: "demos",
      state: "running",
      mode: "agent" as const,
      owner: snap.me,
      scope: "self" as const,
      role: "general" as const,
    },
  }));
  const renderComposer = (langTranslator = tEn) => {
    const uiState = { ...store.getSnapshot(), ...draftFor(store.getSnapshot(), owner) };
    return (
      <HomeComposer
        attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
        skills={SAMPLE_SKILLS}
        rows={[]}
        snap={snap}
        ui={uiState}
        skipQuestion={false}
        uiActions={store.actions}
        configure={vi.fn()}
        dispatch={dispatch}
        answer={vi.fn()}
        steer={vi.fn()}
        resume={vi.fn()}
        stop={vi.fn()}
        toast={vi.fn()}
        t={langTranslator}
      />
    );
  };

  const { box, rerender } = mountDom(renderComposer());
  const unsubscribe = store.subscribe(() => rerender(renderComposer()));
  onTestFinished(unsubscribe);

  const input = box.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
  if (!input) throw new Error("missing composer textarea");

  const type = (text: string, caret = text.length) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input.setSelectionRange(caret, caret);
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };

  type("@skill");
  const skillOptions = [...box.querySelectorAll("[data-mention]")].map((el) => el.getAttribute("data-mention"));
  expect(skillOptions).toEqual(["skill:fact-check", "skill:bilingual-edition"]);
  expect(box.querySelector('[data-mention="skill:fact-check"] .dm-mention-meta')?.textContent).toBe("Skill");

  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="skill:fact-check"]')?.click());
  expect(input.value).toBe("@Fact Check ");

  type("@Fact Check @al");
  expect(box.querySelector('[data-mention="all:all"] .dm-mention-sub')?.textContent).toBe("All Bots");
  expect(box.querySelector('[data-mention="all:all"] .dm-mention-meta')?.textContent).toBe("3 Bots");
  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="all:all"]')?.click());
  expect(input.value).toBe("@Fact Check @all ");

  const chipKinds = [...box.querySelectorAll(".dm-mention-mirror mark")].map((m) => m.getAttribute("data-mention-chip"));
  expect(chipKinds).toEqual(["skill", "all"]);

  type("@Fact Check @all Audit the keynote transcript");
  flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      ask: "@Fact Check @all Audit the keynote transcript",
      bot: "demos",
      collaborators: ["editor", "curator"],
    }),
  );

  await applyLanguages(["zh-Hans"]);
  const tZh = appWords("demos");
  unsubscribe();
  const unsubscribeZh = store.subscribe(() => rerender(renderComposer(tZh)));
  onTestFinished(unsubscribeZh);
  rerender(renderComposer(tZh));

  type("@技能");
  expect([...box.querySelectorAll("[data-mention]")].map((el) => el.getAttribute("data-mention"))).toEqual([
    "skill:fact-check",
    "skill:bilingual-edition",
  ]);
  expect(box.querySelector('[data-mention="skill:fact-check"] .dm-mention-meta')?.textContent).toBe("技能");

  type("@全部");
  expect(box.querySelector('[data-mention="all:all"] .dm-mention-sub')?.textContent).toBe("全部 Bot");
  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="all:all"]')?.click());
  type("@all 同步纪要");
  flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })));
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      ask: "@all 同步纪要",
      bot: "demos",
      collaborators: ["editor", "curator"],
    }),
  );
});

test("persisted demos/connectors rows with legacy groups keys hydrate cleanly without error", async () => {
  const cityDid = "did:zu:city";
  const me = "did:zu:coord";
  const legacyRows: readonly { key: string; value: ValueMap }[] = [
    {
      key: `groups.${hashCommandInput({ city: cityDid, owner: me })}`,
      value: {
        revision: "rev-legacy",
        groups: [
          {
            id: "grp-legacy",
            title: "Legacy Room",
            members: [
              { bot: "pol", since: 1 },
              { bot: "editor", since: 1 },
            ],
            messages: [],
            status: "ready",
          },
        ],
      },
    },
    {
      key: `roster.prefs.${hashCommandInput({ cityDid, me })}`,
      value: {
        main: "pol",
        groups: { pol: "Ops" },
      },
    },
    {
      key: `prefs.${hashCommandInput({ cityDid, me })}`,
      value: {
        webEnabled: false,
        groups: ["legacy-ignored"],
      },
    },
  ];
  const app: typeof demos = {
    ...demos,
    apply(ctx) {
      demos.apply({
        ...ctx,
        data: {
          ...ctx.data,
          read: async (type) => (type === "demos/connectors" ? [...legacyRows] : ctx.data.read(type)),
        },
      });
    },
  };
  const device = start(app, {
    me,
    city: cityDid,
    roles: ["coordinator"],
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.status.run({});
  const snap = model.sources.state.getSnapshot();
  expect(snap.ready).toBe(true);
  expect(snap.webEnabled).toBe(false);
  expect(snap.activeBot.id).toBe("demos");
});

test("Backspace cleanly unwraps and removes @all, @skill, and multi-word mention capsules without leaving broken half-tokens", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const snap = makeSnapshot();
  const store = demosUiStore().create();
  const owner = draftOwner(snap);

  const render = () => {
    const uiState = { ...store.getSnapshot(), ...draftFor(store.getSnapshot(), owner) };
    return (
      <HomeComposer
        attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
        skills={SAMPLE_SKILLS}
        rows={[]}
        snap={snap}
        ui={uiState}
        skipQuestion={false}
        uiActions={store.actions}
        configure={vi.fn()}
        dispatch={vi.fn()}
        answer={vi.fn()}
        steer={vi.fn()}
        resume={vi.fn()}
        stop={vi.fn()}
        toast={vi.fn()}
        t={tEn}
      />
    );
  };

  const { box, rerender } = mountDom(render());
  const unsubscribe = store.subscribe(() => rerender(render()));
  onTestFinished(unsubscribe);

  const input = box.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
  if (!input) throw new Error("missing textarea");

  const type = (text: string, caret = text.length) => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, text);
    input.setSelectionRange(caret, caret);
    flushSync(() => input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  const press = (key: string) =>
    flushSync(() => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));

  type("@all");
  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="all:all"]')?.click());
  type("@all @Fact");
  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="skill:fact-check"]')?.click());
  expect(input.value).toBe("@all @Fact Check ");

  input.setSelectionRange(input.value.length, input.value.length);
  press("Backspace");
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("@Fact Check ");
  press("Backspace");
  expect(input.value).toBe("@all ");
  expect(draftFor(store.getSnapshot(), owner).bindings).toEqual([{ kind: "all", id: "all", name: "all", start: 0, end: 4 }]);

  type("@all @Morning");
  flushSync(() => box.querySelector<HTMLButtonElement>('[data-mention="routine:rtn-morning"]')?.click());
  expect(input.value).toBe("@all @Morning Brief ");
  input.setSelectionRange(12, 12);
  press("Backspace");
  expect(input.value).toBe("@all ");
  expect(input.value).not.toContain("@Morning");

  store.actions.setDraft(owner, "@Fact Check review slides", []);
  input.focus();
  input.setSelectionRange(12, 12);
  press("Backspace");
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("@Fact Check ");
  press("Backspace");
  expect(input.value).toBe("review slides");
});

function AttachmentComposerHarness({
  snap,
  store,
  owner,
  dispatch,
  steer,
  uploadAttachment,
  gardenDraft,
  gardenSeats,
  activeForCurrentBot,
  t,
}: {
  readonly snap: DemosSnapshot;
  readonly store: ReturnType<ReturnType<typeof demosUiStore>["create"]>;
  readonly owner: string;
  readonly dispatch: DemosFace["dispatch"];
  readonly steer?: DemosFace["steer"];
  readonly uploadAttachment?: DemosFace["uploadAttachment"];
  readonly gardenDraft?: DemosFace["gardenDraft"];
  readonly gardenSeats?: DemosFace["gardenSeats"];
  readonly activeForCurrentBot?: DemosSnapshot["active"];
  readonly t: ReturnType<typeof appWords>;
}) {
  const state = store.getSnapshot();
  const ui = { ...state, ...draftFor(state, owner) };
  const attachmentInput = useChatAttachments(snap, ui, store.actions, t);
  return (
    <HomeComposer
      attachmentInput={attachmentInput}
      gardenDraft={gardenDraft}
      gardenSeats={gardenSeats}
      rows={[]}
      snap={snap}
      {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
      ui={ui}
      skipQuestion={false}
      uiActions={store.actions}
      configure={vi.fn()}
      dispatch={dispatch}
      answer={vi.fn()}
      steer={steer ?? vi.fn()}
      uploadAttachment={uploadAttachment}
      resume={vi.fn()}
      stop={vi.fn()}
      toast={vi.fn()}
      t={t}
    />
  );
}

test("two-step private attachment upload stages localId without CID/Base64, caches uploadId across failed dispatch retries, enforces 10 MiB binary limit, and uploads attachGarden files via uploadId", async () => {
  await applyLanguages(["en"]);
  const tEn = appWords("demos");
  const createdUrls: string[] = [];
  const revokedUrls: string[] = [];
  let seq = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    const u = `blob:pol-test-${++seq}`;
    createdUrls.push(u);
    return u;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
    revokedUrls.push(String(u));
  });

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03, 0x04]);
  const pngFile = new File([pngBytes], "diagram.png", { type: "image/png" });

  const stagedPng = await stageBrowserFileAttachment(pngFile);
  expect(stagedPng.ok).toBe(true);
  if (!stagedPng.ok) throw new Error("expected png staging to succeed");
  expect(stagedPng.attachment.name).toBe("diagram.png");
  expect(stagedPng.attachment.mime).toBe("image/png");
  expect(stagedPng.attachment.size).toBe(pngBytes.byteLength);
  expect(stagedPng.attachment.localId).toMatch(/^att_\d+_[a-z0-9]+$/);
  expect(stagedPng.attachment.cid).toBeUndefined();
  expect(stagedPng.attachment.base64).toBeUndefined();
  expect(hasStagedAttachmentBlob(stagedPng.attachment.localId)).toBe(true);
  expect(createdUrls).toEqual(["blob:pol-test-1"]);
  expect(stagedPreviewUrl(stagedPng.attachment.localId)).toBe("blob:pol-test-1");

  const { box: thumbBox } = mountDom(<AttachmentThumbnail attachment={stagedPng.attachment} />);
  const img = thumbBox.querySelector<HTMLImageElement>("img.dm-attachment-thumb");
  expect(img?.getAttribute("src")).toBe("blob:pol-test-1");
  expect(img?.getAttribute("src")?.startsWith("data:")).toBe(false);

  const { box: unhostedThumbBox } = mountDom(
    <AttachmentThumbnail attachment={{ name: "expired.png", mime: "image/png", localId: "att_missing" }} />,
  );
  expect(unhostedThumbBox.querySelector("img")).toBeNull();

  const stagedRaw = stageBytesAttachment({ name: "cover.jpg", mime: "image/jpeg", bytes: Uint8Array.of(0xff, 0xd8, 0xff) });
  expect(stagedRaw.cid).toBeUndefined();
  expect(stagedRaw.base64).toBeUndefined();
  expect(stagedRaw.localId).toMatch(/^att_\d+_[a-z0-9]+$/);
  releaseStagedAttachment(stagedRaw);
  expect(hasStagedAttachmentBlob(stagedRaw)).toBe(false);

  const largeBytes = new Uint8Array(6 * 1024 * 1024);
  largeBytes[0] = 0x50;
  largeBytes[1] = 0x4b;
  const largeDeck = new File([largeBytes], "keynote.pptx");
  const largeRes = await readBrowserFileAttachment(largeDeck);
  expect(largeRes.ok).toBe(true);
  if (!largeRes.ok) throw new Error("expected large deck staging to succeed");
  expect(largeRes.attachment.base64).toBeUndefined();
  expect(largeRes.attachment.cid).toBeUndefined();
  expect(largeRes.attachment.localId).toMatch(/^att_\d+_[a-z0-9]+$/);
  expect(largeRes.attachment.size).toBe(6 * 1024 * 1024);
  releaseStagedAttachment(largeRes.attachment);
  expect(hasStagedAttachmentBlob(largeRes.attachment)).toBe(false);
  releaseStagedAttachment(stagedPng.attachment);
  expect(revokedUrls).toEqual(["blob:pol-test-2", "blob:pol-test-1"]);

  const oversizeBin = new File([new Uint8Array(AGENT_ATTACHMENT_MAX_BYTES + 1)], "oversize.bin", {
    type: "application/octet-stream",
  });
  const oversizeRes = await stageBrowserFileAttachment(oversizeBin);
  expect(oversizeRes).toEqual({ ok: false, fileName: "oversize.bin" });

  const apngBytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x09, 0x60, 0x00, 0x00,
    0x09, 0x60, 0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x08, 0x61, 0x63, 0x54, 0x4c, 0x00, 0x00, 0x00,
    0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x49, 0x44, 0x41, 0x54, 0x00, 0x00, 0x00, 0x00,
  ]);
  const apngPrepared = await prepareImageFile(
    new Blob([apngBytes], { type: "image/png" }),
    apngBytes,
    "image/png",
    AGENT_ATTACHMENT_MAX_BYTES,
  );
  expect(apngPrepared.mime).toBe("image/png");
  expect(apngPrepared.bytes).toBe(apngBytes);

  const staticOversizePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x09, 0x60, 0x00, 0x00,
    0x07, 0x08, 0x08, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x49, 0x44, 0x41, 0x54, 0x00, 0x00, 0x00,
    0x00,
  ]);
  const origCreateImageBitmap = globalThis.createImageBitmap;
  const drawnSizes: Array<{ readonly w: number; readonly h: number; readonly quality?: number }> = [];
  (globalThis as { createImageBitmap?: unknown }).createImageBitmap = vi.fn(async () => ({
    width: 2400,
    height: 1800,
    close: vi.fn(),
  }));
  const getCtxSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        fillStyle: "",
        fillRect: vi.fn(),
        drawImage: vi.fn((_src: unknown, _x: number, _y: number, w: number, h: number) => {
          drawnSizes.push({ w, h });
        }),
      }) as unknown as CanvasRenderingContext2D,
  );
  const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    cb,
    type,
    quality,
  ) {
    drawnSizes.push({ w: this.width, h: this.height, ...(typeof quality === "number" ? { quality } : {}) });
    cb(new Blob([Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)], { type: type || "image/jpeg" }));
  });
  try {
    const downscaled = await prepareImageFile(
      new Blob([staticOversizePng], { type: "image/png" }),
      staticOversizePng,
      "image/png",
      AGENT_ATTACHMENT_MAX_BYTES,
    );
    expect(downscaled.mime).toBe("image/jpeg");
    expect(downscaled.bytes).toEqual(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9));
    expect(drawnSizes).toEqual([
      { w: 1600, h: 1200 },
      { w: 1600, h: 1200, quality: 0.7 },
    ]);
  } finally {
    getCtxSpy.mockRestore();
    toBlobSpy.mockRestore();
    if (origCreateImageBitmap === undefined) {
      delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
    } else {
      globalThis.createImageBitmap = origCreateImageBitmap;
    }
  }

  const snap = makeSnapshot({
    bots: [{ ...TEST_BOTS[0]!, plugins: ["garden"] }, ...TEST_BOTS.slice(1)],
    activeBot: { ...TEST_BOTS[0]!, plugins: ["garden"] },
    plugins: [
      { app: "events", title: "Events", summary: "Calendar", commands: {} },
      { app: "garden", title: "Garden", summary: "Website", commands: {} },
    ],
  });
  const store = demosUiStore().create();
  const owner = draftOwner(snap);
  const toWireSendArgs = (text: string, attachments?: readonly DemosAttachment[], threadId?: string): ValueMap => {
    const artifactIds: string[] = [];
    const inlineAttachments: ValueMap[] = [];
    for (const a of attachments ?? []) {
      const artId = a.artifactId ?? (a.text === undefined && a.base64 === undefined && a.cid === undefined ? a.uploadId : undefined);
      if (artId) {
        artifactIds.push(artId);
      } else {
        inlineAttachments.push({
          name: a.name,
          mime: a.mime,
          ...(a.text !== undefined ? { text: a.text } : {}),
          ...(a.base64 !== undefined ? { base64: a.base64 } : {}),
          ...(a.cid !== undefined ? { cid: a.cid } : {}),
        });
      }
    }
    return {
      text,
      ...(threadId ? { threadId } : {}),
      ...(artifactIds.length > 0 ? { artifactIds } : {}),
      ...(inlineAttachments.length > 0 ? { inlineAttachments } : {}),
    };
  };
  let failOffline = true;
  let uploadCount = 0;
  const uploadCalls: Array<{
    readonly name: string;
    readonly mime: string;
    readonly bytes: Uint8Array;
    readonly bot?: string;
    readonly threadId?: string;
    readonly clientNonce?: string;
  }> = [];
  const uploadAttachment: NonNullable<DemosFace["uploadAttachment"]> = vi.fn(async (input) => {
    expect(valueProblem(argsOf(DEMOS_SERVICE, "artifacts-upload"), { ...input })).toBeUndefined();
    uploadCalls.push(input);
    const seqNum = ++uploadCount;
    const id = `upl_${String(seqNum).padStart(32, "0")}`;
    const artId = `art_${String(seqNum).padStart(32, "0")}`;
    const reply = {
      uploadId: id,
      artifactId: artId,
      size: input.bytes.byteLength,
      mime: input.mime,
      offset: input.bytes.byteLength,
      complete: true,
    };
    expect(valueProblem(retOf(DEMOS_SERVICE, "artifacts-upload"), reply)).toBeUndefined();
    return { ok: true as const, data: reply };
  });
  const dispatchCalls: Array<{ readonly ask: string; readonly attachments?: readonly Record<string, unknown>[] }> = [];
  const dispatch: DemosFace["dispatch"] = vi.fn(async (input: Parameters<DemosFace["dispatch"]>[0]) => {
    expect(valueProblem(argsOf(DEMOS_SERVICE, "threads-send"), toWireSendArgs(input.ask, input.attachments))).toBeUndefined();
    dispatchCalls.push(input as unknown as { readonly ask: string; readonly attachments?: readonly Record<string, unknown>[] });
    if (failOffline) {
      return {
        ok: false as const,
        error: { code: "offline" as const, retryable: true, messageKey: "You’re offline." },
      };
    }
    return {
      ok: true as const,
      data: {
        job: "job-att",
        bot: "demos",
        state: "running",
        mode: "agent" as const,
        owner: snap.me,
        scope: "self" as const,
        role: "general" as const,
      },
    };
  });
  const gardenDraft: NonNullable<DemosFace["gardenDraft"]> = vi.fn(async () => ({
    ok: true as const,
    data: {
      draft: {
        owner: snap.me,
        rev: 3,
        handle: "alice",
        files: [
          { path: "/index.html", type: "text/html", bytes: new TextEncoder().encode("<h1>Alice</h1>") },
          { path: "/hero.jpg", type: "image/jpeg", bytes: Uint8Array.of(0xff, 0xd8, 0xff, 0xe0) },
        ],
      },
    },
  }));

  const renderHarness = () => (
    <AttachmentComposerHarness
      snap={snap}
      store={store}
      owner={owner}
      dispatch={dispatch}
      uploadAttachment={uploadAttachment}
      gardenDraft={gardenDraft}
      t={tEn}
    />
  );
  const { box, rerender } = mountDom(renderHarness());
  const unsubscribe = store.subscribe(() => rerender(renderHarness()));
  onTestFinished(unsubscribe);

  const fileInput = box.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!fileInput) throw new Error("missing file input");

  const dtOversize = new DataTransfer();
  dtOversize.items.add(oversizeBin);
  Object.defineProperty(fileInput, "files", { value: dtOversize.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(draftFor(store.getSnapshot(), owner).fileError).toContain("Couldn’t attach oversize.bin"));
  expect(draftFor(store.getSnapshot(), owner).attachments).toHaveLength(0);

  const secondPng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xaa, 0xbb])], "remove-me.png", { type: "image/png" });
  const keepPng = new File([pngBytes], "keep-me.png", { type: "image/png" });
  const dt = new DataTransfer();
  dt.items.add(secondPng);
  dt.items.add(keepPng);
  Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => expect(draftFor(store.getSnapshot(), owner).attachments).toHaveLength(2));
  const stagedInStore = draftFor(store.getSnapshot(), owner).attachments;
  expect(stagedInStore.every((att) => att.base64 === undefined && att.cid === undefined && typeof att.localId === "string")).toBe(true);
  expect(createdUrls).toEqual(["blob:pol-test-1", "blob:pol-test-2", "blob:pol-test-3", "blob:pol-test-4"]);

  const thumbs = [...box.querySelectorAll<HTMLImageElement>("img.dm-attachment-thumb")];
  expect(thumbs.map((el) => el.getAttribute("src"))).toEqual(["blob:pol-test-3", "blob:pol-test-4"]);

  const removeButtons = box.querySelectorAll<HTMLButtonElement>(".dm-file-chip .dm-file-rm");
  flushSync(() => removeButtons[0]?.click());
  expect(draftFor(store.getSnapshot(), owner).attachments.map((a) => a.name)).toEqual(["keep-me.png"]);
  expect(revokedUrls).toEqual(["blob:pol-test-2", "blob:pol-test-1", "blob:pol-test-3"]);

  const sendBtn = box.querySelector<HTMLButtonElement>("button.dm-send-btn");
  if (!sendBtn) throw new Error("missing send button");
  sendBtn.click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
  expect(uploadAttachment).toHaveBeenCalledTimes(1);
  expect(uploadCalls[0]?.name).toBe("keep-me.png");
  expect(uploadCalls[0]?.mime).toBe("image/png");
  expect(uploadCalls[0]?.bytes).toEqual(pngBytes);
  expect(uploadCalls[0]?.bot).toBe("demos");
  expect(uploadCalls[0]?.threadId).toBeUndefined();
  expect(uploadCalls[0]?.clientNonce).toMatch(/^attachment:[a-z0-9]+:att_\d+_[a-z0-9]+$/);

  expect(draftFor(store.getSnapshot(), owner).attachments.map((a) => a.name)).toEqual(["keep-me.png"]);
  expect(revokedUrls).toEqual(["blob:pol-test-2", "blob:pol-test-1", "blob:pol-test-3"]);
  expect(box.querySelector<HTMLImageElement>("img.dm-attachment-thumb")?.getAttribute("src")).toBe("blob:pol-test-4");

  failOffline = false;
  flushSync(() => store.actions.setDraft(owner, "Edited caption before retry"));
  sendBtn.click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  expect(uploadAttachment).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(draftFor(store.getSnapshot(), owner).attachments).toHaveLength(0));
  expect(revokedUrls).toEqual(["blob:pol-test-2", "blob:pol-test-1", "blob:pol-test-3", "blob:pol-test-4"]);

  const wirePayload = dispatchCalls[1];
  expect(wirePayload?.ask).toBe("Edited caption before retry");
  expect(wirePayload?.attachments).toEqual([
    {
      name: "keep-me.png",
      mime: "image/png",
      uploadId: `upl_${"1".padStart(32, "0")}`,
      artifactId: `art_${"1".padStart(32, "0")}`,
    },
  ]);

  flushSync(() => store.actions.setPlusOpen(true));
  const attachGardenBtn = [...box.querySelectorAll<HTMLButtonElement>(".dm-plus-popover button")].find((btn) =>
    btn.textContent?.includes("Attach Garden"),
  );
  if (!attachGardenBtn) throw new Error("missing Attach Garden button");
  attachGardenBtn.click();
  await vi.waitFor(() => expect(gardenDraft).toHaveBeenCalledTimes(1));
  flushSync(() => store.actions.setDraft(owner, "Refine the hero layout."));
  const form = box.querySelector<HTMLFormElement>("form.dm-composer-wrap");
  if (!form) throw new Error("missing form");
  flushSync(() => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(3));
  expect(uploadAttachment).toHaveBeenCalledTimes(3);
  const gardenWire = dispatchCalls[2]?.attachments ?? [];
  expect(gardenWire).toEqual([
    {
      name: "Selected-Garden.html",
      mime: "text/html",
      uploadId: `upl_${"2".padStart(32, "0")}`,
      artifactId: `art_${"2".padStart(32, "0")}`,
    },
    { name: "hero.jpg", mime: "image/jpeg", uploadId: `upl_${"3".padStart(32, "0")}`, artifactId: `art_${"3".padStart(32, "0")}` },
    expect.objectContaining({ name: "Selected-Garden.json", mime: "application/json", text: expect.any(String) }),
  ]);
  expect(gardenWire.some((att) => "cid" in att || "base64" in att)).toBe(false);

  const hostedOnly = await prepareWireAttachments([{ name: "city-blob.pdf", mime: "application/pdf", cid: "bafkreihosted" }]);
  expect(hostedOnly).toEqual([{ name: "city-blob.pdf", mime: "application/pdf", cid: "bafkreihosted" }]);

  const steerCalls: Array<{ readonly job?: string; readonly text: string; readonly attachments?: readonly Record<string, unknown>[] }> = [];
  const steer: DemosFace["steer"] = vi.fn(async (input: Parameters<DemosFace["steer"]>[0]) => {
    expect(
      valueProblem(argsOf(DEMOS_SERVICE, "threads-send"), toWireSendArgs(input.text, input.attachments, input.job ?? "job-active")),
    ).toBeUndefined();
    steerCalls.push(
      input as unknown as { readonly job?: string; readonly text: string; readonly attachments?: readonly Record<string, unknown>[] },
    );
    return { ok: true as const, data: { sent: true, job: input.job ?? "job-active", state: "running" } };
  });
  const activeTask = {
    job: "job-active",
    bot: "demos",
    owner: snap.me,
    scope: "self" as const,
    role: "general" as const,
    state: "done",
    ask: "First turn",
    steps: 1,
    tokens: 10,
    plan: [],
    checkpoints: [],
    deliverables: [],
    events: [{ seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: "First turn", inChat: true }) }],
    createdAt: 1,
    updatedAt: 2,
  };
  const steerStore = demosUiStore().create();
  const renderSteer = () => (
    <AttachmentComposerHarness
      snap={{ ...snap, active: activeTask }}
      activeForCurrentBot={activeTask}
      store={steerStore}
      owner={owner}
      dispatch={dispatch}
      steer={steer}
      uploadAttachment={uploadAttachment}
      t={tEn}
    />
  );
  const { box: steerBox, rerender: rerenderSteer } = mountDom(renderSteer());
  const unsubSteer = steerStore.subscribe(() => rerenderSteer(renderSteer()));
  onTestFinished(unsubSteer);
  const steerFileInput = steerBox.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!steerFileInput) throw new Error("missing steer file input");
  const dtSteer = new DataTransfer();
  dtSteer.items.add(new File([pngBytes], "followup.png", { type: "image/png" }));
  Object.defineProperty(steerFileInput, "files", { value: dtSteer.files, configurable: true });
  steerFileInput.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(draftFor(steerStore.getSnapshot(), owner).attachments).toHaveLength(1));
  steerBox.querySelector<HTMLButtonElement>("button.dm-send-btn")?.click();
  await vi.waitFor(() => expect(steer).toHaveBeenCalledTimes(1));
  expect(uploadCalls[3]?.bot).toBe("demos");
  expect(uploadCalls[3]?.threadId).toBe("job-active");
  expect(steerCalls[0]?.attachments).toEqual([
    {
      name: "followup.png",
      mime: "image/png",
      uploadId: `upl_${"4".padStart(32, "0")}`,
      artifactId: `art_${"4".padStart(32, "0")}`,
    },
  ]);
});

test("full Cordis client integration uploads binary attachments via demos/artifacts-upload before demos/threads-send, unwraps semantic attachment errors, and revokes attachment URLs on fiber disposal", async () => {
  await applyLanguages(["en"]);
  const revokedUrls: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cordis-pooled-1");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
    revokedUrls.push(String(u));
  });

  expect(
    errorMessage({
      service: "demos",
      call: "artifacts-upload",
      word: "big",
      detail: "demos/artifacts-upload answered 413: Attachment exceeds the 10 MB limit.",
    }),
  ).toBe("Attachment exceeds the 10 MB limit.");
  expect(
    errorMessage({
      service: "demos",
      call: "threads-send",
      word: "bad",
      detail: "demos/threads-send answered 400: Attachment expired. Attach the file again.",
    }),
  ).toBe("Attachment expired. Attach the file again.");

  let capturedUpload: ValueMap | undefined;
  let capturedSend: ValueMap | undefined;
  const issuedUploadId = "upl_abcdef0123456789abcdef0123456789";
  const issuedArtifactId = "art_abcdef0123456789abcdef0123456789";
  const device = start(demos, {
    me: "did:zu:coord",
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") {
          return { key: "ok", provider: "DeepSeek", maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES, maxAttachments: 20 };
        }
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          return {
            bot: {
              botId: String(input.bot ?? "demos"),
              ownerDid: "did:zu:coord",
              agentDid: "did:zu:agent",
              memoryCount: 0,
              routineCount: 0,
              skillCount: 1,
              updatedAt: 1,
            },
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "skills-list") {
          return {
            skills: [
              {
                slug: "press-calibration",
                name: "Press Calibration",
                summary: "Check speaker attributions and empirical claims",
                steps: ["Verify speaker names", "Cite primary slides"],
                revision: "rev-1",
                learned: false,
                canRestore: false,
              },
            ],
          };
        }
        if (call === "artifacts-upload") {
          expect(valueProblem(argsOf(DEMOS_SERVICE, "artifacts-upload"), input)).toBeUndefined();
          capturedUpload = input;
          const bytes = input.bytes as Uint8Array;
          const reply = {
            uploadId: issuedUploadId,
            artifactId: issuedArtifactId,
            size: bytes.byteLength,
            mime: String(input.mime),
            offset: bytes.byteLength,
            complete: true,
          };
          expect(valueProblem(retOf(DEMOS_SERVICE, "artifacts-upload"), reply)).toBeUndefined();
          return reply;
        }
        if (call === "threads-send") {
          expect(valueProblem(argsOf(DEMOS_SERVICE, "threads-send"), input)).toBeUndefined();
          capturedSend = input;
          return { threadId: "job-skill-1", state: "idle" };
        }
        if (call === "threads-get") {
          const sentText = String(capturedSend?.text ?? "");
          return {
            thread: {
              threadId: "job-skill-1",
              botId: String(capturedSend?.bot ?? "demos"),
              ownerDid: "did:zu:coord",
              title: sentText,
              state: "idle",
              tokens: 12,
              artifactCount: 0,
              createdAt: 1,
              updatedAt: 2,
            },
            messages: [
              makeWireMessage({
                threadId: "job-skill-1",
                seq: 1,
                role: "user",
                at: 1,
                blocks: [
                  { kind: "text", text: sentText },
                  { kind: "file", name: "slide.png", mime: "image/png", sizeBytes: 4, artifactId: issuedArtifactId },
                ],
              }),
              makeWireMessage({
                threadId: "job-skill-1",
                seq: 2,
                role: "bot",
                at: 2,
                blocks: [{ kind: "text", text: "Applied @Press Calibration with @all." }],
              }),
            ],
            cursor: 2,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });

  const root = new Context();
  let disposed = false;
  onTestFinished(async () => {
    if (!disposed) await root.fiber.dispose();
    device.dispose();
    document.body.replaceChildren();
  });

  await device.settle();
  const model = device.model<DemosModel>("demos");
  await model.commands.saveBot.run({ id: "reviewer", name: "Reviewer" });

  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
  await vi.waitFor(() => expect(hasMainEntry(root, "demos")).toBe(true));
  frame.open("demos");

  const input = await vi.waitFor(() => {
    const el = frame.box.querySelector<HTMLTextAreaElement>("textarea.dm-capsule-input");
    if (!el) throw new Error("waiting for composer");
    return el;
  });

  await vi.waitFor(() => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "@");
    input.setSelectionRange(1, 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    const skillBtn = frame.box.querySelector('[data-mention="skill:press-calibration"]');
    if (!skillBtn) throw new Error("waiting for skills-list hydration");
  });

  expect(frame.box.querySelector('[data-mention="all:all"]')).not.toBeNull();
  frame.box.querySelector<HTMLButtonElement>('[data-mention="skill:press-calibration"]')?.click();
  await vi.waitFor(() => expect(input.value).toBe("@Press Calibration "));

  const fileInput = frame.box.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!fileInput) throw new Error("missing file input");
  const slideBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const dt = new DataTransfer();
  dt.items.add(new File([slideBytes], "slide.png", { type: "image/png" }));
  Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(frame.box.querySelector<HTMLImageElement>("img.dm-attachment-thumb")?.getAttribute("src")).toBe("blob:cordis-pooled-1");
  });

  const sendBtn = frame.box.querySelector<HTMLButtonElement>("button.dm-send-btn");
  if (!sendBtn) throw new Error("missing send button");
  sendBtn.click();

  await vi.waitFor(() => expect(capturedSend).toBeDefined());
  expect(capturedUpload).toMatchObject({
    name: "slide.png",
    mime: "image/png",
    bytes: slideBytes,
    bot: "reviewer",
  });
  expect(capturedSend?.artifactIds).toEqual([issuedArtifactId]);

  await vi.waitFor(() => {
    const chips = [...frame.box.querySelectorAll(".dm-user-chip")].map((el) => el.textContent);
    expect(chips).toContain("slide.png");
  });

  await applyLanguages(["zh-Hans"]);
  const tZh = appWords("demos");
  expect(tZh("Attachment expired. Attach the file again.")).toBe("附件已过期，请重新添加文件。");
  expect(tZh("Attachment exceeds the 10 MB limit.")).toBe("附件超过了 10 MB 的上限。");
  await applyLanguages(["en"]);

  const dt2 = new DataTransfer();
  dt2.items.add(new File([slideBytes], "unsent.png", { type: "image/png" }));
  Object.defineProperty(fileInput, "files", { value: dt2.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => {
    expect(frame.box.querySelector<HTMLImageElement>("img.dm-attachment-thumb")).not.toBeNull();
  });

  disposed = true;
  await root.fiber.dispose();
  expect(revokedUrls).toContain("blob:cordis-pooled-1");
});

test("composer streams a 14.8 MB slide deck in sequential chunks with retryable chunk recovery without loading full file into wire payload", async () => {
  const slideBytes = new Uint8Array(14_800_000);
  slideBytes.set([0x50, 0x4b, 0x03, 0x04], 0);
  slideBytes[14_799_999] = 0x7f;
  const chunkSize = 4 * 1024 * 1024;
  const uploadCalls: Array<{
    readonly offset?: number;
    readonly totalSize?: number;
    readonly done?: boolean;
    readonly length: number;
    readonly uploadId?: string;
    readonly bot?: string;
  }> = [];
  let failedOnce = false;
  const receivedChunks = new Map<number, Uint8Array>();
  const issuedId = "upl_00000000000000000000000000000042";
  const issuedArtifactId = "art_00000000000000000000000000000042";

  const uploadAttachment: NonNullable<DemosFace["uploadAttachment"]> = vi.fn(async (input) => {
    expect(valueProblem(argsOf(DEMOS_SERVICE, "artifacts-upload"), { ...input })).toBeUndefined();
    uploadCalls.push({
      ...(input.offset !== undefined ? { offset: input.offset } : {}),
      ...(input.totalSize !== undefined ? { totalSize: input.totalSize } : {}),
      ...(input.done !== undefined ? { done: input.done } : {}),
      ...(input.uploadId !== undefined ? { uploadId: input.uploadId } : {}),
      ...(input.bot !== undefined ? { bot: input.bot } : {}),
      length: input.bytes.byteLength,
    });
    const offset = input.offset ?? 0;
    if (offset === chunkSize && !failedOnce) {
      failedOnce = true;
      return {
        ok: false as const,
        error: { code: "offline" as const, retryable: true, messageKey: "Temporary network drop" },
      };
    }
    receivedChunks.set(offset, new Uint8Array(input.bytes));
    const nextOffset = offset + input.bytes.byteLength;
    const reply = {
      uploadId: issuedId,
      ...(input.done === true ? { artifactId: issuedArtifactId } : {}),
      size: nextOffset,
      mime: input.mime,
      offset: nextOffset,
      complete: input.done === true,
    };
    expect(valueProblem(retOf(DEMOS_SERVICE, "artifacts-upload"), reply)).toBeUndefined();
    return {
      ok: true as const,
      data: reply,
    };
  });

  const dispatch = vi.fn(async () => ({
    ok: true as const,
    data: {
      job: "ag_slide",
      bot: "demos",
      state: "running",
      mode: "agent" as const,
      owner: "did:zu:owner",
      scope: "self" as const,
      role: "general" as const,
    },
  }));
  const snap = makeSnapshot({
    maxAttachmentBytes: AGENT_ATTACHMENT_MAX_BYTES,
    maxAttachmentChunkBytes: chunkSize,
    maxAttachments: 20,
  });
  const store = demosUiStore().create();
  const owner = draftOwner(snap);
  const tEn = appWords("demos");
  const renderHarness = () => (
    <AttachmentComposerHarness snap={snap} store={store} owner={owner} dispatch={dispatch} uploadAttachment={uploadAttachment} t={tEn} />
  );
  const { box, rerender } = mountDom(renderHarness());
  const unsubscribe = store.subscribe(() => rerender(renderHarness()));
  onTestFinished(unsubscribe);

  const fileInput = box.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!fileInput) throw new Error("missing file input");

  const slideFile = new File([slideBytes], "keynote-14.8mb.pptx", {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });
  const dt = new DataTransfer();
  dt.items.add(slideFile);
  Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(box.querySelectorAll(".dm-file-chip")).toHaveLength(1);
  });

  const sendBtn = box.querySelector<HTMLButtonElement>("button.dm-send-btn");
  if (!sendBtn) throw new Error("missing send button");
  sendBtn.click();

  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
  expect(uploadCalls).toHaveLength(5);
  expect(uploadCalls.map((c) => c.offset)).toEqual([0, chunkSize, chunkSize, chunkSize * 2, chunkSize * 3]);
  expect(uploadCalls.every((c) => c.length <= chunkSize && c.bot === "demos")).toBe(true);
  expect(uploadCalls[4]?.done).toBe(true);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      attachments: [
        {
          name: "keynote-14.8mb.pptx",
          mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          uploadId: issuedId,
          artifactId: issuedArtifactId,
        },
      ],
    }),
  );
  const totalReassembled = [...receivedChunks.values()].reduce((sum, c) => sum + c.byteLength, 0);
  expect(totalReassembled).toBe(slideBytes.byteLength);
});
