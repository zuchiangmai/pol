import { start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import { latestEventReceipt } from "../src/event-receipt.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { makeWireMessage } from "./test-entries.ts";

const me = "did:zu:owner";
const city = "did:zu:city";
const bot = "demos";
const job = "reading";
const code = "event-1234";
const id = `${me}~${code}`;
const action = { id: "publish", app: "events", command: "create", args: { title: "Draft" } };
const release = { job, deliverableId: "card", actionId: action.id, app: action.app, command: action.command };

async function setup() {
  const now = 1_900_000_000_000;
  const turns: { text: unknown; cardFeedback: unknown }[] = [];
  const receipt = { city, id, title: "Updated title", status: "created", about: "Private details" };
  const actions: string[] = [];
  const lookup = { showReceipt: true, confirm: false, wait: async () => {} };
  const device = start(demos, {
    me,
    city,
    now,
    roles: ["coordinator"],
    residents: [me],
    commandBus: {
      async listApps() {
        return [
          {
            app: "events",
            title: "Events",
            summary: "Calendar",
            commands: {
              create: {
                doc: "Create",
                effect: "write" as const,
                args: { type: "map" as const, fields: { title: { type: "string" as const } } },
              },
              show: {
                doc: "Show",
                effect: "read" as const,
                confirm: lookup.confirm,
                args: { type: "map" as const, fields: { event: { type: "string" as const } } },
              },
            },
          },
        ];
      },
      async describeApp(app) {
        return (await this.listApps()).find((entry) => entry.app === app);
      },
      async invoke(app, command, args) {
        actions.push(`${app}.${command}`);
        if (command === "create") return { ok: true as const, data: { id, code } };
        expect(args).toEqual({ event: code });
        await lookup.wait();
        return { ok: true as const, data: { id, code, ...(lookup.showReceipt ? { receipt } : {}), guests: ["private"] } };
      },
    },
    services: {
      demos: async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok" };
        if (call === "threads-list") return { threads: [] };
        if (call === "bots-list") return { bots: [] };
        if (call === "routines-list") return { routines: [] };
        if (call === "memory-list") return { memories: [] };
        if (call === "threads-send") {
          if (input.threadId === job) {
            turns.push({ text: input.text, cardFeedback: input.cardFeedback });
          }
          return { threadId: job, state: "idle" };
        }
        if (call === "threads-get") {
          return {
            thread: {
              threadId: job,
              botId: bot,
              ownerDid: me,
              title: "Create",
              state: "idle",
              tokens: 1,
              artifactCount: 1,
              createdAt: now,
              updatedAt: now,
            },
            messages: [makeWireMessage({ threadId: job, seq: 1, role: "user", at: now, blocks: [{ kind: "text", text: "Create" }] })],
            cursor: 1,
            hasMoreBefore: false,
            queued: [],
            deliverables: [
              {
                id: "card",
                kind: "plugin_actions",
                title: "Publish",
                summary: "",
                body: JSON.stringify({ actions: [action] }),
                createdAt: now,
              },
            ],
          } as unknown as ValueMap;
        }
        return {};
      },
    },
  });
  onTestFinished(() => device.dispose());
  await device.settle();
  const model = device.model<DemosModel>("demos");
  const commands = model.commands;
  expect((await commands.dispatch.run({ bot, ask: "Create a reading group" })).ok).toBe(true);
  await device.settle();
  expect((await commands.open.run({ job })).ok).toBe(true);
  expect((await commands.runAction.run({ ...release, argsJson: JSON.stringify({ title: "Published" }) })).ok).toBe(true);
  const follow = (text = "What's the event code?") => commands.steer.run({ job, text });
  expect((await follow()).ok).toBe(true);
  expect(actions).toEqual(["events.create"]);
  expect(String(turns[0]?.cardFeedback)).toContain("Published");
  return { device, model, turns, actions, follow, receipt, lookup };
}

