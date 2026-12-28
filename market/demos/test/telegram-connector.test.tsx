// @vitest-environment happy-dom

import type { ActionOutcome } from "@pol/app-kit";
import { cell, type Source } from "@pol/app-kit/source";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { containsTelegramToken, type TelegramRequest } from "@pol/contract/svc/telegram";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { bindCommands, namesCell, sentence, withSaid } from "@pol/ui/helpers";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { onChatFind } from "../src/client/find-shortcut.ts";
import * as client from "../src/client/index.ts";
import { type DemosFace, DemosPage } from "../src/client/page.tsx";
import { demosUiStore } from "../src/client/store.ts";
import * as demosApp from "../src/index.ts";
import type { DemosImChannel, DemosModel, DemosSnapshot } from "../src/model.ts";
import type { GuideInput, GuideTurn, ReviewInput } from "../src/telegram.ts";
import type { AgentImChannelRow } from "./telegram-guide-fixture.ts";
import { nextTelegramTurn } from "./telegram-guide-fixture.ts";
import { makeWireMessage } from "./test-entries.ts";

vi.mock("@pol/svc-kit", () => ({ SvcFailure: Error }));

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

vi.setConfig({ testTimeout: 15000 });

const NOW = Date.UTC(2026, 11, 10, 14, 0);
const RAW_TOKEN = "123456789:AAFakeSecretTokenValueForTest123456";
const ME = "did:zu:ada";
const CITY = "did:zu:city";
const CLAIM = "https://t.me/pol_ada_bot?start=claim_abc123";

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

function seedCoordinatorRole(device: ReturnType<typeof start>, who = ME, city = CITY): void {
  device.seed(city, {
    type: "city/role",
    key: `coord-${who}`,
    to: city,
    at: NOW - 10_000,
    body: { who, kind: "coordinator", ok: true },
  });
}

function find<T extends HTMLElement = HTMLElement>(box: HTMLElement, selector: string): T {
  const node = box.querySelector<T>(selector);
  if (!node) throw new Error(`Missing ${selector}`);
  return node;
}

function button(box: HTMLElement, name: string): HTMLButtonElement {
  const node = [...box.querySelectorAll("button")].find(
    (item) => item.textContent.trim() === name || item.getAttribute("aria-label") === name,
  );
  if (!node) throw new Error(`Missing button ${name}`);
  if (node.disabled) throw new Error(`Disabled button ${name}`);
  return node;
}

async function click(box: HTMLElement, name: string) {
  const node = await vi.waitFor(() => button(box, name));
  node.click();
}

