// @vitest-environment happy-dom

import { failure, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);
const CITY = "did:zu:city";
const ADA = "did:zu:ada";

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

test("lost mid-flight say receipt keeps composer clean, renders Checking delivery… in thread, and retries idempotently with original requestId", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_unknown_1";
  const sayRequestIds: string[] = [];
  const receiptProbes: string[] = [];
  let turn2Accepted = false;
  let dropSayResponse = true;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return { bot: String(input.bot ?? "pol"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "pol",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Initial checklist",
                steps: turn2Accepted ? 2 : 1,
                tokens: 30,
                createdAt: NOW - 2_000,
                updatedAt: turn2Accepted ? NOW + 1_000 : NOW - 1_000,
              },
            ],
          };
        }
        if (call === "receipt") {
          const reqId = String(input.requestId ?? "");
          receiptProbes.push(reqId);
          if (turn2Accepted && sayRequestIds.includes(reqId)) {
            return { found: true, job, state: "done", seq: 3 };
          }
          return { found: false };
        }
        if (call === "get") {
          const events = [
            { seq: 1, kind: "user", at: NOW - 2_000, data: JSON.stringify({ text: "Initial checklist", inChat: true }) },
            { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "Checklist ready.", verified: true }) },
            ...(turn2Accepted
              ? [
                  {
                    seq: 3,
                    kind: "user",
                    at: NOW + 500,
                    requestId: sayRequestIds[0] ?? "",
                    data: JSON.stringify({ text: "Verify backup battery", inChat: true }),
                  },
                  {
                    seq: 4,
                    kind: "done",
                    at: NOW + 900,
                    data: JSON.stringify({ text: "Backup battery verified.", verified: true }),
                  },
                ]
              : []),
          ];
          const after = Number(input.after ?? 0);
          return {
            job,
            bot: "pol",
            owner: ADA,
            role: "general",
            state: "done",
            steps: turn2Accepted ? 2 : 1,
            tokens: 30,
            text: turn2Accepted ? "Backup battery verified." : "Checklist ready.",
            events: events.filter((e) => e.seq > after),
          };
        }
        if (call === "say") {
          const reqId = String(input.requestId ?? "");
          sayRequestIds.push(reqId);
          turn2Accepted = true;
          if (dropSayResponse) {
            dropSayResponse = false;
            throw failure("timeout", "agent/say: lost HTTP response", "agent", "say");
          }
          return { job, state: "done" };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job });

    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    await vi.waitFor(() => expect(box.textContent).toContain("Checklist ready."));
    const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!input) throw new Error("Missing composer input");

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Verify backup battery");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Verify backup battery"));

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(box.querySelector('[data-delivery="unknown"]')).not.toBeNull());
    expect(input.value).toBe("");
    expect(box.textContent).toContain("Checking delivery…");
    expect(box.textContent).not.toContain("Not connected");
    expect(box.querySelector(".dm-alert")).toBeNull();
    expect(sayRequestIds).toHaveLength(1);

    await applyLanguages(["zh-Hans"]);
    await vi.waitFor(() => expect(box.textContent).toContain("正在确认送达…"));
    await applyLanguages(["ko"]);
    await vi.waitFor(() => expect(box.textContent).toContain("전송 상태 확인 중…"));
    await applyLanguages(["en"]);
    await vi.waitFor(() => expect(box.textContent).toContain("Checking delivery…"));

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Next topic draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Next topic draft"));

    const retryBtn = box.querySelector<HTMLButtonElement>('[data-delivery="unknown"] button');
    if (!retryBtn) throw new Error("Missing idempotent Retry button");
    retryBtn.click();

    await vi.waitFor(() => expect(box.textContent).toContain("Backup battery verified."));
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(sayRequestIds).toHaveLength(1);
    expect(receiptProbes).toEqual([sayRequestIds[0]]);
    expect(input.value).toBe("Next topic draft");
  } finally {
    device.dispose();
  }
});

test("offline before send performs 0 wire calls, creates 0 server jobs or turns, writes 0 unknown receipts, and preserves composer draft", async () => {
  await applyLanguages(["en"]);
  const job = "dm_composer_offline_1";
  let startWireCalls = 0;
  let sayWireCalls = 0;
  let failWireOffline = false;

  const device = start(demosApp, {
    me: ADA,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      agent: async (call, input): Promise<ValueMap> => {
        if (call === "state") return { key: "ok" };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") {
          return { bot: String(input.bot ?? "pol"), owner: ADA, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        }
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "list") {
          return {
            jobs: [
              {
                job,
                bot: "pol",
                owner: ADA,
                role: "general",
                state: "done",
                ask: "Initial checklist",
                steps: 1,
                tokens: 20,
                createdAt: NOW - 2_000,
                updatedAt: NOW - 1_000,
              },
            ],
          };
        }
        if (call === "get") {
          return {
            job,
            bot: "pol",
            owner: ADA,
            role: "general",
            state: "done",
            steps: 1,
            tokens: 20,
            text: "Checklist ready.",
            events: [
              { seq: 1, kind: "user", at: NOW - 2_000, data: JSON.stringify({ text: "Initial checklist", inChat: true }) },
              { seq: 2, kind: "done", at: NOW - 1_000, data: JSON.stringify({ text: "Checklist ready.", verified: true }) },
            ],
          };
        }
        if (call === "start") {
          if (failWireOffline) throw failure("offline", "agent/start: the host cannot be reached now", "agent", "start");
          startWireCalls += 1;
          return { job: "dm_unexpected", bot: "pol", owner: ADA, role: "general", state: "done" };
        }
        if (call === "say") {
          if (failWireOffline) throw failure("offline", "agent/say: the host cannot be reached now", "agent", "say");
          sayWireCalls += 1;
          return { job, state: "done" };
        }
        return {};
      },
    },
  });

  device.seed(CITY, {
    type: "city/role",
    key: `coord-${ADA}`,
    to: CITY,
    at: NOW - 10_000,
    body: { who: ADA, kind: "coordinator", ok: true },
  });

  try {
    await device.settle();
    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job });

    const activeRoot = new Context();
    root = activeRoot;
    await activeRoot.use(ViewService);
    await activeRoot.use(renderer);
    await activeRoot.use(locale);
    const frame = await framed(activeRoot);
    await activeRoot.use(client);
    await activeRoot.use(guarded({ apply: (c: Context) => void c.provide("model.demos", model) }, "demos"));
    await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
    frame.open("demos");
    const { box } = frame;

    await vi.waitFor(() => expect(box.textContent).toContain("Checklist ready."));
    const input = box.querySelector<HTMLTextAreaElement>(".dm-capsule-input");
    if (!input) throw new Error("Missing composer input");

    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "Preserve my offline draft");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(input.value).toBe("Preserve my offline draft"));

    device.online(false);
    failWireOffline = true;
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await device.settle();

    expect(startWireCalls).toBe(0);
    expect(sayWireCalls).toBe(0);
    expect(box.querySelector('[data-delivery="unknown"]')).toBeNull();
    expect(await device.ctx.data.read("demos/local-receipts")).toHaveLength(0);
    await vi.waitFor(() => expect(input.value).toBe("Preserve my offline draft"));
  } finally {
    device.dispose();
  }
});
