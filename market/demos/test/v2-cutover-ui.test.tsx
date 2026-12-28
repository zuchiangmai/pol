// @vitest-environment happy-dom

import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { ActionReceipt } from "../src/client/action-review.tsx";
import { stageBytesAttachment } from "../src/client/attachment-input.tsx";
import { HomeComposer } from "../src/client/composer.tsx";
import { demosUiStore, draftFor } from "../src/client/store.ts";
import { DEFAULT_PERSONAL_BOTS, type DemosSnapshot } from "../src/model.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const NOW = 1_700_000_000_000;

test("7-day expired, user declined, and sign_failed approval receipts render distinctly in ActionReceipt", () => {
  const box = document.createElement("div");
  const root = createRoot(box);
  try {
    flushSync(() =>
      root.render(
        <div>
          <ActionReceipt
            turn={{
              id: "p1",
              kind: "permission_card",
              seq: 1,
              at: NOW,
              variant: "approval",
              tool: "records_publish",
              title: "Expired publish",
              summary: "",
              status: "expired",
            }}
            city={CITY}
            cityName="ZuChiangMai"
            t={(k) => k}
          />
          <ActionReceipt
            turn={{
              id: "p2",
              kind: "permission_card",
              seq: 2,
              at: NOW,
              variant: "approval",
              tool: "records_publish",
              title: "Declined publish",
              summary: "",
              status: "denied",
            }}
            city={CITY}
            cityName="ZuChiangMai"
            t={(k) => k}
          />
          <ActionReceipt
            turn={{
              id: "p3",
              kind: "permission_card",
              seq: 3,
              at: NOW,
              variant: "approval",
              tool: "records_publish",
              title: "Failed sign",
              summary: "Passkey cancelled",
              status: "sign_failed",
            }}
            city={CITY}
            cityName="ZuChiangMai"
            t={(k) => k}
          />
        </div>,
      ),
    );
    const expiredCard = box.querySelector('[data-status="expired"]');
    const deniedCard = box.querySelector('[data-status="denied"]');
    const failedCard = box.querySelector('[data-status="sign_failed"]');
    expect(expiredCard?.textContent).toContain("Not Confirmed");
    expect(expiredCard?.textContent).toContain("No parked question or approval request was found.");
    expect(expiredCard?.textContent).not.toContain("Denied");
    expect(deniedCard?.textContent).toContain("Denied");
    expect(failedCard?.textContent).toContain("Failed");
    expect(failedCard?.textContent).toContain("Passkey cancelled");
  } finally {
    root.unmount();
  }
});

test("F2 UI: HomeComposer chunks >4 MiB binary files via uploadAttachment and passes finalized artifactId to dispatch", async () => {
  const chunkLimit = 4 * 1024 * 1024;
  const bigBytes = new Uint8Array(chunkLimit + 1024);
  bigBytes.fill(0x5a);
  const staged = stageBytesAttachment({ name: "large-deck.bin", mime: "application/octet-stream", bytes: bigBytes });

  const uploadCalls: Array<{ offset?: number; done?: boolean; bot?: string; size: number }> = [];
  const uploadAttachment = vi.fn(
    async (input: {
      name: string;
      mime: string;
      bytes: Uint8Array;
      bot?: string;
      offset?: number;
      totalSize?: number;
      done?: boolean;
      uploadId?: string;
    }) => {
      uploadCalls.push({
        ...(input.offset !== undefined ? { offset: input.offset } : {}),
        ...(input.done !== undefined ? { done: input.done } : {}),
        ...(input.bot !== undefined ? { bot: input.bot } : {}),
        size: input.bytes.byteLength,
      });
      const nextOffset = (input.offset ?? 0) + input.bytes.byteLength;
      const complete = input.done !== false;
      return {
        ok: true as const,
        data: {
          uploadId: input.uploadId ?? "up_chunk_1",
          ...(complete ? { artifactId: "art_final_1" } : {}),
          size: nextOffset,
          mime: input.mime,
          offset: nextOffset,
          complete,
        },
      };
    },
  );
  const dispatch = vi.fn(async () => ({
    ok: true as const,
    data: {
      job: "thr_1",
      bot: "demos",
      state: "running",
      mode: "agent" as const,
      owner: ALICE,
      scope: "self" as const,
      role: "general" as const,
    },
  }));

  const defaultBot = DEFAULT_PERSONAL_BOTS[0]!;
  const snap: DemosSnapshot = {
    ready: true,
    me: ALICE,
    city: CITY,
    canManageCity: false,
    canUseAssistant: true,
    cityClosed: false,
    mode: "agent",
    connection: "ready",
    scope: "self",
    busy: false,
    webEnabled: true,
    bots: [defaultBot],
    deletedBots: [],
    managedBotIds: [],
    activeBot: defaultBot,
    disabledPlugins: [],
    pinnedBots: [],
    hiddenBots: [],
    unreadBots: [],
    botOrder: [],
    botGroups: {},
    plugins: [],
    tasks: [],
    libraryTasks: [],
    starredItems: [],
    receipts: [],
    pendingSubmissions: [],
    botStatuses: {},
    memories: [],
    routines: [],
    imChannels: [],
    maxAttachmentBytes: 512 * 1024 * 1024,
    maxAttachmentChunkBytes: chunkLimit,
    maxAttachmentHttpStreamBytes: 32 * 1024 * 1024,
    maxAttachmentInlineBytes: 10 * 1024 * 1024,
    maxAttachments: 20,
  };

  const uiStore = demosUiStore().create();
  uiStore.actions.setDraft("demos", "Analyze this 4+ MiB file");
  uiStore.actions.addAttachments("demos", [staged]);
  const ui = { ...uiStore.getSnapshot(), ...draftFor(uiStore.getSnapshot(), "demos") };

  const box = document.createElement("div");
  document.body.appendChild(box);
  const root = createRoot(box);
  try {
    flushSync(() =>
      root.render(
        <HomeComposer
          attachmentInput={{ takeFiles: vi.fn(), onPaste: vi.fn() }}
          rows={[]}
          snap={snap}
          ui={ui}
          skipQuestion={false}
          uiActions={uiStore.actions}
          configure={vi.fn()}
          dispatch={dispatch}
          answer={vi.fn()}
          steer={vi.fn()}
          uploadAttachment={uploadAttachment}
          resume={vi.fn()}
          stop={vi.fn()}
          toast={vi.fn()}
          t={(k) => k}
        />,
      ),
    );
    const form = box.querySelector("form");
    expect(form).not.toBeNull();
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledOnce());

    expect(uploadCalls).toEqual([
      { offset: 0, done: false, bot: "demos", size: chunkLimit },
      { offset: chunkLimit, done: true, bot: "demos", size: 1024 },
    ]);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        bot: "demos",
        attachments: [
          expect.objectContaining({
            name: "large-deck.bin",
            uploadId: "up_chunk_1",
            artifactId: "art_final_1",
          }),
        ],
      }),
    );
  } finally {
    root.unmount();
    box.remove();
  }
});