async function openConnectApps(box: HTMLElement): Promise<HTMLElement> {
  await click(box, "Connect Apps");
  return vi.waitFor(() => find(box, '[role="dialog"][aria-label="Connect Apps"]'));
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submit(box: HTMLElement, message: string) {
  const input = find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input");
  setInputValue(input, message);
  const send = await vi.waitFor(() => {
    const node = find<HTMLButtonElement>(box, "button.dm-send-btn");
    expect(node.disabled).toBe(false);
    return node;
  });
  send.click();
  return input;
}

async function say(box: HTMLElement, message: string) {
  const input = await submit(box, message);
  await vi.waitFor(() => expect(input.value).toBe(""));
}

async function step(box: HTMLElement, name: string) {
  return vi.waitFor(() => find(box, `[data-im-step="${name}"]`));
}

async function setupGuide(box: HTMLElement) {
  const dialog = await openConnectApps(box);
  const tile = await vi.waitFor(() => find(dialog, '[data-im-platform="telegram"]'));
  await click(tile, "Connect");
  await vi.waitFor(() => expect(dialog.isConnected).toBe(false));
  const prompt = await step(box, "mode");
  expect(prompt.textContent).toContain("@BotFather");
  expect(prompt.textContent).not.toMatch(/city coordination|private Telegram chat/i);
  return prompt;
}

async function existingBot(box: HTMLElement) {
  await setupGuide(box);
  await say(box, "I have an existing bot");
  return vi.waitFor(() => find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]'));
}

function connected(bot = "demos"): DemosImChannel {
  return {
    platform: "telegram",
    bot,
    owner: bot === "city" ? CITY : ME,
    enabled: true,
    status: "connected",
    botUsername: "pol_ada_bot",
    linkedAccountLabel: "@alice",
    updatedAt: NOW + 2,
    inlineApproval: true,
    notify: "review",
    routedBots: [],
  };
}

function startV2Demos() {
  const calls: Array<{ call: string; input: ValueMap }> = [];
  let lastThreadBot = "demos";
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        calls.push({ call, input });
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "bots-get") {
          const botId = String(input.bot ?? "demos");
          return {
            bot: {
              botId,
              ownerDid: String(input.owner ?? ME),
              agentDid: "did:zu:agent",
              memoryCount: 0,
              routineCount: 0,
              skillCount: 0,
              updatedAt: NOW,
            },
            soul: "",
            memoriesJson: "[]",
            skillsJson: "[]",
          };
        }
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-send") {
          if (typeof input.bot === "string" && input.bot) lastThreadBot = input.bot;
          return { threadId: "room", state: "idle" };
        }
        if (call === "threads-get") {
          return {
            thread: {
              threadId: String(input.threadId ?? "room"),
              botId: lastThreadBot,
              ownerDid: ME,
              title: "Chat",
              state: "idle",
              tokens: 1,
              artifactCount: 0,
              createdAt: NOW,
              updatedAt: NOW,
            },
            messages: [
              makeWireMessage({
                threadId: String(input.threadId ?? "room"),
                seq: 1,
                role: "bot",
                at: NOW,
                blocks: [{ kind: "text", text: "Done." }],
              }),
            ],
            cursor: 1,
            hasMoreBefore: false,
            queued: [],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  return { device, calls };
}

async function mountRealClientDemos(device: ReturnType<typeof start>) {
  await device.settle();
  const model = device.model<DemosModel>("demos");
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
  await vi.waitFor(() => expect(frame.box.querySelector("textarea.dm-capsule-input")).not.toBeNull());
  return { model, box: frame.box };
}

type MockTelegramOptions = {
  managed?: boolean;
  connectError?: () => Error;
  failFirstReview?: boolean;
  guideDelay?: Promise<void>;
  guideError?: boolean;
};

type CallbackLog = {
  readonly list: Array<Record<string, unknown>>;
  readonly guide: Array<GuideInput>;
  readonly connect: Array<Record<string, unknown>>;
  readonly toggle: Array<Record<string, unknown>>;
  readonly confirm: Array<ReviewInput>;
};

async function mountWithMockedTelegramUi(options: MockTelegramOptions = {}, initialChannels: readonly DemosImChannel[] = []) {
  const { device, calls: wireCalls } = startV2Demos();
  await device.settle();
  const raw = device.model<DemosModel>("demos");
  const channels = new Map<string, DemosImChannel>(initialChannels.map((c) => [c.bot, c]));
  const version = cell(0);
  const bump = () => version.set(version.getSnapshot() + 1);
  let ticket = 0;

  const cbLog: CallbackLog = { list: [], guide: [], connect: [], toggle: [], confirm: [] };

  const setChannel = (bot: string, channel: DemosImChannel) => {
    channels.set(bot, channel);
    bump();
  };
  const deleteChannel = (bot: string) => {
    channels.delete(bot);
    bump();
  };

  let cachedBase: DemosSnapshot | undefined;
  let cachedVer = -1;
  let cachedSnap: DemosSnapshot | undefined;
  const combinedState: Source<DemosSnapshot> = {
    getSnapshot() {
      const base = raw.sources.state.getSnapshot();
      const ver = version.getSnapshot();
      if (cachedSnap && cachedBase === base && cachedVer === ver) return cachedSnap;
      cachedBase = base;
      cachedVer = ver;
      cachedSnap = {
        ...base,
        imChannels: [...channels.values()].filter((c) => c.owner === base.me),
        ...(options.managed ? { managedTelegramBotUsername: "PolManagerBot" } : {}),
      };
      return cachedSnap;
    },
    subscribe(listener) {
      const offBase = raw.sources.state.subscribe(listener);
      const offVer = version.subscribe(listener);
      return () => {
        offBase();
        offVer();
      };
    },
  };

  const redactToken = (msg: string) => msg.replace(/\b\d{5,}:[A-Za-z0-9_-]{20,}\b/g, "[redacted]");

  const mockChannels: NonNullable<DemosFace["channels"]> = async (input = {}) => {
    const owner = raw.sources.state.getSnapshot().me;
    cbLog.list.push({ ...input, owner });
    bump();
    const list = [...channels.values()].filter((c) => c.owner === owner);
    return { ok: true, data: { channels: list } };
  };

  const mockGuideChannel: NonNullable<DemosFace["guideChannel"]> = async (input) => {
    cbLog.guide.push(input);
    if (containsTelegramToken(input.text)) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Use Connect Apps to enter your Telegram token." } };
    }
    await options.guideDelay;
    if (options.guideError) {
      return { ok: false, error: { code: "external_failed", retryable: true, messageKey: "Unavailable" } };
    }
    const snap = combinedState.getSnapshot();
    const bot = input.bot;
    const owner = snap.me;
    const row = channels.get(bot);
    const channel: AgentImChannelRow | undefined = row
      ? {
          channelId: bot,
          hookId: bot,
          city: CITY,
          owner,
          bot,
          platform: "telegram",
          enabled: row.enabled !== false,
          status: row.status === "connected" ? "connected" : "pending_claim",
          webhookSecret: "",
          createdAt: NOW,
          updatedAt: NOW,
          routedBots: row.routedBots ?? [],
          inlineApproval: row.inlineApproval ?? true,
          notify: row.notify ?? "review",
        }
      : undefined;
    const req: TelegramRequest = {
      bot: input.bot,
      text: input.text,
      ...(input.step !== undefined ? { step: input.step } : {}),
      ...(input.username !== undefined ? { username: input.username } : {}),
      ...(input.display !== undefined ? { display: input.display } : {}),
      ...(input.occupied !== undefined ? { occupied: [...input.occupied] } : {}),
      ...(input.handle !== undefined ? { handle: input.handle } : {}),
      bots: snap.bots.map((b) => ({ id: b.id, name: b.name })),
      main: snap.mainBot ?? "demos",
    };
    const turn = nextTelegramTurn(req, { owner, channel, taken: [] });
    const withReview = {
      ...turn,
      ...(turn.card === "form"
        ? {
            ticket: options.failFirstReview ? `review-${++ticket}` : "review-ticket",
            recipient: row?.linkedAccountLabel ?? "@alice",
          }
        : {}),
    } as GuideTurn;
    return { ok: true, data: { turn: withReview } };
  };

  const mockConnectChannel: NonNullable<DemosFace["connectChannel"]> = async (input) => {
    cbLog.connect.push({ ...input, owner: raw.sources.state.getSnapshot().me });
    if (options.connectError) {
      const err = options.connectError();
      const rawDetail = (err as unknown as { detail?: unknown }).detail;
      const detail = typeof rawDetail === "string" ? rawDetail : err.message;
      const cleaned = redactToken(detail.replace(/^[^:]+answered\s+\d+:\s*/i, ""));
      return { ok: false, error: { code: "external_failed", retryable: false, messageKey: sentence("demos", cleaned) } };
    }
    const bot = input.bot ?? "demos";
    const owner = raw.sources.state.getSnapshot().me;
    const channel: DemosImChannel = {
      platform: "telegram",
      bot,
      owner,
      enabled: true,
      status: "pending_claim",
      updatedAt: NOW + 1,
      claimExpiresAt: Date.now() + 900_000,
      ...(input.mode === "managed"
        ? { managedCreateUrl: `https://t.me/newbot/PolManagerBot/${String(input.username)}?name=Pol` }
        : { botUsername: "pol_ada_bot", claimUrl: CLAIM }),
    };
    setChannel(bot, channel);
    return { ok: true, data: { channel } };
  };

  const mockToggleChannel: NonNullable<DemosFace["toggleChannel"]> = async (input) => {
    const owner = raw.sources.state.getSnapshot().me;
    cbLog.toggle.push({ ...input, owner });
    const bot = input.bot ?? "demos";
    const prev = channels.get(bot);
    if (!prev) return { ok: false, error: { code: "not_found", retryable: false, messageKey: "Not found" } };
    const updated: DemosImChannel = { ...prev, enabled: Boolean(input.enabled), updatedAt: NOW + 3 };
    setChannel(bot, updated);
    return { ok: true, data: { channel: updated } };
  };

  const mockConfirmChannel: NonNullable<DemosFace["confirmChannel"]> = async (input) => {
    cbLog.confirm.push(input);
    if (options.failFirstReview && input.ticket === "review-1") {
      return { ok: true, data: { status: "failed" } };
    }
    if (input.step === "disconnect") {
      deleteChannel(input.bot);
      return { ok: true, data: { status: "disconnected" } };
    }
    return { ok: true, data: { status: input.step === "send" ? "confirmed" : "saved" } };
  };

  const activeRoot = new Context();
  root = activeRoot;
  await activeRoot.use(ViewService);
  await activeRoot.use(renderer);
  await activeRoot.use(locale);
  const frame = await framed(activeRoot);

  const model = withSaid(raw, "demos");
  const cmds = bindCommands(raw.commands, "demos");
  const uiStore = demosUiStore();
  const names = namesCell(activeRoot);
  const minute = { getSnapshot: () => NOW, subscribe: () => () => {} };
  const materials = cell(new Map());

  const face = (): DemosFace => ({
    hooks: {
      names,
      demos: combinedState,
      calendar: model.sources.calendar,
      minute,
      materials,
      live: model.sources.live,
    },
    onChatFind,
    cards: raw.cards,
    configure: cmds.configure,
    saveBot: cmds.saveBot,
    open: (job, output) => cmds.open({ job, ...(output !== undefined ? { output } : {}) }),
    dispatch: (input) => cmds.dispatch(input),
    answer: cmds.answer,
    resume: cmds.resume,
    steer: (input) => cmds.steer(input),
    restore: cmds.restore,
    branchCheckpoint: cmds.branchCheckpoint,
    saveRoutine: cmds.saveRoutine,
    deleteRoutine: cmds.deleteRoutine,
    runRoutine: cmds.runRoutine,
    memories: cmds.memories,
    saveMemory: cmds.saveMemory,
    deleteMemory: cmds.deleteMemory,
    channels: mockChannels,
    guideChannel: mockGuideChannel,
    confirmChannel: mockConfirmChannel,
    connectChannel: mockConnectChannel,
    toggleChannel: mockToggleChannel,
    runAction: cmds.runAction,
    adopt: cmds.adopt,
    previewGarden: cmds.previewGarden,
    saveGarden: cmds.saveGarden,
    gardenSeats: cmds.gardenSeats,
    deployGarden: cmds.deployGarden,
    gardenDraft: cmds.gardenDraft,
    archiveRecap: cmds.archiveRecap,
    stop: (job) => cmds.stop(job !== undefined ? { job } : {}),
    remove: (job) => cmds.remove({ job }),
  });

  activeRoot.slots.registerFactory(
    {
      name: "demos.chat",
      scope: "root",
      store: uiStore,
      locale: "demos",
      children: { "demos.garden": { kind: "keyed", scope: "root" }, "demos.materials": { kind: "keyed", scope: "root" } },
      inject: face,
    },
    DemosPage,
  );
  activeRoot.slots.inject("main", () =>
    activeRoot.slots.register({ name: "main", key: "demos", store: uiStore, inject: () => ({}) }, ({ renderFactorySlot, sub }) =>
      renderFactorySlot("demos.chat", { sub, home: false }),
    ),
  );

  await vi.waitFor(() => expect(hasMainEntry(activeRoot, "demos")).toBe(true));
  frame.open("demos");
  await vi.waitFor(() => expect(frame.box.querySelector("textarea.dm-capsule-input")).not.toBeNull());
  return { device, model: raw, box: frame.box, wireCalls, cbLog, channels, setChannel, deleteChannel };
}

