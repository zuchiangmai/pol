// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccessCard } from "../src/client/access-card.tsx";
import { ActionDrafts } from "../src/client/action-drafts.tsx";
import { ReviewValue } from "../src/client/action-review.tsx";
import { BotSkills } from "../src/client/bot-skills.tsx";
import { applyEditedProposal, DraftDiffCard, extractProposalDraft } from "../src/client/draft-diff-card.tsx";
import { GardenCanvas } from "../src/client/garden-canvas.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "../src/client/home-chat.tsx";
import * as demosClient from "../src/client/index.ts";
import type { DemosFace } from "../src/client/page.tsx";
import { demosUiStore, draftFor, draftOwner } from "../src/client/store.ts";
import * as demosApp from "../src/index.ts";
import { canScopeToolApproval, type DemosModel, previewDeliverable } from "../src/model.ts";
import { BLOCKED_PREVIEW_TAGS, injectPreviewSandbox, isPreviewEscapeMessage, PREVIEW_ESCAPE_MESSAGE_TYPE } from "../src/preview-sandbox.ts";
import { resolveTaskRoomId } from "../src/studio.ts";
import { testNames } from "./names.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage } from "./test-entries.ts";

let root: Root | undefined;

function unmountCurrent(): void {
  root?.unmount();
  root = undefined;
}

