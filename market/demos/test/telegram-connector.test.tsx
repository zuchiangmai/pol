// @vitest-environment happy-dom

import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import type { TelegramRequest } from "@pol/contract/svc/telegram";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { nextTelegramTurn } from "../../../packages/svc-agent/src/im-guide.ts";
import type { AgentImChannelRow } from "../../../packages/svc-agent/src/im-store.ts";
import * as client from "../src/client/index.ts";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";

vi.mock("@pol/svc-kit", () => ({ SvcFailure: Error }));

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

vi.setConfig({ testTimeout: 15000 });

const NOW = Date.UTC(2026, 11, 10, 14, 0);
const RAW_TOKEN = "123456789:AAFakeSecretTokenValueForTest123456";

let root: Context | undefined;

afterEach(async () => {
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  document.body.replaceChildren();
});

function seedCoordinatorRole(device: ReturnType<typeof start>, who = "did:zu:ada", city = "did:zu:city"): void {
  device.seed(city, {
    type: "city/role",
    key: `coord-${who}`,
    to: city,
    at: NOW - 10_000,
    body: { who, kind: "coordinator", ok: true },
  });
}

async function mountDemos(device: ReturnType<typeof start>) {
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

const ME = "did:zu:ada";
const CITY = "did:zu:city";
const CLAIM = "https://t.me/pol_ada_bot?start=claim_abc123";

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

async function setup(box: HTMLElement) {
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
  await setup(box);
  await say(box, "I have an existing bot");
  return vi.waitFor(() => find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]'));
}

type StubOptions = {
  managed?: boolean;
  oldServer?: boolean;
  connectError?: () => Error;
  failFirstReview?: boolean;
  guideDelay?: Promise<void>;
  guideError?: boolean;
};

function startDemos(options: StubOptions = {}) {
  let ticket = 0;
  const calls: Array<{ call: string; input: ValueMap }> = [];
  const channels = new Map<string, ValueMap>();
  const device = start(demosApp, {
    me: ME,
    city: CITY,
    roles: ["coordinator"],
    now: NOW,
    services: {
      agent: async (call, input) => {
        calls.push({ call, input });
        if (call === "state") return { key: "ok" };
        if (call === "list") return { jobs: [] };
        if (call === "bots-status") return { bots: [] };
        if (call === "bot-home") return { bot: "demos", owner: ME, unread: 0, memoryCount: 0, routineCount: 0, updatedAt: NOW };
        if (call === "routine-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        const bot = String(input.bot ?? "demos");
        const owner = bot === "city" ? CITY : ME;
        const row = channels.get(bot);
        if (call === "start") return { job: "room", bot, owner, role: "general", state: "done" };
        if (call === "im-list") {
          if (options.oldServer) throw new Error("Unknown call: im-list");
          return {
            channels: [...channels.values()].filter((ch) => ch.owner === (input.owner ?? ME)),
            ...(options.managed ? { managedTelegramBotUsername: "PolManagerBot" } : {}),
          };
        }
        if (call === "im-guide") {
          await options.guideDelay;
          if (options.guideError) throw new Error("Unavailable");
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
                routedBots: [],
                inlineApproval: true,
                notify: "review",
              }
            : undefined;
          const turn = nextTelegramTurn(input as TelegramRequest, { owner, channel, taken: [] });
          return {
            ...turn,
            ...(turn.card === "form"
              ? { ticket: options.failFirstReview ? `review-${++ticket}` : "review-ticket", recipient: row?.linkedAccountLabel ?? "@alice" }
              : {}),
          };
        }
        if (call === "im-connect") {
          if (options.connectError) throw options.connectError();
          const channel = {
            platform: "telegram",
            bot,
            owner,
            enabled: true,
            status: "pending_claim",
            updatedAt: NOW + 1,
            claimExpiresAt: Date.now() + 900_000,
            ...(input.mode === "managed"
              ? {
                  managedCreateUrl: `https://t.me/newbot/PolManagerBot/${String(input.username)}?name=Pol`,
                }
              : { botUsername: "pol_ada_bot", claimUrl: CLAIM }),
          };
          channels.set(bot, channel);
          return { channel };
        }
        if (call === "im-toggle") {
          const channel = { ...row, enabled: Boolean(input.enabled), updatedAt: NOW + 3 };
          channels.set(bot, channel);
          return { channel };
        }
        if (call === "im-confirm") {
          if (options.failFirstReview && input.ticket === "review-1") return { status: "failed" };
          if (input.step === "disconnect") {
            channels.delete(bot);
            return { status: "disconnected" };
          }
          return { status: input.step === "send" ? "confirmed" : "saved" };
        }
        return {};
      },
    },
  });
  seedCoordinatorRole(device);
  return { device, calls, channels };
}

function connected(bot = "demos"): ValueMap {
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

test("channel cursors page only the selected owner's connections and preserve unpaged reads", async () => {
  const { device, channels } = startDemos();
  channels.set("demos", connected());
  channels.set("city", connected("city"));
  channels.set("writing", connected("writing"));
  try {
    await device.settle();
    const { commands } = device.model<DemosModel>("demos");
    const all = await commands.channels.run({ scope: "self" });
    const first = await commands.channels.run({ scope: "self", limit: 1 });
    if (!all.ok || !first.ok || !first.data.nextCursor) throw new Error("Expected a second page");
    const second = await commands.channels.run({ scope: "self", limit: 1, cursor: first.data.nextCursor });
    if (!second.ok) throw new Error("Could not read the second page");
    expect(all.data.channels.map((channel) => channel.bot).sort()).toEqual(["demos", "writing"]);
    expect(first.data.channels).toHaveLength(1);
    expect([...first.data.channels, ...second.data.channels]).toEqual(all.data.channels);
    expect(second.data.nextCursor).toBeUndefined();
  } finally {
    device.dispose();
  }
});

test("Connect Apps hands off to the conversation, saves a private token, checks pairing and pauses a connected bot", async () => {
  await applyLanguages(["en"]);
  const { device, calls, channels } = startDemos();
  try {
    const { model, box } = await mountDemos(device);
    const secret = await existingBot(box);
    expect(calls.some((c) => c.call === "im-connect")).toBe(false);
    setInputValue(secret, RAW_TOKEN);
    await click(box, "Save Token");
    const claim = await step(box, "claim");
    const link = find<HTMLAnchorElement>(claim, `a[href="${CLAIM}"]`);
    expect(link.target).toBe("_blank");
    expect(link.rel).toContain("noopener");
    expect(link.rel).toContain("noreferrer");
    expect(calls.filter((c) => c.call === "im-connect").map((c) => c.input)).toEqual([
      expect.objectContaining({ platform: "telegram", bot: "demos", owner: ME, token: RAW_TOKEN }),
    ]);
    expect(JSON.stringify(calls.filter((c) => c.call !== "im-connect"))).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain(RAW_TOKEN);
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    expect(box.querySelector('input[type="password"]')).toBeNull();
    channels.set("city", { ...connected("city"), botUsername: "old_city_bot" });
    channels.set("demos", connected());
    await click(claim, "Check Connection");
    await step(box, "prefs");
    const dialog = await openConnectApps(box);
    const tile = await vi.waitFor(() => find(dialog, '[data-im-platform="telegram"] [data-bot="demos"]'));
    expect(tile.textContent).toContain("@pol_ada_bot");
    expect(tile.textContent).toContain("@alice");
    expect(button(tile, "Configure")).toBeDefined();
    expect(dialog.querySelectorAll("[data-im-platform=telegram] [data-bot]")).toHaveLength(1);
    expect(dialog.querySelector('[data-bot="city"]')).toBeNull();
    expect(calls.filter((c) => c.call === "im-list").map((c) => c.input.owner)).not.toContain(CITY);
    const toggle = () => find<HTMLButtonElement>(tile, '[role="switch"]');
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    toggle().click();
    await vi.waitFor(() => expect(toggle().getAttribute("aria-checked")).toBe("false"));
    expect(calls.find((c) => c.call === "im-toggle")?.input).toMatchObject({
      platform: "telegram",
      bot: "demos",
      owner: ME,
      enabled: false,
    });
  } finally {
    device.dispose();
  }
});

test("a message stays in an editable review card until the owner confirms, and cancellation sends nothing", async () => {
  await applyLanguages(["en"]);
  const { device, calls, channels } = startDemos();
  channels.set("demos", connected());
  try {
    const { box } = await mountDemos(device);
    const confirmations = () => calls.filter((c) => c.call === "im-confirm").map((c) => c.input);
    await say(box, "Send Telegram: First draft");
    const preview = await step(box, "send");
    expect(preview.textContent).toContain("@alice");
    expect(find<HTMLTextAreaElement>(preview, '[data-card="form"] textarea').value).toBe("First draft");
    await click(preview, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-card="form"]')).toBeNull());
    expect(confirmations()).toEqual([]);
    await say(box, "Send Telegram: Second draft");
    const revised = await step(box, "send");
    setInputValue(find<HTMLTextAreaElement>(revised, '[data-card="form"] textarea'), "Ready to share");
    expect(confirmations()).toEqual([]);
    await click(revised, "Send to Telegram");
    await vi.waitFor(() => expect(box.textContent).toContain("Message sent"));
    expect(confirmations()).toMatchObject([{ bot: "demos", step: "send", ticket: "review-ticket", message: "Ready to share" }]);
    expect(calls.some((c) => c.call === "start" || c.call === "say")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a connected bot opens settings, saves a reviewed preference and requires a second click to disconnect", async () => {
  await applyLanguages(["en"]);
  const { device, calls, channels } = startDemos();
  channels.set("demos", connected());
  try {
    const { box, model } = await mountDemos(device);
    const confirmations = () => calls.filter((c) => c.call === "im-confirm").map((c) => c.input);
    const dialog = await openConnectApps(box);
    await click(dialog, "Configure");
    const edit = await step(box, "edit");
    const preference = find<HTMLSelectElement>(edit, "select");
    expect(preference.value).toBe("review");
    preference.value = "reply";
    preference.dispatchEvent(new Event("change", { bubbles: true }));
    expect(confirmations()).toEqual([]);
    await click(edit, "Save");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram settings saved"));
    expect(confirmations()).toEqual([expect.objectContaining({ bot: "demos", step: "edit", ticket: "review-ticket", notify: "reply" })]);
    await say(box, "Disconnect Telegram");
    const disconnect = await step(box, "disconnect");
    expect(confirmations()).toHaveLength(1);
    await click(disconnect, "Disconnect");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram disconnected"));
    expect(confirmations().at(-1)).toMatchObject({ bot: "demos", step: "disconnect", ticket: "review-ticket" });
    expect(model.sources.state.getSnapshot().imChannels).toEqual([]);
  } finally {
    device.dispose();
  }
});

test("a pasted token never becomes a draft, model message or guide request", async () => {
  await applyLanguages(["en"]);
  const { device, calls } = startDemos();
  try {
    const { box, model } = await mountDemos(device);
    const composer = find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input");
    setInputValue(composer, RAW_TOKEN);
    await vi.waitFor(() => expect(box.querySelector('[data-card="secret_input"]')).not.toBeNull());
    expect(composer.value).toBe("");
    expect(JSON.stringify(calls)).not.toContain(RAW_TOKEN);
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain(RAW_TOKEN);
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    expect(calls.some((c) => c.call === "start" || c.call === "say")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("personal setup for a coordinator suggests names, rotates a taken username and provisions only after Prepare Link", async () => {
  await applyLanguages(["en"]);
  const { device, calls } = startDemos({ managed: true });
  try {
    const { box } = await mountDemos(device);
    await setup(box);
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
    expect(calls.some((call) => call.call === "im-connect")).toBe(false);
    setInputValue(field("Display name"), "Garden Notes");
    await click(box, "Prepare Link");
    const claim = await step(box, "claim");
    expect(calls.find((c) => c.call === "im-connect")?.input).toMatchObject({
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
  const { device, calls, channels } = startDemos();
  channels.set("demos", { ...connected(), status: "pending_claim", claimExpiresAt: Date.now() - 1000 });
  try {
    const { box } = await mountDemos(device);
    const dialog = await openConnectApps(box);
    await click(dialog, "Continue Setup");
    const claim = await step(box, "claim");
    await click(claim, "Refresh Link");
    await vi.waitFor(() =>
      expect(calls.find((c) => c.call === "im-connect")?.input).toMatchObject({ mode: "reclaim", bot: "demos", owner: ME }),
    );
    await vi.waitFor(() => expect(box.querySelector(`a[href="${CLAIM}"]`)).not.toBeNull());
  } finally {
    device.dispose();
  }
});

test("older servers without im-list keep the rest of Demos usable and upstream errors redact secrets", async () => {
  await applyLanguages(["en"]);
  const { device } = startDemos({ oldServer: true, connectError: () => new Error(`Upstream failed for bot${RAW_TOKEN}`) });
  try {
    const { model, box } = await mountDemos(device);
    await vi.waitFor(() => expect(model.sources.state.getSnapshot().mode).toBe("agent"));
    expect(model.sources.state.getSnapshot().imChannels).toEqual([]);
    expect(model.sources.state.getSnapshot().error).toBeUndefined();
    const failed = await model.commands.connectChannel.run({ platform: "telegram", bot: "demos", token: RAW_TOKEN });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.messageKey).not.toContain(RAW_TOKEN);
      expect(failed.error.messageKey).toContain("[redacted]");
    }
    const dialog = await openConnectApps(box);
    expect(button(dialog, "Connect")).toBeDefined();
  } finally {
    device.dispose();
  }
});

test("connector commands validate and complete when offline", async () => {
  const offlineDevice = start(demosApp, {
    me: "did:zu:ada",
    city: "did:zu:city",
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

test("safe HostLink errors appear in the secret form in English and zh-Hans", async () => {
  await applyLanguages(["en"]);
  const { device } = startDemos({
    connectError: () =>
      Object.assign(new Error("The city’s server is busy. It will try again automatically."), {
        service: "agent",
        call: "im-connect",
        word: "busy",
        detail: "agent/im-connect answered 503: Telegram requires a public HTTPS city URL.",
      }),
  });
  try {
    const { box } = await mountDemos(device);
    const input = await existingBot(box);
    setInputValue(input, RAW_TOKEN);
    await click(box, "Save Token");
    const alert = () => find(box, '[data-im-step="token"] [role="alert"]').textContent;
    await vi.waitFor(() => expect(alert()).toBe("Telegram requires a public HTTPS city URL."));
    expect(box.innerHTML).not.toContain(RAW_TOKEN);
    await applyLanguages(["zh-Hans"]);
    const submit = await vi.waitFor(() => button(box, "保存令牌"));
    const secret = find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]');
    expect(secret.value).toBe("");
    setInputValue(secret, RAW_TOKEN);
    submit.click();
    await vi.waitFor(() => expect(alert()).toBe("Telegram 需要公开的 HTTPS 城邦地址。"));
  } finally {
    await applyLanguages(["en"]);
    device.dispose();
  }
});

test("the named personal bot owns the review and a bot name in the body never retargets it", async () => {
  await applyLanguages(["en"]);
  const { device, calls, channels } = startDemos();
  channels.set("demos", connected());
  channels.set("writing", connected("writing"));
  try {
    const { model, box } = await mountDemos(device);
    const saved = await model.commands.saveBot.run({ id: "writing", name: "小满" });
    expect(saved.ok).toBe(true);
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain("Demos"));
    await say(box, "用小满的 Telegram 发消息：Demos，明天见。");
    const review = await step(box, "send");
    expect(find<HTMLTextAreaElement>(review, '[data-card="form"] textarea').value).toBe("Demos，明天见。");
    expect(calls.filter((c) => c.call === "im-guide").at(-1)?.input.bot).toBe("writing");
    expect(calls.filter((c) => c.call === "im-confirm")).toEqual([]);
  } finally {
    device.dispose();
  }
});

async function openSecondary(device: ReturnType<typeof start>) {
  const { model, box } = await mountDemos(device);
  await model.commands.saveBot.run({ id: "writing", name: "Iris" });
  await model.commands.configure.run({ bot: "writing", mainBot: "demos" });
  const composer = () => find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input");
  await vi.waitFor(() => expect(composer().placeholder).toContain("Iris"));
  return { model, box, composer };
}

test.each(["不要给我发送 Telegram 消息，帮我找会议室", "帮我预约8人会议室，稍后通过Telegram通知我"])(
  "a Telegram pass keeps the request and the conversation with the secondary Bot: %s",
  async (message) => {
    const { device, calls } = startDemos();
    try {
      const { box, composer } = await openSecondary(device);
      await submit(box, message);
      await vi.waitFor(() => expect(calls.filter((c) => c.call === "start")).toMatchObject([{ input: { bot: "writing" } }]));
      expect(calls.filter((c) => c.call === "im-guide")).toMatchObject([{ input: { bot: "writing", text: message } }]);
      expect(composer().placeholder).toContain("Iris");
      expect(box.querySelector(".dm-tg-chat")).toBeNull();
    } finally {
      device.dispose();
    }
  },
);

test("connecting a secondary Bot opens setup in the main chat for that Bot", async () => {
  const { device, calls } = startDemos();
  try {
    const { box, composer } = await openSecondary(device);
    await submit(box, "连接 Telegram");
    expect((await step(box, "mode")).textContent).toContain("Iris");
    expect(composer().placeholder).toContain("Demos");
    expect(calls.some((c) => c.call === "start")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a failed Telegram lookup keeps the secondary Bot's draft for retry", async () => {
  const options = { guideError: true };
  const { device, calls } = startDemos(options);
  try {
    const { box, composer } = await openSecondary(device);
    await submit(box, "连接 Telegram");
    await vi.waitFor(() => expect(calls.some((c) => c.call === "im-guide")).toBe(true));
    await device.settle();
    expect(composer().placeholder).toContain("Iris");
    expect(composer().value).toBe("连接 Telegram");
    options.guideError = false;
    find<HTMLButtonElement>(box, "button.dm-send-btn").click();
    expect((await step(box, "mode")).textContent).toContain("Iris");
    expect(composer().placeholder).toContain("Demos");
    expect(calls.some((c) => c.call === "start")).toBe(false);
  } finally {
    device.dispose();
  }
});

test.each(["Bot", "account"])("a late Telegram setup response cannot redirect a different %s", async (change) => {
  let release = () => {};
  const guideDelay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { device, calls } = startDemos({ guideDelay });
  try {
    const { box, model, composer } = await openSecondary(device);
    await submit(box, "连接 Telegram");
    await vi.waitFor(() => expect(calls.some((c) => c.call === "im-guide")).toBe(true));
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
  const { device, calls, channels } = startDemos({ failFirstReview: true });
  channels.set("demos", connected());
  try {
    const { model, box } = await mountDemos(device);
    await model.commands.saveBot.run({ id: "writing", name: "Iris" });
    await model.commands.configure.run({ bot: "demos", mainBot: "demos" });
    await vi.waitFor(() => expect(find<HTMLTextAreaElement>(box, "textarea.dm-capsule-input").placeholder).toContain("Demos"));
    await say(box, "Send Telegram: First draft");
    const input = () => find<HTMLTextAreaElement>(box, '[data-im-step="send"] textarea');
    const confirmations = () => calls.filter((c) => c.call === "im-confirm").map((c) => c.input);
    await step(box, "send");
    setInputValue(input(), "Edited draft");
    await leaveAndReturn(box, model);
    expect(input().value).toBe("Edited draft");
    expect(JSON.stringify(model.sources.state.getSnapshot())).not.toContain("Edited draft");
    expect(JSON.stringify([localStorage, sessionStorage])).not.toContain("Edited draft");
    expect(confirmations()).toHaveLength(0);
    await click(box, "Send to Telegram");
    await click(box, "Try Again");
    await vi.waitFor(() => button(box, "Send to Telegram"));
    expect(input().value).toBe("Edited draft");
    expect(confirmations()).toHaveLength(1);
    await click(box, "Send to Telegram");
    await vi.waitFor(() => expect(box.textContent).toContain("Message sent"));
    expect(confirmations()).toMatchObject([
      { bot: "demos", message: "Edited draft", ticket: "review-1" },
      { bot: "demos", message: "Edited draft", ticket: "review-2" },
    ]);
    await say(box, "Send Telegram: Another draft");
    await step(box, "send");
    expect(input().value).toBe("Another draft");
    expect(calls.some((c) => c.call === "start" || c.call === "say")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("a Telegram settings review preserves all local changes across bot switches and a failed save", async () => {
  await applyLanguages(["en"]);
  const { device, calls, channels } = startDemos({ failFirstReview: true });
  channels.set("demos", connected());
  try {
    const { model, box } = await mountDemos(device);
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
    expect(calls.filter((c) => c.call === "im-confirm")).toHaveLength(1);
    await click(await step(box, "edit"), "Save");
    await vi.waitFor(() => expect(box.textContent).toContain("Telegram settings saved"));
    expect(calls.filter((c) => c.call === "im-confirm").at(-1)?.input).toMatchObject({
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
  const { device, calls, channels } = startDemos({ failFirstReview: true });
  channels.set("demos", connected());
  try {
    const { box } = await mountDemos(device);
    await say(box, "Send Telegram: Read later");
    await click(await step(box, "send"), "Send to Telegram");
    await vi.waitFor(() => button(box, "Try Again"));
    channels.set("demos", { ...connected(), linkedAccountLabel: "@elsewhere" });
    await click(box, "Try Again");
    await vi.waitFor(() => expect(find(box, '[data-im-step="send"] [role="alert"]').textContent).toContain("Couldn’t refresh Telegram"));
    const review = await step(box, "send");
    expect(review.textContent).not.toContain("@elsewhere");
    expect(review.textContent).not.toContain("Send to Telegram");
    await click(review, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-im-step="send"]')).toBeNull());
    expect(calls.filter((c) => c.call === "im-confirm")).toHaveLength(1);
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
  const { device, calls, channels } = startDemos();
  try {
    const { box } = await mountDemos(device);
    const input = await mentionTelegram(box, "Meeting at noon");
    const connect = await vi.waitFor(() => find<HTMLButtonElement>(box, '[data-control="mention-connect"] button'));
    expect(find<HTMLButtonElement>(box, ".dm-send-btn").disabled).toBe(true);
    expect(calls.some((c) => c.call === "im-connect")).toBe(false);
    connect.click();
    await click(await step(box, "mode"), "I have a token");
    const secret = await vi.waitFor(() => find<HTMLInputElement>(box, '[data-card="secret_input"] input[type="password"]'));
    setInputValue(secret, RAW_TOKEN);
    await click(box, "Save Token");
    const claim = await step(box, "claim");
    channels.set("demos", connected());
    await click(claim, "Check Connection");
    await step(box, "prefs");
    expect(input.value).toBe("@Telegram Meeting at noon");
    expect(JSON.stringify(calls)).not.toContain("Meeting at noon");
    expect(box.querySelector('[data-control="mention-connect"]')).toBeNull();
    find<HTMLButtonElement>(box, ".dm-send-btn").click();
    const review = await step(box, "send");
    expect(find<HTMLTextAreaElement>(review, '[data-card="form"] textarea').value).toBe("Meeting at noon");
    expect(input.value).toBe("");
    await click(review, "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-card="form"]')).toBeNull());
    expect(calls.some((c) => c.call === "im-confirm")).toBe(false);
  } finally {
    device.dispose();
  }
});

test("@Telegram ignores another Bot's connection and keeps the draft when setup is cancelled", async () => {
  await applyLanguages(["en"]);
  const { device, channels, calls } = startDemos();
  channels.set("writing", connected("writing"));
  try {
    const { box } = await mountDemos(device);
    const input = await mentionTelegram(box, "Review this");
    const connect = await vi.waitFor(() => find<HTMLButtonElement>(box, '[data-control="mention-connect"] button'));
    connect.click();
    await click(await step(box, "mode"), "Cancel");
    await vi.waitFor(() => expect(box.querySelector('[data-im-step="mode"]')).toBeNull());
    expect(input.value).toBe("@Telegram Review this");
    expect(calls.some((c) => c.call === "im-connect" || c.call === "im-confirm")).toBe(false);
  } finally {
    device.dispose();
  }
});
