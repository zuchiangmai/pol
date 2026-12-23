// @vitest-environment happy-dom

import { hashCommandInput } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages, appWords } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Cid, RAW, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import {
  AttachmentThumbnail,
  clearStagedAttachments,
  hasStagedAttachmentBlob,
  prepareWireAttachments,
  readBrowserFileAttachment,
  releaseStagedAttachment,
  stageBrowserFileAttachment,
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
import type { DemosBot, DemosModel, DemosSnapshot } from "../src/model.ts";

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
  t,
}: {
  readonly snap: DemosSnapshot;
  readonly store: ReturnType<ReturnType<typeof demosUiStore>["create"]>;
  readonly owner: string;
  readonly dispatch: DemosFace["dispatch"];
  readonly t: ReturnType<typeof appWords>;
}) {
  const state = store.getSnapshot();
  const ui = { ...state, ...draftFor(state, owner) };
  const attachmentInput = useChatAttachments(snap, ui, store.actions, t);
  return (
    <HomeComposer
      attachmentInput={attachmentInput}
      rows={[]}
      snap={snap}
      ui={ui}
      skipQuestion={false}
      uiActions={store.actions}
      configure={vi.fn()}
      dispatch={dispatch}
      answer={vi.fn()}
      steer={vi.fn()}
      resume={vi.fn()}
      stop={vi.fn()}
      toast={vi.fn()}
      t={t}
    />
  );
}

test("zero-Base64 attachment staging computes raw CID, uses blob object URLs for thumbnails, revokes deterministically on remove/send, and preserves retry on offline failure", async () => {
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
  const expectedPngCid = Cid.of(RAW, pngBytes).toString();
  const pngFile = new File([pngBytes], "diagram.png", { type: "image/png" });

  const stagedPng = await stageBrowserFileAttachment(pngFile);
  expect(stagedPng).toEqual({
    ok: true,
    attachment: {
      name: "diagram.png",
      mime: "image/png",
      cid: expectedPngCid,
      size: pngBytes.byteLength,
    },
  });
  if (!stagedPng.ok) throw new Error("expected png staging to succeed");
  expect(stagedPng.attachment.base64).toBeUndefined();
  expect(hasStagedAttachmentBlob(expectedPngCid)).toBe(true);
  expect(createdUrls).toEqual(["blob:pol-test-1"]);
  expect(stagedPreviewUrl(expectedPngCid)).toBe("blob:pol-test-1");

  const { box: thumbBox } = mountDom(<AttachmentThumbnail attachment={stagedPng.attachment} />);
  const img = thumbBox.querySelector<HTMLImageElement>("img.dm-attachment-thumb");
  expect(img?.getAttribute("src")).toBe("blob:pol-test-1");
  expect(img?.getAttribute("src")?.startsWith("data:")).toBe(false);

  const largeBytes = new Uint8Array(6 * 1024 * 1024);
  largeBytes[0] = 0x50;
  largeBytes[1] = 0x4b;
  const largeDeck = new File([largeBytes], "keynote.pptx");
  const largeRes = await readBrowserFileAttachment(largeDeck);
  expect(largeRes.ok).toBe(true);
  if (!largeRes.ok) throw new Error("expected large deck staging to succeed");
  expect(largeRes.attachment.base64).toBeUndefined();
  expect(largeRes.attachment.cid).toBe(Cid.of(RAW, largeBytes).toString());
  expect(largeRes.attachment.size).toBe(6 * 1024 * 1024);
  expect(createdUrls).toHaveLength(1);
  releaseStagedAttachment(largeRes.attachment);
  expect(hasStagedAttachmentBlob(largeRes.attachment.cid)).toBe(false);
  releaseStagedAttachment(stagedPng.attachment);
  expect(revokedUrls).toEqual(["blob:pol-test-1"]);

  const snap = makeSnapshot();
  const store = demosUiStore().create();
  const owner = draftOwner(snap);
  let failOffline = true;
  const dispatchCalls: unknown[] = [];
  const dispatch: DemosFace["dispatch"] = vi.fn(async (input) => {
    dispatchCalls.push(input);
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

  const renderHarness = () => <AttachmentComposerHarness snap={snap} store={store} owner={owner} dispatch={dispatch} t={tEn} />;
  const { box, rerender } = mountDom(renderHarness());
  const unsubscribe = store.subscribe(() => rerender(renderHarness()));
  onTestFinished(unsubscribe);

  const fileInput = box.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!fileInput) throw new Error("missing file input");

  const secondPng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xaa, 0xbb])], "remove-me.png", { type: "image/png" });
  const keepPng = new File([pngBytes], "keep-me.png", { type: "image/png" });
  const dt = new DataTransfer();
  dt.items.add(secondPng);
  dt.items.add(keepPng);
  Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => expect(draftFor(store.getSnapshot(), owner).attachments).toHaveLength(2));
  const stagedInStore = draftFor(store.getSnapshot(), owner).attachments;
  expect(stagedInStore.every((att) => att.base64 === undefined && typeof att.cid === "string")).toBe(true);
  expect(createdUrls).toEqual(["blob:pol-test-1", "blob:pol-test-2", "blob:pol-test-3"]);

  const thumbs = [...box.querySelectorAll<HTMLImageElement>("img.dm-attachment-thumb")];
  expect(thumbs.map((el) => el.getAttribute("src"))).toEqual(["blob:pol-test-2", "blob:pol-test-3"]);

  const removeButtons = box.querySelectorAll<HTMLButtonElement>(".dm-file-chip .dm-file-rm");
  flushSync(() => removeButtons[0]?.click());
  expect(draftFor(store.getSnapshot(), owner).attachments.map((a) => a.name)).toEqual(["keep-me.png"]);
  expect(revokedUrls).toEqual(["blob:pol-test-1", "blob:pol-test-2"]);

  const sendBtn = box.querySelector<HTMLButtonElement>("button.dm-send-btn");
  if (!sendBtn) throw new Error("missing send button");
  sendBtn.click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));

  expect(draftFor(store.getSnapshot(), owner).attachments.map((a) => a.name)).toEqual(["keep-me.png"]);
  expect(revokedUrls).toEqual(["blob:pol-test-1", "blob:pol-test-2"]);
  expect(box.querySelector<HTMLImageElement>("img.dm-attachment-thumb")?.getAttribute("src")).toBe("blob:pol-test-3");

  failOffline = false;
  sendBtn.click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(draftFor(store.getSnapshot(), owner).attachments).toHaveLength(0));
  expect(revokedUrls).toEqual(["blob:pol-test-1", "blob:pol-test-2", "blob:pol-test-3"]);

  const wirePayload = dispatchCalls[1] as { readonly attachments?: readonly Record<string, unknown>[] };
  expect(wirePayload.attachments).toHaveLength(1);
  expect(Object.keys(wirePayload.attachments?.[0] ?? {}).sort()).toEqual(["base64", "cid", "mime", "name"]);
  expect(wirePayload.attachments?.[0]).toMatchObject({
    name: "keep-me.png",
    mime: "image/png",
    cid: expectedPngCid,
  });

  const hostedOnly = await prepareWireAttachments([{ name: "city-blob.pdf", mime: "application/pdf", cid: "bafkreihosted" }]);
  expect(hostedOnly).toEqual([{ name: "city-blob.pdf", mime: "application/pdf", cid: "bafkreihosted" }]);
});