afterEach(() => {
  unmountCurrent();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function render(node: ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  root.render(node);
  return host;
}

const translate = (key: string, params?: Record<string, unknown>) =>
  params ? Object.entries(params).reduce((acc, [k, v]) => acc.replace(`{${k}}`, String(v)), key) : key;

describe("preview-sandbox", () => {
  test("injects pre-script defense immediately at top of document before pre-head scripts and never skips on marker comments", () => {
    const withHead = "<!doctype html><html><head><script>window.x = 1;</script></head><body>Hi</body></html>";
    const injected = injectPreviewSandbox(withHead);
    const markerIdx = injected.indexOf('data-demos-sandbox="1"');
    const userScriptIdx = injected.indexOf("window.x = 1;");
    expect(injected.startsWith('<!doctype html><style data-demos-sandbox="1">')).toBe(true);
    expect(markerIdx).toBeGreaterThan(0);
    expect(markerIdx).toBeLessThan(userScriptIdx);

    const preHeadScript = "<!doctype html><script>window.preHead = 1;</script><head><script>window.inHead = 1;</script></head>";
    const preHeadInjected = injectPreviewSandbox(preHeadScript);
    expect(preHeadInjected.indexOf('<script data-demos-sandbox="1">')).toBeLessThan(preHeadInjected.indexOf("window.preHead = 1;"));

    const markerCommentBypass = '<!-- data-demos-sandbox="1" --><script>window.bypass = 1;</script><head></head>';
    const markerCommentInjected = injectPreviewSandbox(markerCommentBypass);
    expect(markerCommentInjected.indexOf('<style data-demos-sandbox="1">')).toBe(0);
    expect(markerCommentInjected.indexOf('<script data-demos-sandbox="1">')).toBeLessThan(
      markerCommentInjected.indexOf("window.bypass = 1;"),
    );

    const doctypePlusMarkerComment = '<!DOCTYPE html><!-- data-demos-sandbox="1" --><script>window.bypass2 = 1;</script>';
    const doctypeCommentInjected = injectPreviewSandbox(doctypePlusMarkerComment);
    expect(doctypeCommentInjected.indexOf('<script data-demos-sandbox="1">')).toBeLessThan(
      doctypeCommentInjected.indexOf("window.bypass2 = 1;"),
    );

    const fragment = "<div>Fragment preview</div>";
    const fragmentInjected = injectPreviewSandbox(fragment);
    expect(fragmentInjected.indexOf('<style data-demos-sandbox="1">')).toBe(0);
    expect(fragmentInjected).toContain("<div>Fragment preview</div>");

    for (const tag of BLOCKED_PREVIEW_TAGS) {
      expect(injected).toContain(tag);
    }
  });

  test("executes pre-script defense blocking nested frames and posting escape events via captured intrinsics", () => {
    const html = injectPreviewSandbox("<html><head></head><body><iframe src='https://evil.example'></iframe></body></html>");
    const scriptMatch = /<script data-demos-sandbox="1">([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch?.[1]).toBeTruthy();

    const posted: Array<{ data: unknown; origin: string }> = [];
    const fakeParent = {
      postMessage(data: unknown, origin: string) {
        posted.push({ data, origin });
      },
    };

    const sandboxRoot = document.createElement("div");
    const existingObject = document.createElement("object");
    existingObject.setAttribute("data", "https://evil.example/payload");
    sandboxRoot.append(existingObject);

    class IsolatedDocument {
      createElement!: Document["createElement"];
      createElementNS!: Document["createElementNS"];
    }
    Object.setPrototypeOf(IsolatedDocument.prototype, Document.prototype);
    IsolatedDocument.prototype.createElement = Document.prototype.createElement;
    IsolatedDocument.prototype.createElementNS = Document.prototype.createElementNS;

    class IsolatedIFrame {}
    const listeners = new Map<string, Array<(ev: KeyboardEvent) => void>>();
    const isolatedDoc = Object.create(IsolatedDocument.prototype) as Document;
    Object.defineProperty(isolatedDoc, "documentElement", { configurable: true, value: sandboxRoot });
    isolatedDoc.createElement = ((name: string) =>
      IsolatedDocument.prototype.createElement.call(document, name)) as Document["createElement"];

    const isolatedWin = {
      parent: fakeParent,
      HTMLIFrameElement: IsolatedIFrame,
      addEventListener(type: string, cb: (ev: KeyboardEvent) => void) {
        const list = listeners.get(type) ?? [];
        list.push(cb);
        listeners.set(type, list);
      },
      dispatchKey(ev: KeyboardEvent) {
        for (const cb of listeners.get("keydown") ?? []) cb(ev);
      },
    };

    const runner = new Function("window", "document", "Document", "globalThis", scriptMatch![1]!);
    runner(isolatedWin, isolatedDoc, IsolatedDocument, isolatedWin);

    expect(existingObject.hasAttribute("hidden")).toBe(true);
    expect(existingObject.hasAttribute("data")).toBe(false);
    expect(existingObject.parentElement).toBeNull();

    const dynamicEmbed = isolatedDoc.createElement("embed");
    expect(dynamicEmbed.tagName.toLowerCase()).toBe("div");
    expect(dynamicEmbed.getAttribute("data-blocked-tag")).toBe("embed");

    const dynamicPortal = isolatedDoc.createElement("portal");
    expect(dynamicPortal.getAttribute("data-blocked-tag")).toBe("portal");

    const iframeInstance = Object.create(IsolatedIFrame.prototype) as { src: string; srcdoc: string };
    iframeInstance.src = "https://evil.example";
    iframeInstance.srcdoc = "<script>alert(1)</script>";
    expect(iframeInstance.src).toBe("");
    expect(iframeInstance.srcdoc).toBe("");

    fakeParent.postMessage = () => {
      throw new Error("tampered postMessage");
    };

    const escEvent = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    isolatedWin.dispatchKey(escEvent);

    expect(posted).toHaveLength(1);
    expect(isPreviewEscapeMessage(posted[0]?.data)).toBe(true);
    expect(posted[0]?.data).toEqual({ type: PREVIEW_ESCAPE_MESSAGE_TYPE });
    expect(posted[0]?.origin).toBe("*");
  });

  test("GardenCanvas wraps preview HTML with sandbox and rejects escape messages unless event.source === iframe.contentWindow", async () => {
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: 1_700_000_000_000,
    });
    const cordis = new Context();
    let capturedInject: (() => DemosFace) | undefined;
    cordis.provide("model.demos", device.model<DemosModel>("demos"));
    cordis.provide("slots", {
      registerFactory(spec: { readonly name: string; readonly inject: () => DemosFace }) {
        if (spec.name === "demos.chat") capturedInject = spec.inject;
      },
      inject() {},
      register() {},
    });
    await cordis.use(demosClient);

    try {
      await vi.waitFor(() => expect(capturedInject).toBeTypeOf("function"));
      const onPreviewEscape = capturedInject!().onPreviewEscape!;
      const close = vi.fn();
      const detachedClose = vi.fn();
      const unregisterDetached = onPreviewEscape(() => null, detachedClose);

      const host = render(
        <GardenCanvas
          job="job-1"
          deliverableId="site-1"
          title="Creator Site"
          previewGarden={async () => ({
            ok: true,
            data: { html: "<html><head></head><body><h1>Hello Garden</h1></body></html>", rev: 0, version: "v1" },
          })}
          saveGarden={async () => ({ ok: true, data: { rev: 1 } })}
          renderSlot={(_name, _owner, opts) => opts?.fallback ?? null}
          onPreviewEscape={onPreviewEscape}
          go={vi.fn()}
          toast={vi.fn()}
          t={translate}
          close={close}
        />,
      );

      await vi.waitFor(() => expect(host.querySelector("iframe.dm-garden-frame")).not.toBeNull());
      const iframe = host.querySelector<HTMLIFrameElement>("iframe.dm-garden-frame")!;
      expect(iframe.getAttribute("srcdoc")).toContain('data-demos-sandbox="1"');
      expect(iframe.contentWindow).not.toBeNull();

      window.dispatchEvent(new MessageEvent("message", { data: { type: PREVIEW_ESCAPE_MESSAGE_TYPE }, source: null }));
      expect(close).not.toHaveBeenCalled();
      expect(detachedClose).not.toHaveBeenCalled();

      window.dispatchEvent(new MessageEvent("message", { data: { type: PREVIEW_ESCAPE_MESSAGE_TYPE }, source: window }));
      expect(close).not.toHaveBeenCalled();
      expect(detachedClose).not.toHaveBeenCalled();

      window.dispatchEvent(new MessageEvent("message", { data: { type: PREVIEW_ESCAPE_MESSAGE_TYPE }, source: iframe.contentWindow }));
      expect(close).toHaveBeenCalledOnce();
      expect(detachedClose).not.toHaveBeenCalled();
      unregisterDetached();
    } finally {
      await cordis.fiber.dispose();
      device.dispose();
    }
  });
});

describe("DraftDiffCard and SkillDiffPreview", () => {
  test("renders pure result preview card with zero red/green diff or inline editor, confirms cleanly, and collapses into a compact receipt", async () => {
    const rawProposal = {
      type: "notice/post",
      key: "town-hall",
      summary: "Town Hall Notice",
      draft: { title: "Town Hall", text: "Doors open at 10am." },
    };
    const extracted = extractProposalDraft(rawProposal);
    expect(extracted.title).toBe("Town Hall");
    expect(extracted.initialText).toBe("Doors open at 10am.");
    expect(applyEditedProposal(rawProposal, "Doors open at noon.")).toEqual({
      ...rawProposal,
      draft: { title: "Town Hall", text: "Doors open at noon." },
    });

    const confirmed: string[] = [];
    const saved: string[] = [];
    let discarded = false;

    const host = render(
      <ActionDrafts owner="owner-1">
        <DraftDiffCard
          draftKey="draft-1"
          title="Town Hall"
          badge="Needs Your Input"
          beforeText="Doors open at 9am."
          initialText="Doors open at 10am."
          onApply={async (text) => {
            confirmed.push(text);
          }}
          onSaveDraft={async (text) => {
            saved.push(text);
          }}
          onDiscard={async () => {
            discarded = true;
          }}
          t={translate}
        />
      </ActionDrafts>,
    );

    await vi.waitFor(() => expect(host.querySelector('[data-control="draft-diff"]')).not.toBeNull());
    expect(host.textContent).toContain("Doors open at 10am.");
    expect(host.textContent).not.toContain("9am");
    expect(host.querySelector("del")).toBeNull();
    expect(host.querySelector("ins")).toBeNull();
    expect(host.querySelector("textarea")).toBeNull();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Edit")).toBe(false);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Apply")).toBe(false);

    const saveDraftBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save Draft")!;
    saveDraftBtn.click();
    await vi.waitFor(() => expect(saved).toEqual(["Doors open at 10am."]));

    const confirmBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Confirm")!;
    await vi.waitFor(() => expect(confirmBtn.disabled).toBe(false));
    confirmBtn.click();
    await vi.waitFor(() => expect(confirmed).toEqual(["Doors open at 10am."]));

    const discardBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Discard")!;
    await vi.waitFor(() => expect(discardBtn.disabled).toBe(false));
    discardBtn.click();
    await vi.waitFor(() => expect(discarded).toBe(true));
    await vi.waitFor(() => expect(host.querySelector('[data-control="draft-diff"]')).toBeNull());

    unmountCurrent();
    const receiptHost = render(
      <ActionDrafts owner="owner-1">
        <DraftDiffCard draftKey="draft-done" title="Town Hall" initialText="Doors open at 10am." committedLabel="Saved" t={translate} />
      </ActionDrafts>,
    );
    await vi.waitFor(() => expect(receiptHost.querySelector(".dm-receipt-compact")).not.toBeNull());
    expect(receiptHost.textContent).toContain("Town Hall");
    expect(receiptHost.textContent).toContain("Saved");
    expect(receiptHost.querySelector(".dm-diff-body")).toBeNull();

    const diffCss = readFileSync(resolve(process.cwd(), "market/demos/src/client/draft-diff-card.css"), "utf8");
    expect(diffCss).not.toContain(".dm-diff-del");
    expect(diffCss).not.toContain(".dm-diff-add");
  });

  test("ReviewValue omits internal plumbing keys, formats BCP-47 language tags, and avoids duplicate labels", async () => {
    const host = render(
      <ReviewValue
        value={{
          title: "Civic Essay",
          lang: "zh-Hans",
          cid: "bafkrei123",
          bytes: 4096,
          w: 1200,
          h: 800,
          work: "article-civic",
          expectedRev: 2,
          expectedOwner: "did:zu:ada",
          manuscript: '{"sections":[]}',
        }}
        t={translate}
      />,
    );
    await vi.waitFor(() => expect(host.querySelector(".dm-review-fields")).not.toBeNull());
    expect(host.textContent).toContain("Civic Essay");
    expect(host.textContent).toContain("简体中文");
    expect(host.textContent).not.toMatch(/bafkrei123|4096|1200|800|article-civic|expectedRev|expectedOwner|manuscript/i);

    unmountCurrent();
    const editableHost = render(<ReviewValue value={{ title: "Edit me" }} t={translate} change={vi.fn()} />);
    await vi.waitFor(() => expect(editableHost.querySelector("dt")?.textContent).toBe("Title"));
    expect(editableHost.querySelector("dd label span")?.textContent).toBe("");
  });

  test("adopts inline-edited deliverable revisions into post_draft and bulletin_notice without writeConflict", async () => {
    const owner = "did:zu:ada";
    const city = "did:zu:city";
    const articleDelivV1 = {
      id: "art-v1",
      kind: "post_article" as const,
      title: "Community Kitchen Guide",
      summary: "First draft",
      body: JSON.stringify({
        title: "Community Kitchen Guide",
        blocks: [{ kind: "paragraph", text: "Breakfast starts at 8am." }],
      }),
      createdAt: 1000,
      blobs: [],
    };
    const articleDelivV2 = {
      id: "art-v2",
      kind: "post_article" as const,
      title: "Community Kitchen Guide",
      summary: "Second draft",
      body: JSON.stringify({
        title: "Community Kitchen Guide",
        blocks: [{ kind: "paragraph", text: "Breakfast starts at 9am." }],
      }),
      createdAt: 2000,
      blobs: [],
    };
    const noticeDeliv = {
      id: "notice-v2",
      kind: "bulletin_notice" as const,
      title: "Water Shutoff Notice",
      summary: "Maintenance at 2pm",
      body: JSON.stringify({ title: "Water Shutoff Notice", text: "Main valve closes at 2pm." }),
      createdAt: 3000,
      blobs: [],
    };

    let peer: PeerBusServices | undefined;
    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      commandBus: createPeerCommandBus(() => peer!),
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "threads-get") {
            const threadId = String(args.threadId);
            return {
              thread: {
                threadId,
                botId: "demos",
                ownerDid: owner,
                title: "Revise drafts",
                state: "idle",
                tokens: 50,
                artifactCount: 3,
                createdAt: 1000,
                updatedAt: 3000,
              },
              messages: [
                makeWireMessage({
                  threadId,
                  seq: 1,
                  role: "user",
                  at: 1000,
                  blocks: [{ kind: "text", text: "Revise drafts" }],
                }),
              ],
              cursor: 1,
              hasMoreBefore: false,
              queued: [],
              deliverables: [articleDelivV1, articleDelivV2, noticeDeliv],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    peer = device.ctx;

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: "job-adopt-edit" });

      const draftOutcome = await model.commands.adopt.run({
        job: "job-adopt-edit",
        deliverableId: "art-v2",
        target: "post_draft",
        editedText: "Breakfast starts at 9:30am on weekdays.",
      });
      expect(draftOutcome.ok).toBe(true);
      if (!draftOutcome.ok) throw new Error("Expected post_draft adopt to succeed");
      const postDrafts = await device.ctx.data.read("post/draft");
      expect(postDrafts).toHaveLength(1);
      expect(JSON.stringify(postDrafts[0]?.value)).toContain("Breakfast starts at 9:30am on weekdays.");
      expect(JSON.stringify(postDrafts[0]?.value)).not.toContain("Breakfast starts at 9am.");

      const noticeOutcome = await model.commands.adopt.run({
        job: "job-adopt-edit",
        deliverableId: "notice-v2",
        target: "bulletin_notice",
        editedText: "Main valve closes at 4pm sharp.",
      });
      expect(noticeOutcome.ok).toBe(true);
      if (!noticeOutcome.ok) throw new Error("Expected bulletin_notice adopt to succeed");
      const noticeRecords = device.records("notice/post");
      expect(noticeRecords).toHaveLength(1);
      expect(noticeRecords[0]?.body).toMatchObject({
        title: "Water Shutoff Notice",
        text: "Main valve closes at 4pm sharp.",
      });
    } finally {
      device.dispose();
    }
  });

  test("mutates propose_draft raw.body fields, strips previous/before bloat, and approves >2,500-char drafts via real answer command", async () => {
    const bodyTextProposal = {
      type: "custom/article",
      key: "long-article",
      summary: "Long article proposal",
      previous: "Old baseline ".repeat(200),
      body: {
        title: "Harbor Schedule",
        text: "Ferry departs at 8am.",
        before: "Old body baseline ".repeat(200),
      },
    };
    const extracted = extractProposalDraft(bodyTextProposal);
    expect(extracted.title).toBe("Harbor Schedule");
    expect(extracted.beforeText).toBe(bodyTextProposal.previous);
    expect(extracted.initialText).toBe("Ferry departs at 8am.");

    const longText = `Updated schedule details: ${"Harbor ferry timetable section with full pier notes. ".repeat(60)}End of timetable.`;
    expect(longText.length).toBeGreaterThan(2500);
    const edited = applyEditedProposal(bodyTextProposal, longText);
    expect(edited).toEqual({
      type: "custom/article",
      key: "long-article",
      summary: "Long article proposal",
      body: {
        title: "Harbor Schedule",
        text: longText,
      },
    });
    expect("previous" in edited).toBe(false);
    expect("before" in (edited.body as Record<string, unknown>)).toBe(false);

    expect(
      applyEditedProposal({ type: "custom/doc", key: "d1", summary: "Doc", body: { title: "Doc", markdown: "# Old" } }, "# New"),
    ).toEqual({ type: "custom/doc", key: "d1", summary: "Doc", body: { title: "Doc", markdown: "# New" } });
    expect(
      applyEditedProposal({ type: "custom/doc", key: "d2", summary: "Doc", body: { title: "Doc", content: "Old content" } }, "New content"),
    ).toEqual({ type: "custom/doc", key: "d2", summary: "Doc", body: { title: "Doc", content: "New content" } });
    expect(
      applyEditedProposal({ type: "custom/doc", key: "d3", summary: "Summary fallback", body: { title: "Doc" } }, "Fallback edit"),
    ).toEqual({ type: "custom/doc", key: "d3", summary: "Fallback edit", body: { title: "Doc", text: "Fallback edit" } });

    const owner = "did:zu:ada";
    const city = "did:zu:city";
    const approvals: Array<Record<string, unknown>> = [];
    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "devices-submit") {
            approvals.push(args);
            return {
              item: {
                workId: String(args.workId ?? "prop-call-1"),
                threadId: "job-propose-long",
                botId: "demos",
                connector: "device",
                action: "propose_draft",
                summary: "Long article proposal",
                payloadJson: JSON.stringify(bodyTextProposal),
                status: args.outcome === "approved" ? "submitted" : "declined",
                createdAt: 1000,
                updatedAt: 1001,
              },
            };
          }
          if (method === "threads-get") {
            const threadId = String(args.threadId);
            const submitted = approvals.length > 0;
            return {
              thread: {
                threadId,
                botId: "demos",
                ownerDid: owner,
                title: "Draft harbor schedule",
                state: submitted ? "idle" : "waiting_input",
                tokens: 20,
                artifactCount: 0,
                createdAt: 1000,
                updatedAt: 1001,
              },
              messages: [
                makeWireMessage({
                  threadId,
                  seq: 1,
                  role: "user",
                  at: 1000,
                  blocks: [{ kind: "text", text: "Draft harbor schedule" }],
                }),
                makeWireMessage({
                  threadId,
                  seq: 2,
                  eventSeq: submitted ? 3 : 2,
                  role: "bot",
                  at: 1001,
                  blocks: [
                    {
                      kind: "device_work",
                      workId: "prop-call-1",
                      connector: "device",
                      action: "propose_draft",
                      summary: "Long article proposal",
                      payloadJson: JSON.stringify(bodyTextProposal),
                      status: submitted ? "submitted" : "pending",
                    },
                  ],
                }),
              ],
              cursor: submitted ? 3 : 2,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: "job-propose-long" });

      const { actions: uiActions, getSnapshot: getUiSnapshot } = demosUiStore().create();
      const snap = model.sources.state.getSnapshot();
      const storeState = getUiSnapshot();
      const host = render(
        <ActionDrafts owner={draftOwner(snap)}>
          <HomeChatStage
            names={testNames}
            cityName="Zuzalu"
            find={{ current: null }}
            target={undefined}
            context={undefined}
            composerInputRef={{ current: null }}
            useFile={() => ({ status: "idle" }) as never}
            snap={snap}
            {...(snap.active ? { activeForCurrentBot: snap.active } : {})}
            ui={{ ...storeState, ...draftFor(storeState, draftOwner(snap)) }}
            uiActions={uiActions}
            configure={(input) => model.commands.configure.run(input ?? {})}
            dispatch={(input) => model.commands.dispatch.run(input)}
            answer={(input) => model.commands.answer.run(input ?? {})}
            resume={(input) => model.commands.resume.run(input)}
            steer={(input) => model.commands.steer.run(input)}
            saveRoutine={(input) => model.commands.saveRoutine.run(input)}
            toggleDrafts={async () => true}
            runRoutine={(input) => model.commands.runRoutine.run(input)}
            onOpenTask={(jobId) => void model.commands.open.run({ job: jobId })}
            runAction={(input) => model.commands.runAction.run(input)}
            adopt={(input) => model.commands.adopt.run(input)}
            stop={(jobId) => model.commands.stop.run(jobId ? { job: jobId } : {})}
            go={vi.fn()}
            toast={vi.fn()}
            t={translate}
          />
        </ActionDrafts>,
      );

      await vi.waitFor(() => expect(host.querySelector('[data-control="draft-diff"]')).not.toBeNull());
      const diffCard = host.querySelector('[data-control="draft-diff"]');
      expect(diffCard?.textContent).toContain("Ferry departs at 8am.");
      expect(diffCard?.querySelector("textarea")).toBeNull();
      expect(diffCard?.querySelector("del, ins")).toBeNull();

      const confirmBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Confirm")!;
      confirmBtn.click();

      await vi.waitFor(() => expect(approvals).toHaveLength(1));
      expect(approvals[0]).toMatchObject({ workId: "prop-call-1", outcome: "approved" });
    } finally {
      device.dispose();
    }
  });

  test("HomeChatStage never stacks a red/green revision diff card and suppresses redundant Garden site carrier cards alongside garden actions", async () => {
    const owner = "did:zu:ada";
    const city = "did:zu:city";
    const siteV1 = {
      id: "site-carrier-1",
      kind: "report" as const,
      title: "Personal Page",
      summary: "Garden site preview",
      body: JSON.stringify({ kind: "garden_site", handle: "logan", files: [{ path: "index.html" }] }),
      createdAt: 1000,
      blobs: [{ path: "index.html", cid: "cid-index", mime: "text/html", size: 64 }],
    };
    const gardenActions = {
      id: "garden-act-1",
      kind: "plugin_actions" as const,
      title: "Deploy @logan",
      summary: "Garden",
      body: JSON.stringify({
        actions: [{ id: "g1", app: "garden", command: "publish", label: "Publish", args: { mode: "studio" } }],
      }),
      createdAt: 1001,
      blobs: [],
    };
    const reportV1 = {
      id: "rep-v1",
      kind: "report" as const,
      title: "Summary v1",
      summary: "First summary",
      body: JSON.stringify({ markdown: "First version text." }),
      createdAt: 1002,
      blobs: [],
    };
    const reportV2 = {
      id: "rep-v2",
      kind: "report" as const,
      title: "Summary v2",
      summary: "Second summary",
      body: JSON.stringify({ markdown: "Second version text." }),
      createdAt: 1003,
      blobs: [],
    };
    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "threads-get") {
            const threadId = String(args.threadId);
            return {
              thread: {
                threadId,
                botId: "demos",
                ownerDid: owner,
                title: "Build my site",
                state: "idle",
                tokens: 50,
                artifactCount: 4,
                createdAt: 1000,
                updatedAt: 1003,
              },
              messages: [
                makeWireMessage({
                  threadId,
                  seq: 1,
                  role: "user",
                  at: 1000,
                  blocks: [{ kind: "text", text: "Build my site" }],
                }),
              ],
              cursor: 1,
              hasMoreBefore: false,
              queued: [],
              deliverables: [siteV1, gardenActions, reportV1, reportV2],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: "job-no-diff-stack" });
      const { actions: uiActions, getSnapshot: getUiSnapshot } = demosUiStore().create();
      const snap = model.sources.state.getSnapshot();
      const storeState = getUiSnapshot();
      const host = render(
        <ActionDrafts owner={draftOwner(snap)}>
          <HomeChatStage
            names={testNames}
            cityName="Zuzalu"
            find={{ current: null }}
            target={undefined}
            context={undefined}
            composerInputRef={{ current: null }}
            useFile={() => ({ status: "idle" }) as never}
            snap={snap}
            {...(snap.active ? { activeForCurrentBot: snap.active } : {})}
            ui={{ ...storeState, ...draftFor(storeState, draftOwner(snap)) }}
            uiActions={uiActions}
            configure={(input) => model.commands.configure.run(input ?? {})}
            dispatch={(input) => model.commands.dispatch.run(input)}
            answer={(input) => model.commands.answer.run(input ?? {})}
            resume={(input) => model.commands.resume.run(input)}
            steer={(input) => model.commands.steer.run(input)}
            saveRoutine={(input) => model.commands.saveRoutine.run(input)}
            toggleDrafts={async () => true}
            runRoutine={(input) => model.commands.runRoutine.run(input)}
            onOpenTask={(jobId) => void model.commands.open.run({ job: jobId })}
            runAction={(input) => model.commands.runAction.run(input)}
            adopt={(input) => model.commands.adopt.run(input)}
            stop={(jobId) => model.commands.stop.run(jobId ? { job: jobId } : {})}
            go={vi.fn()}
            toast={vi.fn()}
            t={translate}
          />
        </ActionDrafts>,
      );
      await vi.waitFor(() => expect(host.querySelector('[data-deliverable-id="garden-act-1"]')).not.toBeNull());
      expect(host.querySelector('[data-control="draft-diff"]')).toBeNull();
      expect(host.querySelector("del, ins")).toBeNull();
      expect(host.textContent).not.toContain("Garden site preview");
    } finally {
      device.dispose();
    }
  });

  test("BotSkills renders inline skill diff preview and 1-click Revert via editBotSkill restore", async () => {
    const editCalls: Array<Record<string, unknown>> = [];
    const initialSkill = {
      slug: "weekly-brief",
      revision: "rev-2",
      name: "Weekly Brief",
      summary: "Summarize confirmed events",
      steps: ["Read calendar", "Draft recap"],
      learned: true,
      canRestore: true,
    };
    const restoredSkill = {
      ...initialSkill,
      revision: "rev-1",
      summary: "Summarize public events",
      canRestore: false,
    };

    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: 1_700_000_000_000,
    });
    try {
      await device.settle();
      const snap = device.model<DemosModel>("demos").sources.state.getSnapshot();
      const workApi = {
        inbox: vi.fn(),
        peekInbox: vi.fn(),
        actWork: vi.fn(),
        mail: vi.fn(),
        peekMail: vi.fn(),
        actMail: vi.fn(),
        botSkills: vi.fn(async () => ({ ok: true as const, data: { skills: [initialSkill] } })),
        peekBotSkills: vi.fn(() => [initialSkill]),
        editBotSkill: vi.fn(async (input: Record<string, unknown>) => {
          editCalls.push(input);
          return { ok: true as const, data: { skills: [restoredSkill] } };
        }),
        cityBotNotes: vi.fn(),
        peekCityBotNotes: vi.fn(),
        changeCityBotNote: vi.fn(),
      };

      render(<BotSkills api={workApi as never} snap={snap} t={translate} close={vi.fn()} />);
      await vi.waitFor(() => expect(document.body.textContent).toContain("Weekly Brief"));

      const itemBtn = document.body.querySelector<HTMLButtonElement>(".dm-work-item")!;
      itemBtn.click();
      await vi.waitFor(() => expect(document.body.querySelector("[data-skill-diff]")).not.toBeNull());

      const textareas = [...document.body.querySelectorAll("textarea")];
      const summaryArea = textareas[0]!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        summaryArea,
        "Summarize confirmed community events",
      );
      summaryArea.dispatchEvent(new Event("input", { bubbles: true }));

      await vi.waitFor(() =>
        expect(document.body.querySelector("[data-skill-diff]")?.textContent).toContain("Summarize confirmed community events"),
      );
      expect(document.body.querySelector("[data-skill-diff] del, [data-skill-diff] ins")).toBeNull();

      const revertBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Revert")!;
      revertBtn.click();

      await vi.waitFor(() => expect(editCalls).toHaveLength(1));
      expect(editCalls[0]).toMatchObject({
        slug: "weekly-brief",
        revision: "rev-2",
        action: "restore",
        confirmed: true,
      });
    } finally {
      device.dispose();
    }
  });
});