test("only a fresh event read supplies a title and code after the original feedback was acknowledged", async () => {
  const { actions, turns, follow, receipt, lookup } = await setup();
  expect((await follow()).ok).toBe(true);
  expect(actions).toEqual(["events.create", "events.show"]);
  expect(turns[1]?.text).toBe("What's the event code?");
  expect(JSON.parse(String(turns[1]?.cardFeedback))).toEqual({
    bot,
    job,
    entries: [
      { app: "events", command: "show", phase: "succeeded", values: { title: "Updated title" }, result: { code, status: "created" } },
    ],
  });
  receipt.status = "cancelled";
  await follow();
  expect(String(turns.at(-1)?.cardFeedback)).toContain("cancelled");
  lookup.showReceipt = false;
  await follow();
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
});

test("mismatched conversations, invalid destination records and unsafe command descriptors cannot supply receipts", async () => {
  const { model, receipt, actions, turns, lookup, follow } = await setup();
  const current = model.sources.state.getSnapshot();
  expect(latestEventReceipt(current, bot, job)).toBeDefined();
  expect(latestEventReceipt(current, bot, "other")).toBeUndefined();
  expect(latestEventReceipt(current, "other", job)).toBeUndefined();
  expect(latestEventReceipt({ ...current, me: "other" }, bot, job)).toBeUndefined();
  expect(latestEventReceipt({ ...current, cityClosed: true }, bot, job)).toBeUndefined();
  receipt.city = "other";
  await follow();
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
  receipt.city = city;
  receipt.id = "other";
  await follow();
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
  receipt.id = id;
  lookup.confirm = true;
  await follow();
  expect(actions).toEqual(["events.create", "events.show", "events.show"]);
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
});

test("the local success marker is required before looking up a previous event", async () => {
  const { device, follow, actions, turns } = await setup();
  for (const row of await device.ctx.data.read("demos/local-receipts")) {
    if (row.key.startsWith("operation.") || String(row.value.requestId ?? "").startsWith("operation."))
      await device.ctx.data.remove("demos/local-receipts", row.key);
  }
  await follow();
  expect(actions).toEqual(["events.create"]);
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
});

test("disconnecting Events during a read invalidates the turn", async () => {
  const { lookup, follow, turns, model } = await setup();
  let release = () => {};
  let signal = () => {};
  const waiting = new Promise<void>((resolve) => {
    signal = resolve;
  });
  lookup.wait = () =>
    new Promise<void>((resolve) => {
      release = resolve;
      signal();
    });
  const pending = follow();
  await waiting;
  await model.commands.configure.run({ disabledPlugins: ["events"] });
  release();
  expect((await pending).ok).toBe(false);
  expect(turns).toHaveLength(1);
});

test("an acknowledged event stays out of unrelated turns, then remains available by request", async () => {
  const { follow, actions, turns } = await setup();
  for (const text of ["Thanks", "Translate hello", "Help plan a new event"]) {
    expect((await follow(text)).ok).toBe(true);
    expect(turns.at(-1)?.cardFeedback).toBeUndefined();
  }
  expect(actions).toEqual(["events.create"]);
  expect((await follow("What's the last event ID?")).ok).toBe(true);
  expect(actions).toEqual(["events.create", "events.show"]);
  expect(String(turns.at(-1)?.cardFeedback)).toContain(code);
});

test("explicit assistant invites skip unrelated event receipts", async () => {
  const { device, model, actions, turns } = await setup();
  const { commands } = model;
  expect((await commands.saveBot.run({ id: "reader", name: "阅读助手", prompt: "Summarize the agenda.", plugins: [] })).ok).toBe(true);
  await commands.configure.run({ bot });
  await device.settle();
  await commands.open.run({ job });
  expect((await commands.steer.run({ job, text: "核对刚才发布的活动标题", collaborators: ["reader"] })).ok).toBe(true);
  expect(turns.at(-1)?.text).toBe("核对刚才发布的活动标题");
  expect(turns.at(-1)?.cardFeedback).toBeUndefined();
  expect(actions).toEqual(["events.create"]);
});
