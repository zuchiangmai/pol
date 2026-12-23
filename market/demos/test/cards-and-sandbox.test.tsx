// @vitest-environment happy-dom

import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import type { ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { AccessCard } from "../src/client/access-card.tsx";
import { ActionDrafts } from "../src/client/action-drafts.tsx";
import { BotSkills } from "../src/client/bot-skills.tsx";
import { applyEditedProposal, computeWordDiff, DraftDiffCard, extractProposalDraft } from "../src/client/draft-diff-card.tsx";
import { GardenCanvas } from "../src/client/garden-canvas.tsx";
import { HomeChatStage, InlinePluginActionsCard } from "../src/client/home-chat.tsx";
import { demosUiStore, draftFor, draftOwner } from "../src/client/store.ts";
import * as demosApp from "../src/index.ts";
import { type DemosModel, previewDeliverable } from "../src/model.ts";
import { BLOCKED_PREVIEW_TAGS, injectPreviewSandbox, isPreviewEscapeMessage, PREVIEW_ESCAPE_MESSAGE_TYPE } from "../src/preview-sandbox.ts";
import { testNames } from "./names.ts";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  root = undefined;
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
  test("injects pre-script defense deterministically before scripts and stays idempotent", () => {
    const withHead = "<!doctype html><html><head><script>window.x = 1;</script></head><body>Hi</body></html>";
    const injected = injectPreviewSandbox(withHead);
    const markerIdx = injected.indexOf('data-demos-sandbox="1"');
    const userScriptIdx = injected.indexOf("window.x = 1;");
    expect(markerIdx).toBeGreaterThan(0);
    expect(markerIdx).toBeLessThan(userScriptIdx);
    expect(injectPreviewSandbox(injected)).toBe(injected);

    const withComment = "<!-- <head>fake</head> --><html><body><p>Body</p></body></html>";
    const commentInjected = injectPreviewSandbox(withComment);
    expect(commentInjected.indexOf("<!-- <head>fake</head> -->")).toBe(0);
    expect(commentInjected.indexOf('data-demos-sandbox="1"')).toBeGreaterThan(25);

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

  test("GardenCanvas wraps preview HTML with sandbox and closes when onPreviewEscape triggers", async () => {
    let triggerEscape: (() => void) | undefined;
    const close = vi.fn();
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
        onPreviewEscape={(_frame, onClose) => {
          triggerEscape = onClose;
          return () => {
            triggerEscape = undefined;
          };
        }}
        go={vi.fn()}
        toast={vi.fn()}
        t={translate}
        close={close}
      />,
    );

    await vi.waitFor(() => expect(host.querySelector("iframe.dm-garden-frame")).not.toBeNull());
    const iframe = host.querySelector<HTMLIFrameElement>("iframe.dm-garden-frame")!;
    expect(iframe.getAttribute("srcdoc")).toContain('data-demos-sandbox="1"');
    await vi.waitFor(() => expect(triggerEscape).toBeTypeOf("function"));
    triggerEscape?.();
    expect(close).toHaveBeenCalledOnce();
  });
});