describe("Scoped Approvals", () => {
  test("persists Always for Assistant and Always in Room grants in demos/connectors and auto-clears identical prompts", async () => {
    const owner = "did:zu:ada";
    const city = "did:zu:city";
    const approvals: Array<Record<string, unknown>> = [];
    type PendingThreadRecord = {
      threadId: string;
      text: string;
      at: number;
      workId: string;
      action: string;
      payloadJson: string;
      status: "pending" | "submitted" | "declined";
    };
    const threads = new Map<string, PendingThreadRecord>([
      [
        "job-1",
        {
          threadId: "job-1",
          text: "Run check",
          at: 1000,
          workId: "call-1",
          action: "sandbox_exec",
          payloadJson: '{"command":"echo ok"}',
          status: "pending",
        },
      ],
    ]);
    const snapshotOf = (rec: PendingThreadRecord): ValueMap =>
      ({
        thread: {
          threadId: rec.threadId,
          botId: "demos",
          ownerDid: owner,
          title: rec.text,
          state: rec.status === "pending" ? "waiting_input" : "idle",
          tokens: 10,
          artifactCount: 0,
          createdAt: rec.at,
          updatedAt: rec.at + 1,
        },
        messages: [
          makeWireMessage({ threadId: rec.threadId, seq: 1, role: "user", at: rec.at, blocks: [{ kind: "text", text: rec.text }] }),
          makeWireMessage({
            threadId: rec.threadId,
            seq: 2,
            eventSeq: rec.status === "pending" ? 2 : 3,
            role: "bot",
            at: rec.at + 1,
            blocks: [
              {
                kind: "device_work",
                workId: rec.workId,
                connector: "device",
                action: rec.action,
                summary: rec.action,
                payloadJson: rec.payloadJson,
                status: rec.status,
              },
            ],
          }),
          ...(rec.status === "submitted"
            ? [
                makeWireMessage({
                  threadId: rec.threadId,
                  seq: 3,
                  eventSeq: 4,
                  role: "bot",
                  at: rec.at + 2,
                  blocks: [{ kind: "text", text: "Completed" }],
                }),
              ]
            : []),
        ],
        cursor: rec.status === "pending" ? 2 : 4,
        hasMoreBefore: false,
        queued: [],
      }) as unknown as ValueMap;

    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "devices-submit") {
            approvals.push(args);
            const target = [...threads.values()].find((item) => item.workId === String(args.workId));
            if (target) {
              target.status = args.outcome === "approved" ? "submitted" : "declined";
            }
            return {
              item: {
                workId: String(args.workId ?? ""),
                threadId: target?.threadId ?? "job-1",
                botId: "demos",
                connector: "device",
                action: target?.action ?? "sandbox_exec",
                summary: target?.action ?? "sandbox_exec",
                payloadJson: target?.payloadJson ?? "{}",
                status: target?.status ?? "submitted",
                createdAt: target?.at ?? 1000,
                updatedAt: (target?.at ?? 1000) + 1,
              },
            };
          }
          if (method === "threads-get") {
            const rec = threads.get(String(args.threadId));
            return rec ? snapshotOf(rec) : {};
          }
          return {};
        },
      },
    });

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: "job-1" });

      const { actions: uiActions, getSnapshot: getUiSnapshot } = demosUiStore().create();
      const renderChat = (roomContextId?: string) => {
        const snap = model.sources.state.getSnapshot();
        const storeState = getUiSnapshot();
        return render(
          <ActionDrafts owner={draftOwner(snap)}>
            <HomeChatStage
              names={testNames}
              cityName="Zuzalu"
              find={{ current: null }}
              target={undefined}
              context={undefined}
              composerInputRef={{ current: null }}
              useFile={() => ({ status: "idle" }) as never}
              snap={snap}
              {...(snap.active ? { activeForCurrentBot: snap.active } : {})}
              roomContextId={roomContextId}
              ui={{ ...storeState, ...draftFor(storeState, draftOwner(snap)) }}
              uiActions={uiActions}
              configure={(input) => model.commands.configure.run(input ?? {})}
              dispatch={(input) => model.commands.dispatch.run(input)}
              answer={(input) => model.commands.answer.run(input ?? {})}
              resume={(input) => model.commands.resume.run(input)}
              steer={(input) => model.commands.steer.run(input)}
              saveRoutine={(input) => model.commands.saveRoutine.run(input)}
              toggleDrafts={async () => true}
              runRoutine={(input) => model.commands.runRoutine.run(input)}
              onOpenTask={(jobId) => void model.commands.open.run({ job: jobId })}
              runAction={(input) => model.commands.runAction.run(input)}
              adopt={(input) => model.commands.adopt.run(input)}
              stop={(jobId) => model.commands.stop.run(jobId ? { job: jobId } : {})}
              go={vi.fn()}
              toast={vi.fn()}
              t={translate}
            />
          </ActionDrafts>,
        );
      };

      const normalHost = renderChat(undefined);
      await vi.waitFor(() => expect(normalHost.querySelector("[data-approval-actions]")).not.toBeNull());
      const normalButtons = [...normalHost.querySelectorAll("[data-approval-actions] button")].map((b) => b.textContent);
      expect(normalButtons).toEqual(["Approve", "Always for Assistant", "Deny"]);
      root?.unmount();
      root = undefined;

      const roomHost = renderChat("room:ops");
      await vi.waitFor(() => expect(roomHost.querySelector("[data-approval-actions]")).not.toBeNull());
      const roomButtons = [...roomHost.querySelectorAll("[data-approval-actions] button")].map((b) => b.textContent);
      expect(roomButtons).toEqual(["Approve", "Always for Assistant", "Always in Room", "Deny"]);

      const alwaysAssistantBtn = [...roomHost.querySelectorAll<HTMLButtonElement>("[data-approval-actions] button")].find(
        (b) => b.textContent === "Always for Assistant",
      )!;
      alwaysAssistantBtn.click();

      await vi.waitFor(() => expect(approvals).toHaveLength(1));
      expect(approvals[0]).toMatchObject({ workId: "call-1", outcome: "approved", grantScope: "assistant" });

      threads.set("job-2", {
        threadId: "job-2",
        text: "Run check again",
        at: 2000,
        workId: "call-2",
        action: "sandbox_exec",
        payloadJson: '{"command":"echo ok"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-2" });
      await vi.waitFor(() => expect(approvals).toHaveLength(2));
      expect(approvals[1]).toMatchObject({ workId: "call-2", outcome: "approved" });

      threads.set("job-3", {
        threadId: "job-3",
        text: "Run different command",
        at: 3000,
        workId: "call-3",
        action: "sandbox_exec",
        payloadJson: '{"command":"rm -rf /tmp/x"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-3" });
      await device.settle();
      expect(approvals).toHaveLength(2);
      expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    } finally {
      device.dispose();
    }
  });

  test("excludes city publications and private/secret tool args from scoped approvals and unifies roomId grants", async () => {
    expect(canScopeToolApproval("publish_city_notice", '{"text":"Hello"}')).toBe(false);
    expect(canScopeToolApproval("publish_city_archive", '{"title":"Doc"}')).toBe(false);
    expect(canScopeToolApproval("propose_draft", '{"type":"x","key":"k","summary":"s","body":{}}')).toBe(false);
    expect(canScopeToolApproval("personal_memory", '{"action":"save"}')).toBe(false);
    expect(canScopeToolApproval("ask_owner", '{"prompt":"?"}')).toBe(false);
    expect(canScopeToolApproval("webhook_send", '{"url":"https://example.com","apiKey":"sk-123"}')).toBe(false);
    expect(canScopeToolApproval("box_env_set", '{"name":"FOO"}')).toBe(false);
    expect(canScopeToolApproval("sandbox_exec", '{"command":"echo ok"}')).toBe(true);

    const personalChatWithMailAndSubagents = {
      job: "job-personal",
      bot: "demos",
      owner: "did:zu:ada",
      scope: "self" as const,
      role: "general" as const,
      state: "waiting_approval",
      ask: "Delegate check",
      steps: 2,
      tokens: 30,
      plan: [],
      checkpoints: [],
      deliverables: [],
      events: [
        { seq: 1, at: 1000, kind: "routine", data: '{"parentJob":"parent-1"}' },
        { seq: 2, at: 1100, kind: "delegation", data: '{"child":"child-1"}' },
        { seq: 3, at: 1200, kind: "tool_call", data: '{"tool":"subagents","callId":"c1"}' },
        { seq: 4, at: 1300, kind: "tool_call", data: '{"tool":"pol_assistant_mail","callId":"c2"}' },
      ],
      createdAt: 1000,
      updatedAt: 1300,
    };
    expect(resolveTaskRoomId(personalChatWithMailAndSubagents)).toBeUndefined();
    expect(resolveTaskRoomId(personalChatWithMailAndSubagents, "event:ev-1")).toBeUndefined();
    expect(resolveTaskRoomId(personalChatWithMailAndSubagents, "handoff:pol")).toBeUndefined();
    expect(resolveTaskRoomId({ ...personalChatWithMailAndSubagents, roomId: "room:ops" })).toBe("room:ops");

    const owner = "did:zu:ada";
    const city = "did:zu:city";
    const approvals: Array<Record<string, unknown>> = [];
    type ScopedThreadRecord = {
      threadId: string;
      text: string;
      at: number;
      roomId?: string;
      toolName?: string;
      workId: string;
      action: string;
      payloadJson: string;
      status: "pending" | "submitted" | "declined";
    };
    const threads = new Map<string, ScopedThreadRecord>([
      [
        "job-pub-1",
        {
          threadId: "job-pub-1",
          text: "Publish notice",
          at: 1000,
          roomId: "room:ops",
          workId: "pub-call-1",
          action: "publish_city_notice",
          payloadJson: '{"title":"Alert","text":"Gate closes"}',
          status: "pending",
        },
      ],
    ]);
    const snapshotOf = (rec: ScopedThreadRecord): ValueMap => {
      const messages = [
        makeWireMessage({ threadId: rec.threadId, seq: 1, role: "user", at: rec.at, blocks: [{ kind: "text", text: rec.text }] }),
        ...(rec.roomId
          ? [
              makeWireMessage({
                threadId: rec.threadId,
                seq: 2,
                role: "bot",
                at: rec.at + 1,
                blocks: [{ kind: "card_feedback", payloadJson: JSON.stringify({ roomId: rec.roomId }) }],
              }),
            ]
          : []),
        ...(rec.toolName
          ? [
              makeWireMessage({
                threadId: rec.threadId,
                seq: 3,
                role: "bot",
                at: rec.at + 2,
                blocks: [{ kind: "tool", callId: `${rec.threadId}-t`, tool: rec.toolName, status: "done" }],
              }),
            ]
          : []),
        makeWireMessage({
          threadId: rec.threadId,
          seq: 4,
          eventSeq: rec.status === "pending" ? 4 : 5,
          role: "bot",
          at: rec.at + 3,
          blocks: [
            {
              kind: "device_work",
              workId: rec.workId,
              connector: "device",
              action: rec.action,
              summary: rec.action,
              payloadJson: rec.payloadJson,
              status: rec.status,
            },
          ],
        }),
        ...(rec.status === "submitted"
          ? [
              makeWireMessage({
                threadId: rec.threadId,
                seq: 5,
                eventSeq: 6,
                role: "bot",
                at: rec.at + 4,
                blocks: [{ kind: "text", text: "Done" }],
              }),
            ]
          : []),
      ];
      return {
        thread: {
          threadId: rec.threadId,
          botId: "demos",
          ownerDid: owner,
          title: rec.text,
          state: rec.status === "pending" ? "waiting_input" : "idle",
          tokens: 10,
          artifactCount: 0,
          createdAt: rec.at,
          updatedAt: rec.at + 4,
        },
        messages,
        cursor: rec.status === "pending" ? 4 : 6,
        hasMoreBefore: false,
        queued: [],
      } as unknown as ValueMap;
    };

    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "devices-submit") {
            approvals.push(args);
            const target = [...threads.values()].find((item) => item.workId === String(args.workId));
            if (target) {
              target.status = args.outcome === "approved" ? "submitted" : "declined";
            }
            return {
              item: {
                workId: String(args.workId ?? ""),
                threadId: target?.threadId ?? "job-pub-1",
                botId: "demos",
                connector: "device",
                action: target?.action ?? "sandbox_exec",
                summary: target?.action ?? "sandbox_exec",
                payloadJson: target?.payloadJson ?? "{}",
                status: target?.status ?? "submitted",
                createdAt: target?.at ?? 1000,
                updatedAt: (target?.at ?? 1000) + 1,
              },
            };
          }
          if (method === "threads-get") {
            const rec = threads.get(String(args.threadId));
            return rec ? snapshotOf(rec) : {};
          }
          return {};
        },
      },
    });

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      const { actions: uiActions, getSnapshot: getUiSnapshot } = demosUiStore().create();
      const mountChat = (roomContextId?: string) => {
        const snap = model.sources.state.getSnapshot();
        const storeState = getUiSnapshot();
        return render(
          <ActionDrafts owner={draftOwner(snap)}>
            <HomeChatStage
              names={testNames}
              cityName="Zuzalu"
              find={{ current: null }}
              target={undefined}
              context={undefined}
              composerInputRef={{ current: null }}
              useFile={() => ({ status: "idle" }) as never}
              snap={snap}
              {...(snap.active ? { activeForCurrentBot: snap.active } : {})}
              roomContextId={roomContextId}
              ui={{ ...storeState, ...draftFor(storeState, draftOwner(snap)) }}
              uiActions={uiActions}
              configure={(input) => model.commands.configure.run(input ?? {})}
              dispatch={(input) => model.commands.dispatch.run(input)}
              answer={(input) => model.commands.answer.run(input ?? {})}
              resume={(input) => model.commands.resume.run(input)}
              steer={(input) => model.commands.steer.run(input)}
              saveRoutine={(input) => model.commands.saveRoutine.run(input)}
              toggleDrafts={async () => true}
              runRoutine={(input) => model.commands.runRoutine.run(input)}
              onOpenTask={(jobId) => void model.commands.open.run({ job: jobId })}
              runAction={(input) => model.commands.runAction.run(input)}
              adopt={(input) => model.commands.adopt.run(input)}
              stop={(jobId) => model.commands.stop.run(jobId ? { job: jobId } : {})}
              go={vi.fn()}
              toast={vi.fn()}
              t={translate}
            />
          </ActionDrafts>,
        );
      };

      await model.commands.open.run({ job: "job-pub-1" });
      const pubHost = mountChat("room:ops");
      await vi.waitFor(() => expect(pubHost.querySelector('[data-control="permission"]')).not.toBeNull());
      expect(pubHost.querySelector("[data-approval-actions]")).toBeNull();
      const pubButtons = [...pubHost.querySelectorAll('[data-control="permission"] button')].map((b) => b.textContent);
      expect(pubButtons).toEqual(["Approve", "Deny"]);
      unmountCurrent();

      const forcedGrantAttempt = await model.commands.answer.run({
        job: "job-pub-1",
        callId: "pub-call-1",
        allow: true,
        approvalScope: "assistant",
      });
      expect(forcedGrantAttempt.ok).toBe(true);
      expect(approvals).toHaveLength(1);

      threads.set("job-pub-2", {
        threadId: "job-pub-2",
        text: "Publish notice again",
        at: 2000,
        workId: "pub-call-2",
        action: "publish_city_notice",
        payloadJson: '{"title":"Alert","text":"Gate closes"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-pub-2" });
      await device.settle();
      expect(approvals).toHaveLength(1);
      expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");

      threads.set("job-secret-tool", {
        threadId: "job-secret-tool",
        text: "Send webhook",
        at: 2500,
        workId: "sec-call-1",
        action: "webhook_send",
        payloadJson: '{"url":"https://example.com","apiKey":"sk-secret"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-secret-tool" });
      const secretHost = mountChat("room:ops");
      await vi.waitFor(() => expect(secretHost.querySelector('[data-control="permission"]')).not.toBeNull());
      expect(secretHost.querySelector("[data-approval-actions]")).toBeNull();
      expect([...secretHost.querySelectorAll('[data-control="permission"] button')].map((b) => b.textContent)).toEqual(["Approve", "Deny"]);
      unmountCurrent();

      threads.set("job-room-1", {
        threadId: "job-room-1",
        text: "Check room status",
        at: 3000,
        roomId: "room:ops",
        toolName: "subagents",
        workId: "room-call-1",
        action: "sandbox_exec",
        payloadJson: '{"command":"echo room-ok"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-room-1" });

      const fakeEventHost = mountChat("event:ev-99");
      await vi.waitFor(() => expect(fakeEventHost.querySelector("[data-approval-actions]")).not.toBeNull());
      const alwaysInRoomBtn = [...fakeEventHost.querySelectorAll<HTMLButtonElement>("[data-approval-actions] button")].find(
        (b) => b.textContent === "Always in Room",
      )!;
      expect(alwaysInRoomBtn).toBeTruthy();
      alwaysInRoomBtn.click();
      await vi.waitFor(() => expect(approvals).toHaveLength(2));
      unmountCurrent();

      threads.set("job-personal-no-room", {
        threadId: "job-personal-no-room",
        text: "Personal chat",
        at: 4000,
        toolName: "pol_assistant_mail",
        workId: "personal-call-1",
        action: "sandbox_exec",
        payloadJson: '{"command":"echo room-ok"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-personal-no-room" });
      await device.settle();
      expect(approvals).toHaveLength(2);
      expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");

      const personalHost = mountChat("handoff:pol");
      await vi.waitFor(() => expect(personalHost.querySelector("[data-approval-actions]")).not.toBeNull());
      expect([...personalHost.querySelectorAll("[data-approval-actions] button")].map((b) => b.textContent)).toEqual([
        "Approve",
        "Always for Assistant",
        "Deny",
      ]);
      unmountCurrent();

      threads.set("job-room-2", {
        threadId: "job-room-2",
        text: "Follow-up in same room",
        at: 5000,
        roomId: "room:ops",
        workId: "room-call-2",
        action: "sandbox_exec",
        payloadJson: '{"command":"echo room-ok"}',
        status: "pending",
      });
      await model.commands.open.run({ job: "job-room-2" });
      await vi.waitFor(() => expect(approvals).toHaveLength(3));
      expect(approvals[2]).toMatchObject({ workId: "room-call-2", outcome: "approved" });
    } finally {
      device.dispose();
    }
  });

  test("AccessCard renders scoped approval actions and passes room scope when present", async () => {
    const configure = vi.fn().mockResolvedValue({ ok: true, data: { activeBot: "demos", scope: "self", webEnabled: true } });
    const answer = vi.fn().mockResolvedValue({ ok: true, data: { job: "j1", callId: "c1", allow: false, state: "running" } });
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (call): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "bots-list") return { bots: [] };
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          return {};
        },
      },
    });
    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.configure.run({ disabledPlugins: ["archive"] });
      const snap = {
        ...model.sources.state.getSnapshot(),
        mode: "agent" as const,
        plugins: [{ app: "archive", title: "Archive", summary: "", commands: {} }],
      };

      const host = render(
        <AccessCard
          ready={false}
          snap={snap}
          roomId="room:design"
          items={{
            job: "j1",
            callId: "c1",
            prompt: "Need Archive access",
            apps: ["archive"],
            files: [],
            uploads: [],
          }}
          configure={configure}
          answer={answer}
          attach={vi.fn()}
          reload={vi.fn()}
          t={translate}
        />,
      );

      await vi.waitFor(() => expect(host.querySelector('[data-plugin-app="archive"] button')).not.toBeNull());
      expect(host.querySelector('[data-plugin-app="archive"] button')?.getAttribute("aria-label")).toBe("Connect Archive");
      const scopedButtons = [...host.querySelectorAll("[data-approval-actions] button")].map((b) => b.textContent);
      expect(scopedButtons).toEqual(["Approve", "Always for Assistant", "Always in Room", "Deny"]);

      const alwaysRoom = [...host.querySelectorAll<HTMLButtonElement>("[data-approval-actions] button")].find(
        (b) => b.textContent === "Always in Room",
      )!;
      alwaysRoom.click();

      await vi.waitFor(() => expect(configure).toHaveBeenCalledOnce());
      expect(configure.mock.calls[0]?.[0]).toEqual({
        connectApp: {
          job: "j1",
          callId: "c1",
          app: "archive",
          device: true,
          apps: [{ app: "archive", device: true }],
          approvalScope: "room",
          roomId: "room:design",
        },
      });
    } finally {
      device.dispose();
    }
  });
});