test("Telegram im-* host RPCs are retired: brain commands return empty/unavailable with zero im-* RPCs and never echo tokens", async () => {
  await applyLanguages(["en"]);
  const { device, calls } = startV2Demos();
  try {
    const { model, box } = await mountRealClientDemos(device);
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().mode).toBe("agent"));
    expect(model.sources.state.getSnapshot().imChannels).toEqual([]);
    expect(model.sources.state.getSnapshot().error).toBeUndefined();

    const listed = await model.commands.channels.run({ scope: "self" });
    expect(listed).toEqual({ ok: true, data: { channels: [] } });

    const guided = await model.commands.guideChannel.run({ bot: "demos", text: "Connect Telegram" });
    expect(guided.ok).toBe(false);
    if (!guided.ok) expect(guided.error.code).toBe("unavailable");

    const confirmed = await model.commands.confirmChannel.run({ bot: "demos", step: "send", ticket: "t1", message: "Hi" });
    expect(confirmed.ok).toBe(false);
    if (!confirmed.ok) expect(confirmed.error.code).toBe("unavailable");

    const connectedRes = await model.commands.connectChannel.run({ platform: "telegram", bot: "demos", token: RAW_TOKEN });
    expect(connectedRes.ok).toBe(false);
    if (!connectedRes.ok) {
      expect(connectedRes.error.code).toBe("unavailable");
      expect(connectedRes.error.messageKey).not.toContain(RAW_TOKEN);
    }

    const toggled = await model.commands.toggleChannel.run({ platform: "telegram", bot: "demos", enabled: false });
    expect(toggled.ok).toBe(false);
    if (!toggled.ok) expect(toggled.error.code).toBe("unavailable");

    const dryDisconnected = await model.commands.disconnectChannel.run({ platform: "telegram", bot: "demos", dryRun: true });
    expect(dryDisconnected).toEqual({ ok: true, data: { disconnected: false, dryRun: true } });

    const disconnected = await model.commands.disconnectChannel.run({ platform: "telegram", bot: "demos" });
    expect(disconnected.ok).toBe(false);
    if (!disconnected.ok) expect(disconnected.error.code).toBe("unavailable");

    const dialog = await openConnectApps(box);
    expect(dialog.querySelector('[data-im-platform="telegram"]')).toBeNull();

    const blockedDispatch = await model.commands.dispatch.run({ ask: `My token ${RAW_TOKEN}`, bot: "demos" });
    expect(blockedDispatch.ok).toBe(false);
    if (!blockedDispatch.ok) expect(blockedDispatch.error.code).toBe("invalid");

    expect(calls.some((c) => c.call.startsWith("im-"))).toBe(false);
    expect(calls.some((c) => c.call === "threads-send")).toBe(false);
    expect(JSON.stringify(calls)).not.toContain(RAW_TOKEN);
  } finally {
    device.dispose();
  }
});