test("full Cordis client integration loads installed assistant skills from svc.agent into @ menu and revokes attachment URLs on fiber disposal", async () => {
  await applyLanguages(["en"]);
  const revokedUrls: string[] = [];
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:cordis-pooled-1");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((u) => {
    revokedUrls.push(String(u));
  });

  let capturedStart: ValueMap | undefined;
  const device = start(demos, {
    me: "did:zu:coord",
    city: "did:zu:city",
    roles: ["coordinator"],
    services: {
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "im-list") return { channels: [] };
        if (call === "mail-list") return { items: [] };
        if (call === "skill-list") {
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
        if (call === "start") {
          capturedStart = input;
          return { job: "job-skill-1", bot: "demos", owner: "did:zu:coord", role: "general", state: "done" };
        }
        if (call === "get") {
          return {
            job: "job-skill-1",
            bot: "demos",
            owner: "did:zu:coord",
            role: "general",
            state: "done",
            ask: String(capturedStart?.ask ?? ""),
            steps: 1,
            tokens: 12,
            plan: [],
            checkpoints: [],
            deliverables: [],
            events: [
              { seq: 1, kind: "user", at: 1, data: JSON.stringify({ text: String(capturedStart?.ask ?? ""), inChat: true }) },
              { seq: 2, kind: "done", at: 2, data: JSON.stringify({ text: "Applied @Press Calibration with @all.", verified: true }) },
            ],
          };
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
    if (!skillBtn) throw new Error("waiting for skill-list hydration");
  });

  expect(frame.box.querySelector('[data-mention="all:all"]')).not.toBeNull();
  frame.box.querySelector<HTMLButtonElement>('[data-mention="skill:press-calibration"]')?.click();
  await vi.waitFor(() => expect(input.value).toBe("@Press Calibration "));

  const fileInput = frame.box.querySelector<HTMLInputElement>("input.dm-file-input");
  if (!fileInput) throw new Error("missing file input");
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "slide.png", { type: "image/png" }));
  Object.defineProperty(fileInput, "files", { value: dt.files, configurable: true });
  fileInput.dispatchEvent(new Event("change", { bubbles: true }));

  await vi.waitFor(() => {
    expect(frame.box.querySelector<HTMLImageElement>("img.dm-attachment-thumb")?.getAttribute("src")).toBe("blob:cordis-pooled-1");
  });

  disposed = true;
  await root.fiber.dispose();
  expect(revokedUrls).toContain("blob:cordis-pooled-1");
});