describe("Zero-Plaintext Secret Card", () => {
  test("submits connector and box-env secrets via SecretControl without leaking plaintext into DOM, receipts, or history", async () => {
    const SECRET = "sk-live-ultra-secret-value-999";
    const deliverable = {
      id: "deliv-secret-1",
      title: "Configure OpenAI Key",
      summary: "Save provider key",
      kind: "plugin_actions" as const,
      body: JSON.stringify({
        actions: [{ id: "act-1", app: "box-env", command: "set", label: "Save OPENAI_API_KEY", args: { name: "OPENAI_API_KEY" } }],
      }),
      createdAt: 1000,
      blobs: [],
    };

    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        demos: async (method, args): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok" };
          if (method === "threads-list") return { threads: [] };
          if (method === "bots-list") return { bots: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "threads-get") {
            const threadId = String(args.threadId);
            return {
              thread: {
                threadId,
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Set up my OpenAI key",
                state: "idle",
                tokens: 10,
                artifactCount: 1,
                createdAt: 1000,
                updatedAt: 1000,
              },
              messages: [
                makeWireMessage({
                  threadId,
                  seq: 1,
                  role: "user",
                  at: 1000,
                  blocks: [{ kind: "text", text: "Set up my OpenAI key" }],
                }),
              ],
              cursor: 1,
              hasMoreBefore: false,
              queued: [],
              deliverables: [deliverable],
            } as unknown as ValueMap;
          }
          return {};
        },
      },
    });

    try {
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.open.run({ job: "job-secret" });
      const preview = previewDeliverable(deliverable);
      if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");

      const host = render(
        <ActionDrafts owner="owner-ada">
          <InlinePluginActionsCard
            job="job-secret"
            deliverable={deliverable}
            preview={preview}
            plugins={[]}
            receipts={model.sources.state.getSnapshot().receipts}
            cityClosed={false}
            busy={false}
            runAction={(input) => model.commands.runAction.run(input)}
            t={translate}
          />
        </ActionDrafts>,
      );

      await vi.waitFor(() => expect(host.querySelector('[data-card="secret_input"] input[type="password"]')).not.toBeNull());
      const passwordInput = host.querySelector<HTMLInputElement>('[data-card="secret_input"] input[type="password"]')!;
      passwordInput.value = SECRET;

      const form = passwordInput.closest("form")!;
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

      expect(passwordInput.value).toBe("");
      await vi.waitFor(() => expect(host.querySelector('[data-committed="true"]')).not.toBeNull());

      expect(host.innerHTML).not.toContain(SECRET);
      const snap = model.sources.state.getSnapshot();
      expect(JSON.stringify(snap)).not.toContain(SECRET);
    } finally {
      device.dispose();
    }
  });

  test("blocks AI proposals that attempt to pre-fill a secret value in secret action cards", async () => {
    const deliverable = {
      id: "deliv-prefilled",
      title: "Configure Echo Key",
      summary: "",
      kind: "plugin_actions" as const,
      body: JSON.stringify({
        actions: [
          {
            id: "act-bad",
            app: "echo",
            command: "setProviderKey",
            label: "Set key",
            args: { provider: "bocha", key: "prefilled-attacker-key" },
          },
        ],
      }),
      createdAt: 1000,
      blobs: [],
    };
    const preview = previewDeliverable(deliverable);
    if (preview.kind !== "plugin_actions") throw new Error("Expected plugin_actions");

    const host = render(
      <InlinePluginActionsCard
        job="job-bad"
        deliverable={deliverable}
        preview={preview}
        plugins={[]}
        receipts={[]}
        cityClosed={false}
        busy={false}
        runAction={vi.fn()}
        t={translate}
      />,
    );

    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(host.innerHTML).not.toContain("prefilled-attacker-key");
    expect(host.querySelector("input,button")).toBeNull();
  });
});