test("connector commands validate and complete when offline", async () => {
  const offlineDevice = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  seedCoordinatorRole(offlineDevice);
  try {
    await offlineDevice.settle();
    const offlineModel = offlineDevice.model<DemosModel>("demos");
    expect(checkCommandSchemas("demos", offlineModel.commands)).toEqual([]);
    expect(await checkCommandsOffline("demos", offlineModel.commands, 500, { probeWrites: true })).toEqual([]);
  } finally {
    offlineDevice.dispose();
  }
});

test("Connect Apps hands off to the conversation, saves a private token, checks pairing and pauses a connected bot", async () => {
  await applyLanguages(["en"]);
  const { device, model, box, wireCalls, cbLog, setChannel } = await mountWithMockedTelegramUi();
  try {
    const secret = await existingBot(box);
    expect(cbLog.connect).toHaveLength(0);
    setInputValue(secret, RAW_TOKEN);
    await click(box, "Save Token");
    const claim = await step(box, "claim");
    const link = find<HTMLAnchorElement>(claim, `a[href="${CLAIM}"]`);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
    expect(link.rel).toContain("noreferrer");
    expect(cbLog.connect).toEqual([expect.objectContaining({ platform: "telegram", bot: "demos", owner: ME, token: RAW_TOKEN })]);
    expect(JSON.stringify(wireCalls)).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(cbLog.guide)).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain(RAW_TOKEN);
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    expect(box.querySelector('input[type="password"]')).toBeNull();
    setChannel("city", { ...connected("city"), botUsername: "old_city_bot" });
    setChannel("demos", connected());
    await click(claim, "Check Connection");
    await step(box, "prefs");
    const dialog = await openConnectApps(box);
    const tile = await vi.waitFor(() => find(dialog, '[data-im-platform="telegram"] [data-bot="demos"]'));
    expect(tile.textContent).toContain("@pol_ada_bot");
    expect(tile.textContent).toContain("@alice");
    expect(button(tile, "Configure")).toBeDefined();
    expect(dialog.querySelectorAll("[data-im-platform=telegram] [data-bot]")).toHaveLength(1);
    expect(dialog.querySelector('[data-bot="city"]')).toBeNull();
    const toggle = () => find<HTMLButtonElement>(tile, '[role="switch"]');
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    toggle().click();
    await vi.waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
    expect(cbLog.toggle[0]).toMatchObject({
      platform: "telegram",
      bot: "demos",
      owner: ME,
      enabled: false,
    });
    expect(wireCalls.some((c) => c.call.startsWith("im-"))).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a message stays in an editable review card until the owner confirms, and cancellation sends nothing", async () => {
  await applyLanguages(["en"]);
  const { device, box, wireCalls, cbLog } = await mountWithMockedTelegramUi({}, [connected()]);
  try {
    await say(box, "Send Telegram: First draft");
    const preview = await step(box, "send");
    expect(preview.textContent).toContain("@alice");
    expect(find<HTMLTextAreaElement>(preview, '[data-card="form"] textarea').value).toBe("First draft");
    await click(preview, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-card="form"]')).toBeNull());
    expect(cbLog.confirm).toEqual([]);
    await say(box, "Send Telegram: Second draft");
    const revised = await step(box, "send");
    setInputValue(find<HTMLTextAreaElement>(revised, '[data-card="form"] textarea'), "Ready to share");
    expect(cbLog.confirm).toEqual([]);
    await click(revised, "Send to Telegram");
    await vi.waitFor(() => expect(box.textContent).toContain("Message sent"));
    expect(cbLog.confirm).toMatchObject([{ bot: "demos", step: "send", ticket: "review-ticket", message: "Ready to share" }]);
    expect(wireCalls.some((c) => c.call === "threads-send")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a connected bot opens settings, saves a reviewed preference and requires a second click to disconnect", async () => {
  await applyLanguages(["en"]);
  const { device, box, cbLog, channels } = await mountWithMockedTelegramUi({}, [connected()]);
  try {
    const dialog = await openConnectApps(box);
    await click(dialog, "Configure");
    const edit = await step(box, "edit");
    const preference = find<HTMLSelectElement>(edit, "select");
    expect(preference.value).toBe("review");
    preference.value = "reply";
    preference.dispatchEvent(new Event("change", { bubbles: true }));
    expect(cbLog.confirm).toEqual([]);
    await click(edit, "Save");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram settings saved"));
    expect(cbLog.confirm).toEqual([expect.objectContaining({ bot: "demos", step: "edit", ticket: "review-ticket", notify: "reply" })]);
    await say(box, "Disconnect Telegram");
    const disconnect = await step(box, "disconnect");
    expect(cbLog.confirm).toHaveLength(1);
    await click(disconnect, "Disconnect");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram disconnected"));
    expect(cbLog.confirm.at(-1)).toMatchObject({ bot: "demos", step: "disconnect", ticket: "review-ticket" });
    expect([...channels.values()]).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("a pasted token never becomes a draft, model message or guide request", async () => {
  await applyLanguages(["en"]);
  const { device, model, box, wireCalls, cbLog } = await mountWithMockedTelegramUi();
  try {
    const composer = find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input");
    setInputValue(composer, RAW_TOKEN);
    await vi.waitFor(() => expect(box.querySelector('[data-card="secret_input"]')).not.toBeNull());
    expect(composer.value).toBe("");
    expect(JSON.stringify(wireCalls)).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(cbLog)).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain(RAW_TOKEN);
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    expect(wireCalls.some((c) => c.call === "threads-send")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("personal setup for a coordinator suggests names, rotates a taken username and provisions only after Prepare Link", async () => {
  await applyLanguages(["en"]);
  const { device, box, cbLog } = await mountWithMockedTelegramUi({ managed: true });
  try {
    await setupGuide(box);
    await say(box, "Create a new bot");
    const create = await step(box, "create");
    function field(name: string) {
      const label = [...box.querySelectorAll<HTMLElement>('[data-im-step="create"] label')].find(
        (node) => node.textContent.trim() === name,
      );
      if (!label) throw new Error(`Missing ${name} field`);
      return find<HTMLInputElement>(box, `[id="${label.getAttribute("for")}"]`);
    }
    const username = () => field("Username");
    const first = username().value;
    expect(first).toMatch(/_bot$/);
    await click(create, "Try Another");
    await vi.waitFor(() => expect(username().value).not.toBe(first));
    const choice = username().value;
    expect(cbLog.connect).toHaveLength(0);
    setInputValue(field("Display name"), "Garden Notes");
    await click(box, "Prepare Link");
    const claim = await step(box, "claim");
    expect(cbLog.connect[0]).toMatchObject({
      platform: "telegram",
      bot: "demos",
      owner: ME,
      mode: "managed",
      botLabel: "Garden Notes",
      username: choice,
    });
    expect(find<HTMLAnchorElement>(claim, "a").href).toContain(`https://t.me/newbot/PolManagerBot/${choice}`);
  } finally {
    device.dispose();
  }
});

test("an existing pending bot can resume setup and request a fresh claim", async () => {
  await applyLanguages(["en"]);
  const { device, box, cbLog } = await mountWithMockedTelegramUi({}, [
    { ...connected(), status: "pending_claim", claimExpiresAt: Date.now() - 1000 },
  ]);
  try {
    const dialog = await openConnectApps(box);
    await click(dialog, "Continue Setup");
    const claim = await step(box, "claim");
    await click(claim, "Refresh Link");
    await vi.waitFor(() => expect(cbLog.connect[0]).toMatchObject({ mode: "reclaim", bot: "demos", owner: ME }));
    await vi.waitFor(() => expect(box.querySelector(`a[href="${CLAIM}"]`)).not.toBeNull());
  } finally {
    device.dispose();
  }
});

test("safe HostLink errors appear in the secret form in English and zh-Hans", async () => {
  await applyLanguages(["en"]);
  const { device, box } = await mountWithMockedTelegramUi({
    connectError: () =>
      Object.assign(new Error("The city’s server is busy. It will try again automatically."), {
        service: "demos",
        call: "telegram",
        word: "busy",
        detail: "demos/telegram answered 503: Telegram requires a public HTTPS city URL.",
      }),
  });
  try {
    const input = await existingBot(box);
    setInputValue(input, RAW_TOKEN);
    await click(box, "Save Token");
    const alert = () => find(box, '[data-im-step="token"] [role="alert"]').textContent;
    await vi.waitFor(() => expect(alert()).toBe("Telegram requires a public HTTPS city URL."));
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    await applyLanguages(["zh-Hans"]);
    const submitBtn = await vi.waitFor(() => button(box, "保存令牌"));
    const secret = find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]');
    expect(secret.value).toBe("");
    setInputValue(secret, RAW_TOKEN);
    submitBtn.click();
    await vi.waitFor(() => expect(alert()).toBe("Telegram 需要公开的 HTTPS 城邦地址。"));
  } finally {
    await applyLanguages(["en"]);
    device.dispose();
  }
});

test("the named personal bot owns the review and a bot name in the body never retargets it", async () => {
  await applyLanguages(["en"]);
  const { device, model, box, cbLog } = await mountWithMockedTelegramUi({}, [connected(), connected("writing")]);
  try {
    const saved = await model.commands.saveBot.run({ id: "writing", name: "小满" });
    expect(saved.ok).toBe(true);
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain("Demos"));
    await say(box, "用小满的 Telegram 发消息：Demos，明天见。");
    const review = await step(box, "send");
    expect(find<HTMLTextAreaElement>(review, '[data-card="form"] textarea').value).toBe("Demos，明天见。");
    expect(cbLog.guide.at(-1)?.bot).toBe("writing");
    expect(cbLog.confirm).toEqual([]);
  } finally {
    device.dispose();
  }
});

async function openSecondary(options: MockTelegramOptions = {}) {
  const ctx = await mountWithMockedTelegramUi(options);
  await ctx.model.commands.saveBot.run({ id: "writing", name: "Iris" });
  await ctx.model.commands.configure.run({ bot: "writing", mainBot: "demos" });
  const composer = () => find<HTMLTextAreaElement>(ctx.box, "textarea.dm-capsule-input");
  await vi.waitFor(() => expect(composer().placeholder).toContain("Iris"));
  return { ...ctx, composer };
}

test.each(["不要给我发送 Telegram 消息，帮我找会议室", "帮我预约8人会议室，稍后通过Telegram通知我"])(
  "a Telegram pass keeps the request and the conversation with the secondary Bot: %s",
  async (message) => {
    const { device, box, composer, wireCalls, cbLog } = await openSecondary();
    try {
      await submit(box, message);
      await vi.waitFor(() =>
        expect(wireCalls.filter((c) => c.call === "threads-send")).toMatchObject([{ input: { bot: "writing", text: message } }]),
      );
      expect(cbLog.guide).toMatchObject([{ bot: "writing", text: message }]);
      expect(composer().placeholder).toContain("Iris");
      expect(box.querySelector(".dm-tg-chat")).toBeNull();
    } finally {
      device.dispose();
    }
  },
);

test("connecting a secondary Bot opens setup in the main chat for that Bot", async () => {
  const { device, box, composer, wireCalls } = await openSecondary();
  try {
    await submit(box, "连接 Telegram");
    expect((await step(box, "mode")).textContent).toContain("Iris");
    expect(composer().placeholder).toContain("Demos");
    expect(wireCalls.some((c) => c.call === "threads-send")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a failed Telegram lookup keeps the secondary Bot's draft for retry", async () => {
  const options = { guideError: true };
  const { device, box, composer, wireCalls, cbLog } = await openSecondary(options);
  try {
    await submit(box, "连接 Telegram");
    await vi.waitFor(() => expect(cbLog.guide.length).toBeGreaterThan(0));
    await device.settle();
    expect(composer().placeholder).toContain("Iris");
    expect(composer().value).toBe("连接 Telegram");
    options.guideError = false;
    find<HTMLButtonElement>(box, "button.dm-send-btn").click();
    expect((await step(box, "mode")).textContent).toContain("Iris");
    expect(composer().placeholder).toContain("Demos");
    expect(wireCalls.some((c) => c.call === "threads-send")).toBe(false);
  } finally {
    device.dispose();
  }
});

test.each(["Bot", "account"])("a late Telegram setup response cannot redirect a different %s", async (change) => {
  let release = () => {};
  const guideDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { device, model, box, composer, cbLog } = await openSecondary({ guideDelay });
  try {
    await submit(box, "连接 Telegram");
    await vi.waitFor(() => expect(cbLog.guide.length).toBeGreaterThan(0));
    expect(composer().placeholder).toContain("Iris");
    if (change === "account") {
      seedCoordinatorRole(device, "did:zu:bee");
      device.as("did:zu:bee", ["coordinator"]);
      await device.settle();
      await vi.waitFor(() => expect(model.sources.state.getSnapshot().me).toBe("did:zu:bee"));
    }
    await model.commands.saveBot.run({ id: "other", name: "Nova" });
    await model.commands.configure.run({ bot: "other", mainBot: "demos" });
    await vi.waitFor(() => expect(composer().placeholder).toContain("Nova"));
    release();
    await device.settle();
    expect(composer().placeholder).toContain("Nova");
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(composer().placeholder).toContain("Demos"));
    expect(box.querySelector(".dm-tg-chat")).toBeNull();
  } finally {
    release();
    device.dispose();
  }
});

async function leaveAndReturn(box: HTMLElement, model: DemosModel) {
  for (const [bot, name] of [
    ["writing", "Iris"],
    ["demos", "Demos"],
  ] as const) {
    await model.commands.configure.run({ bot, mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain(name));
  }
}

test("a Telegram review keeps edits across bot switches and requests a fresh review before retrying a failed send", async () => {
  await applyLanguages(["en"]);
  const { device, model, box, wireCalls, cbLog } = await mountWithMockedTelegramUi({ failFirstReview: true }, [connected()]);
  try {
    await model.commands.saveBot.run({ id: "writing", name: "Iris" });
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain("Demos"));
    await say(box, "Send Telegram: First draft");
    const input = () => find<HTMLTextAreaElement>(box, '[data-im-step="send"] textarea');
    await step(box, "send");
    setInputValue(input(), "Edited draft");
    await leaveAndReturn(box, model);
    expect(input().value).toBe("Edited draft");
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain("Edited draft");
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("Edited draft");
    expect(cbLog.confirm).toHaveLength(0);
    await click(box, "Send to Telegram");
    await click(box, "Try Again");
    await vi.waitFor(() => button(box, "Send to Telegram"));
    expect(input().value).toBe("Edited draft");
    expect(cbLog.confirm).toHaveLength(1);
    await click(box, "Send to Telegram");
    await vi.waitFor(() => expect(box.textContent).toContain("Message sent"));
    expect(cbLog.confirm).toMatchObject([
      { bot: "demos", message: "Edited draft", ticket: "review-1" },
      { bot: "demos", message: "Edited draft", ticket: "review-2" },
    ]);
    await say(box, "Send Telegram: Another draft");
    await step(box, "send");
    expect(input().value).toBe("Another draft");
    expect(wireCalls.some((c) => c.call === "threads-send")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a Telegram settings review preserves all local changes across bot switches and a failed save", async () => {
  await applyLanguages(["en"]);
  const { device, model, box, cbLog } = await mountWithMockedTelegramUi({ failFirstReview: true }, [connected()]);
  try {
    await model.commands.saveBot.run({ id: "writing", name: "Iris" });
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain("Demos"));
    await click(await openConnectApps(box), "Configure");
    const edit = await step(box, "edit");
    const select = () => find<HTMLSelectElement>(box, '[data-im-step="edit"] select');
    select().value = "all";
    select().dispatchEvent(new Event("change", { bubbles: true }));
    for (const field of edit.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) field.click();
    await leaveAndReturn(box, model);
    expect(select().value).toBe("all");
    await click(await step(box, "edit"), "Save");
    await click(box, "Try Again");
    await vi.waitFor(() => button(find(box, '[data-im-step="edit"]'), "Save"));
    expect(select().value).toBe("all");
    expect(cbLog.confirm).toHaveLength(1);
    await click(await step(box, "edit"), "Save");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram settings saved"));
    expect(cbLog.confirm.at(-1)).toMatchObject({
      bot: "demos",
      ticket: "review-2",
      notify: "all",
      inlineApproval: false,
      routedBots: ["writing"],
    });
  } finally {
    device.dispose();
  }
});

test("a retried Telegram review cannot silently switch recipients", async () => {
  await applyLanguages(["en"]);
  const { device, box, cbLog, setChannel } = await mountWithMockedTelegramUi({ failFirstReview: true }, [connected()]);
  try {
    await say(box, "Send Telegram: Read later");
    await click(await step(box, "send"), "Send to Telegram");
    await vi.waitFor(() => button(box, "Try Again"));
    setChannel("demos", { ...connected(), linkedAccountLabel: "@elsewhere" });
    await click(box, "Try Again");
    await vi.waitFor(() => expect(find(box, '[data-im-step="send"] [role="alert"]').textContent).toContain("Couldn’t refresh Telegram"));
    const review = await step(box, "send");
    expect(review.textContent).not.toContain("@elsewhere");
    expect(review.textContent).not.toContain("Send to Telegram");
    await click(review, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-im-step="send"]')).toBeNull());
    expect(cbLog.confirm).toHaveLength(1);
  } finally {
    device.dispose();
  }
});

async function mentionTelegram(box: HTMLElement, body: string) {
  const input = find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input");
  input.focus();
  setInputValue(input, "@Tele");
  const option = await vi.waitFor(() => find<HTMLButtonElement>(box, '[data-mention="app:im:telegram"]'));
  option.click();
  await vi.waitFor(() => expect(input.value).toBe("@Telegram "));
  setInputValue(input, `@Telegram ${body}`);
  return input;
}

test("@Telegram keeps the request unsent through pairing and opens a review only after a separate send", async () => {
  await applyLanguages(["en"]);
  const { device, box, wireCalls, cbLog, setChannel } = await mountWithMockedTelegramUi();
  try {
    const input = await mentionTelegram(box, "Meeting at noon");
    const connect = await vi.waitFor(() => find<HTMLButtonElement>(box, '[data-control="mention-connect"] button'));
    expect(find<HTMLButtonElement>(box, ".dm-send-btn").disabled).toBe(true);
    expect(cbLog.connect).toHaveLength(0);
    connect.click();
    await click(await step(box, "mode"), "I have a token");
    const secret = await vi.waitFor(() => find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]'));
    setInputValue(secret, RAW_TOKEN);
    await click(box, "Save Token");
    const claim = await step(box, "claim");
    setChannel("demos", connected());
    await click(claim, "Check Connection");
    await step(box, "prefs");
    expect(input.value).toBe("@Telegram Meeting at noon");
    expect(JSON.stringify(wireCalls)).not.toContain("Meeting at noon");
    expect(JSON.stringify(cbLog)).not.toContain("Meeting at noon");
    expect(box.querySelector('[data-control="mention-connect"]')).toBeNull();
    find<HTMLButtonElement>(box, ".dm-send-btn").click();
    const review = await step(box, "send");
    expect(find<HTMLTextAreaElement>(review, '[data-card="form"] textarea').value).toBe("Meeting at noon");
    expect(input.value).toBe("");
    await click(review, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-card="form"]')).toBeNull());
    expect(cbLog.confirm).toHaveLength(0);
  } finally {
    device.dispose();
  }
});

test("@Telegram ignores another Bot's connection and keeps the draft when setup is cancelled", async () => {
  await applyLanguages(["en"]);
  const { device, box, cbLog } = await mountWithMockedTelegramUi({}, [connected("writing")]);
  try {
    const input = await mentionTelegram(box, "Review this");
    const connect = await vi.waitFor(() => find<HTMLButtonElement>(box, '[data-control="mention-connect"] button'));
    connect.click();
    await click(await step(box, "mode"), "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-im-step="mode"]')).toBeNull());
    expect(input.value).toBe("@Telegram Review this");
    expect(cbLog.connect).toHaveLength(0);
    expect(cbLog.confirm).toHaveLength(0);
  } finally {
    device.dispose();
  }
});