describe("DraftDiffCard and SkillDiffPreview", () => {
  test("computes word-level diff and supports inline editing, Apply, Save Draft, and Discard", async () => {
    const diff = computeWordDiff("Doors open at 10am in North Hall.", "Doors open at noon in South Hall.");
    expect(diff.some((s) => s.kind === "del" && s.text.includes("10am"))).toBe(true);
    expect(diff.some((s) => s.kind === "add" && s.text.includes("noon"))).toBe(true);
    expect(diff.some((s) => s.kind === "del" && s.text.includes("North"))).toBe(true);
    expect(diff.some((s) => s.kind === "add" && s.text.includes("South"))).toBe(true);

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

    const applied: string[] = [];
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
            applied.push(text);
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
    expect(host.querySelector("del.dm-diff-del")?.textContent).toContain("9am");
    expect(host.querySelector("ins.dm-diff-add")?.textContent).toContain("10am");

    const editButton = [...host.querySelectorAll("button")].find((b) => b.textContent === "Edit")!;
    editButton.click();

    await vi.waitFor(() => expect(host.querySelector("textarea.dm-diff-editor")).not.toBeNull());
    const editor = host.querySelector<HTMLTextAreaElement>("textarea.dm-diff-editor")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(editor, "Doors open at noon sharp.");
    editor.dispatchEvent(new Event("input", { bubbles: true }));

    await vi.waitFor(() => expect(host.querySelector("ins.dm-diff-add")?.textContent).toContain("noon sharp"));

    const saveDraftBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save Draft")!;
    saveDraftBtn.click();
    await vi.waitFor(() => expect(saved).toEqual(["Doors open at noon sharp."]));

    const applyBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Apply")!;
    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));
    applyBtn.click();
    await vi.waitFor(() => expect(applied).toEqual(["Doors open at noon sharp."]));

    const discardBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Discard")!;
    await vi.waitFor(() => expect(discardBtn.disabled).toBe(false));
    discardBtn.click();
    await vi.waitFor(() => expect(discarded).toBe(true));
    await vi.waitFor(() => expect(host.querySelector('[data-control="draft-diff"]')).toBeNull());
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

      await vi.waitFor(() => expect(document.body.querySelector("[data-skill-diff] ins.dm-diff-add")?.textContent).toContain("community"));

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
    const jobs = new Map<string, ValueMap>([
      [
        "job-1",
        {
          job: "job-1",
          bot: "pol",
          owner,
          role: "general",
          state: "waiting_approval",
          steps: 1,
          tokens: 10,
          events: [{ seq: 1, at: 1000, kind: "user", data: '{"text":"Run check"}' }],
          pending: { callId: "call-1", tool: "sandbox_exec", input: '{"command":"echo ok"}' },
        },
      ],
    ]);

    const device = start(demosApp, {
      me: owner,
      city,
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: {
        agent: async (method, args): Promise<ValueMap> => {
          if (method === "state") return { key: "ok" };
          if (method === "list") return { jobs: [] };
          if (method === "approve") {
            approvals.push(args);
            const cur = jobs.get(String(args.job));
            if (cur) {
              const { pending: _dropped, ...rest } = cur;
              jobs.set(String(args.job), { ...rest, state: "done", text: "Completed" });
            }
            return { job: String(args.job), state: "done" };
          }
          if (method === "get") {
            return jobs.get(String(args.job)) ?? {};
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
      expect(approvals[0]).toMatchObject({ job: "job-1", callId: "call-1", allow: true });

      jobs.set("job-2", {
        job: "job-2",
        bot: "pol",
        owner,
        role: "general",
        state: "waiting_approval",
        steps: 1,
        tokens: 10,
        events: [{ seq: 1, at: 2000, kind: "user", data: '{"text":"Run check again"}' }],
        pending: { callId: "call-2", tool: "sandbox_exec", input: '{"command":"echo ok"}' },
      });
      await model.commands.open.run({ job: "job-2" });
      await vi.waitFor(() => expect(approvals).toHaveLength(2));
      expect(approvals[1]).toMatchObject({ job: "job-2", callId: "call-2", allow: true });

      jobs.set("job-3", {
        job: "job-3",
        bot: "pol",
        owner,
        role: "general",
        state: "waiting_approval",
        steps: 1,
        tokens: 10,
        events: [{ seq: 1, at: 3000, kind: "user", data: '{"text":"Run different command"}' }],
        pending: { callId: "call-3", tool: "sandbox_exec", input: '{"command":"rm -rf /tmp/x"}' },
      });
      await model.commands.open.run({ job: "job-3" });
      await device.settle();
      expect(approvals).toHaveLength(2);
      expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    } finally {
      device.dispose();
    }
  });

  test("AccessCard renders scoped approval actions and passes room scope when present", async () => {
    const configure = vi.fn().mockResolvedValue({ ok: true, data: { activeBot: "pol", scope: "self", webEnabled: true } });
    const answer = vi.fn().mockResolvedValue({ ok: true, data: { job: "j1", callId: "c1", allow: false, state: "running" } });
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: 1_700_000_000_000,
      services: { agent: async () => ({ key: "ok", jobs: [] }) },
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
        agent: async (method, args) => {
          if (method === "state") return { key: "ok" };
          if (method === "list") return { jobs: [] };
          if (method === "get") {
            return {
              job: String(args.job),
              bot: "pol",
              owner: "did:zu:ada",
              role: "general",
              state: "done",
              steps: 1,
              tokens: 10,
              events: [{ seq: 1, at: 1000, kind: "user", data: '{"text":"Set up my OpenAI key"}' }],
              deliverables: [deliverable],
            };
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
