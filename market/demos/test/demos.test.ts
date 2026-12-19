import { checkUnit } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { mergeCityBots } from "../src/bots.ts";
import * as demosApp from "../src/index.ts";
import {
  DEFAULT_CITY_BOTS,
  type DemosDeliverable,
  type DemosModel,
  type DemosTaskDetail,
  deliverableToCleanArticleText,
  deliverableToMarkdown,
  previewDeliverable,
} from "../src/model.ts";
import { computeAdaptivePollDelayMs } from "../src/storage.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { demosBotsUnit, demosReceiptsUnit } from "../src/units.ts";
import { seedContent } from "./legacy-bot.ts";

const NOW = Date.UTC(2026, 11, 10, 12, 0);

test("archive drafts preserve typed long texts and recognize older note drafts", () => {
  const text = `  ${"a".repeat(66_836)}\n`;
  const items = ["note", "text", "transcript", "questions"].map((kind) => ({ kind, title: kind, text }));
  const draft: DemosDeliverable = {
    id: "example",
    kind: "archive_batch",
    title: "Writing",
    summary: "",
    body: JSON.stringify({ items }),
    createdAt: NOW,
    blobs: [],
  };
  const preview = previewDeliverable(draft);
  if (preview.kind !== "archive_batch") throw new Error("Missing archive batch");
  expect(preview.items.map((item) => item.itemKind)).toEqual(["text", "text", "transcript", "questions"]);
  expect(preview.items.every((item) => item.text === text)).toBe(true);
  const fallback = previewDeliverable({ ...draft, body: text });
  expect(fallback.kind === "archive_batch" && fallback.items[0]?.text === text).toBe(true);
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

function seedCoordinatorRole(device: ReturnType<typeof start>, who = "did:zu:ada", city = "did:zu:city"): void {
  device.seed(city, {
    type: "city/role",
    key: `coord-${who}`,
    to: city,
    at: NOW - 20_000,
    body: { who, kind: "coordinator", ok: true },
  });
}

describe("demosReceiptsUnit and demosBotsUnit pure folds", () => {
  test("folds out-of-order receipt creates, updates, and retractions idempotently without reallocating on unrelated records", () => {
    const city = "did:zu:city";
    const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
      const header: Header = {
        $type: "record",
        v: 1,
        by,
        to: city,
        type,
        key,
        at,
        prev: [],
        body: body === undefined ? null : bodyCid(body),
        pub: "zpub",
        sig: new Uint8Array(64),
      };
      return { cid: recordCid(header), header, body };
    };

    const unit = demosReceiptsUnit(city);
    const view = checkUnit(
      unit,
      [
        mk("did:zu:ada", "demos/receipt", "job1~d1~post_draft", NOW - 30_000, {
          job: "job1",
          deliverableId: "d1",
          role: "editor",
          scope: "city",
          kind: "post_article",
          target: "post_draft",
          title: "Initial Article Draft",
          targetKeys: ["draft-1"],
        }),
        mk("did:zu:ada", "demos/receipt", "job1~d1~post_draft", NOW - 10_000, {
          job: "job1",
          deliverableId: "d1",
          role: "editor",
          scope: "city",
          kind: "post_article",
          target: "post_draft",
          title: "Updated Article Draft",
          targetKeys: ["draft-2"],
        }),
        mk("did:zu:ada", "demos/receipt", "job2~d2~bulletin_notice", NOW - 20_000, {
          job: "job2",
          deliverableId: "d2",
          role: "clerk",
          scope: "city",
          kind: "bulletin_notice",
          target: "bulletin_notice",
          title: "Weekly Digest",
          targetKeys: ["notice-1"],
        }),
        mk("did:zu:ada", "demos/receipt", "job2~d2~bulletin_notice", NOW - 5_000, undefined),
      ],
      [mk("did:zu:ada", "other/kind", "ignored", NOW, { text: "unrelated" })],
    );

    expect(view).toHaveLength(1);
    expect(view[0]?.title).toBe("Updated Article Draft");
    expect(view[0]?.scope).toBe("city");
    expect(view[0]?.targetKeys).toEqual(["draft-2"]);
  });

  test("demosBotsUnit folds out-of-order City Agent creates, updates, and retractions idempotently", () => {
    const city = "did:zu:city";
    const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
      const header: Header = {
        $type: "record",
        v: 1,
        by,
        to: city,
        type,
        key,
        at,
        prev: [],
        body: body === undefined ? null : bodyCid(body),
        pub: "zpub",
        sig: new Uint8Array(64),
      };
      return { cid: recordCid(header), header, body };
    };

    const unit = demosBotsUnit(city);
    const view = checkUnit(
      unit,
      [
        mk("did:zu:ada", "demos/bot", "city-fellowship", NOW - 30_000, {
          id: "city-fellowship",
          name: "Fellowship Desk",
          icon: "🏛️",
          role: "clerk",
          prompt: "Draft weekly fellowship notes.",
          plugins: ["events", "bulletin"],
        }),
        mk("did:zu:ada", "demos/bot", "city-fellowship", NOW - 10_000, {
          id: "city-fellowship",
          name: "Fellowship Steward",
          icon: "🏛️",
          role: "clerk",
          prompt: "Coordinate fellowship sessions and rooms.",
          plugins: ["events", "spaces", "bulletin"],
        }),
        mk("did:zu:ada", "demos/bot", "city-temp", NOW - 20_000, {
          id: "city-temp",
          name: "Temporary Desk",
          icon: "🗂️",
          role: "curator",
          prompt: "Temp",
          plugins: ["archive"],
        }),
        mk("did:zu:ada", "demos/bot", "city-temp", NOW - 5_000, undefined),
      ],
      [mk("did:zu:ada", "other/kind", "ignored", NOW, { text: "unrelated" })],
    );

    expect(view).toHaveLength(1);
    expect(view[0]?.name).toBe("Fellowship Steward");
    expect(view[0]?.plugins).toEqual(["events", "spaces", "bulletin"]);
  });
});

describe("Assistant positioning: one default Bot, clean manuscript formatter, and strict coordinator gate", () => {
  test("declares one general Bot and formats clean standalone manuscripts without raw blob URLs", () => {
    expect(DEFAULT_CITY_BOTS.map((b) => b.id)).toEqual(["pol"]);
    expect(DEFAULT_CITY_BOTS[0]?.scope).toBe("city");
    expect(DEFAULT_CITY_BOTS[0]?.role).toBe("general");

    const deliverable: DemosDeliverable = {
      id: "deliv_talk_1",
      kind: "post_article",
      title: "Local-First Governance in Practice",
      summary: "How coordinators run city workflows with verifiable device sign-off.",
      body: JSON.stringify({
        title: "Local-First Governance in Practice",
        lead: "How coordinators run city workflows with verifiable device sign-off.",
        blocks: [
          { kind: "heading", level: 2, text: "1. Sovereign City Identity" },
          { kind: "image", cid: "bafkreislide1svg", mime: "image/svg+xml", caption: "Slide 1: City DID Architecture" },
          { kind: "paragraph", text: "Every automated routine executes transparently in the name of the city." },
          { kind: "quote", text: "Compute in ephemeral sandboxes, sign on operator devices.", cite: "Opening Keynote" },
          { kind: "divider" },
          { kind: "heading", level: 3, text: "Editorial Sign-Off" },
          { kind: "paragraph", text: "Coordinators review illustrated articles and clean text manuscripts side by side." },
        ],
      }),
      createdAt: NOW,
      blobs: [],
    };

    const manuscript = deliverableToCleanArticleText(deliverable);
    expect(manuscript).toContain("Local-First Governance in Practice");
    expect(manuscript).toContain("How coordinators run city workflows with verifiable device sign-off.");
    expect(manuscript).toContain("## 1. Sovereign City Identity");
    expect(manuscript).toContain("### Editorial Sign-Off");
    expect(manuscript).toContain("“Compute in ephemeral sandboxes, sign on operator devices.”\n— Opening Keynote");
    expect(manuscript).not.toContain("bafkreislide1svg");
    expect(manuscript).not.toContain("/.well-known/zu-blob/");
    expect(manuscript).not.toContain("Slide 1: City DID Architecture");
    expect(deliverableToMarkdown(deliverable)).toContain("![Slide 1: City DID Architecture](/.well-known/rasl/bafkreislide1svg)");
  });

  test("blocks signed-out visitors while opening personal Assistant scope to signed-in residents and keeping city governance coordinator-only", async () => {
    let visitorAgentCalled = false;
    const visitor = start(demosApp, {
      me: "",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      now: NOW,
      services: {
        agent: async () => {
          visitorAgentCalled = true;
          return {};
        },
      },
    });
    await visitor.settle();
    await settle();

    const visModel = visitor.model<DemosModel>("demos");
    const visSnap = visModel.sources.state.getSnapshot();
    expect(visSnap.me).toBe("");
    expect(visSnap.canManageCity).toBe(false);
    expect(visSnap.bots).toEqual([]);
    expect(visSnap.tasks).toEqual([]);
    expect(visitorAgentCalled).toBe(false);

    const visitorOutcomes = await Promise.all([
      visModel.commands.dispatch.run({ ask: "Run unauthorized task" }),
      visModel.commands.steer.run({ text: "Steer" }),
      visModel.commands.answer.run({ choice: "Yes" }),
      visModel.commands.saveBot.run({ name: "Rogue Bot" }),
      visModel.commands.configure.run({ bot: "pol" }),
      visModel.commands.saveMemory.run({ text: "Fact" }),
      visModel.commands.deleteMemory.run({ id: "mem_1" }),
      visModel.commands.saveRoutine.run({ name: "Daily", prompt: "Check", schedule: "daily:08:00" }),
      visModel.commands.deleteRoutine.run({ id: "rt_1" }),
      visModel.commands.runRoutine.run({ id: "rt_1" }),
      visModel.commands.handoffBot.run({ toBot: "content", ask: "Write" }),
      visModel.commands.adopt.run({ deliverableId: "d_1" }),
      visModel.commands.runAction.run({ app: "spaces", command: "book" }),
      visModel.commands.restore.run({ seq: 1 }),
      visModel.commands.branchCheckpoint.run({ seq: 1, ask: "Branch" }),
    ]);

    for (const out of visitorOutcomes) {
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("forbidden");
        expect(out.error.messageKey).toBe("Sign in to use Assistant.");
      }
    }
    visitor.dispose();

    const residentInvoked: Array<{ readonly app: string; readonly command: string; readonly args: Readonly<Record<string, unknown>> }> = [];
    const residentOwners: unknown[] = [];
    const residentBus = {
      async listApps() {
        return [
          {
            app: "spaces",
            title: "Spaces",
            summary: "Public rooms",
            commands: {
              book: {
                doc: "Book a room.",
                effect: "write" as const,
                confirm: true,
                args: { type: "map" as const, req: ["room"], fields: { room: { type: "string" as const } } },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        return (await this.listApps()).find((item) => item.app === app);
      },
      async invoke(app: string, command: string, args: Readonly<Record<string, unknown>> = {}) {
        residentInvoked.push({ app, command, args });
        return { ok: true as const, data: { bookingId: "bk_bob_1" } };
      },
    };
    const resident = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      now: NOW,
      commandBus: residentBus,
      services: {
        agent: async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "routine-list") return { routines: [] };
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            residentOwners.push(input.owner);
            return { job: "dm_bob_1", state: "done", bot: "pol", owner: String(input.owner), role: "general" };
          }
          if (call === "get") {
            return {
              job: "dm_bob_1",
              bot: "pol",
              owner: "did:zu:bob",
              role: "general",
              state: "done",
              ask: "Book Studio A",
              steps: 1,
              tokens: 20,
              plan: [],
              checkpoints: [],
              deliverables: [
                {
                  id: "d_act_bob",
                  kind: "plugin_actions",
                  title: "Room Booking",
                  summary: "Book Studio A",
                  body: JSON.stringify({
                    actions: [{ id: "act_bob_1", app: "spaces", command: "book", label: "Book Studio A", args: { room: "Studio A" } }],
                  }),
                  createdAt: NOW,
                  blobs: [],
                },
              ],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Book Studio A"}' },
                { seq: 2, kind: "assistant", at: NOW + 5, data: '{"text":"Prepared your booking action."}' },
              ],
            };
          }
          return {};
        },
      },
    });
    await resident.settle();
    await settle();

    const resModel = resident.model<DemosModel>("demos");
    const snap = resModel.sources.state.getSnapshot();
    expect(snap.canManageCity).toBe(false);
    expect(snap.scope).toBe("self");
    expect(snap.bots).toEqual([]);
    for (const denied of await Promise.all([
      resModel.commands.bots.run({}),
      resModel.commands.dispatch.run({ ask: "test" }),
      resModel.commands.saveBot.run({ name: "Someone" }),
      resModel.commands.configure.run({ scope: "self" }),
      resModel.commands.memories.run({}),
      resModel.commands.list.run({}),
    ]))
      expect(denied).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(residentOwners).toEqual([]);
    resident.as("did:zu:bob", ["coordinator"]);
    await resident.settle();
    expect(resModel.sources.state.getSnapshot().bots.map((b) => b.id)).toEqual(["pol"]);
    const personalChat = await resModel.commands.dispatch.run({ ask: "Book Studio A", bot: "pol" });
    expect(personalChat.ok).toBe(true);
    if (personalChat.ok) {
      expect(personalChat.data.owner).toBe("did:zu:bob");
      expect(personalChat.data.scope).toBe("self");
    }
    expect(residentOwners).toEqual(["did:zu:bob"]);
    await settle();

    const actionRes = await resModel.commands.runAction.run({
      job: "dm_bob_1",
      deliverableId: "d_act_bob",
      actionId: "act_bob_1",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Studio A" }),
    });
    expect(actionRes.ok).toBe(true);
    expect(residentInvoked).toEqual([{ app: "spaces", command: "book", args: { room: "Studio A" } }]);

    const deniedCityOps = await Promise.all([
      resModel.commands.dispatch.run({ ask: "Run as city", scope: "city" }),
      resModel.commands.saveBot.run({ name: "City Bot", scope: "city" }),
      resModel.commands.configure.run({ scope: "city" }),
    ]);
    for (const out of deniedCityOps) {
      expect(out.ok).toBe(false);
      if (!out.ok) expect(out.error.code).toBe("forbidden");
    }

    resident.dispose();
  });

  test("ignores retired v1 preset demos/bot records and tasks while avoiding retired slug collisions on new custom bots", async () => {
    const appWithLegacyData: typeof demosApp = {
      ...demosApp,
      apply(ctx) {
        const origRead = ctx.data.read.bind(ctx.data);
        let seededConnectors = false;
        let seededTasks = false;
        const wrappedCtx: typeof ctx = {
          ...ctx,
          data: {
            ...ctx.data,
            async read(type: string) {
              if (type === "demos/connectors" && !seededConnectors) {
                seededConnectors = true;
                await ctx.data.write("demos/connectors", "city", {
                  pinnedBots: ["pol", "city-editor"],
                  botOrder: ["pol", "city-editor", "my-assistant", "content"],
                  unreadBots: ["my-assistant"],
                });
              }
              if (type === "demos/tasks" && !seededTasks) {
                seededTasks = true;
                await ctx.data.write("demos/tasks", "ag_legacy_editor", {
                  job: "ag_legacy_editor",
                  bot: "city-editor",
                  owner: "did:zu:ada",
                  role: "editor",
                  scope: "self",
                  state: "failed",
                  ask: "Legacy editor check",
                  error: "the provider failed",
                  steps: 0,
                  tokens: 0,
                  createdAt: NOW - 5_000,
                  updatedAt: NOW - 5_000,
                });
              }
              return origRead(type);
            },
          },
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const device = start(appWithLegacyData, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (method) => {
          if (method === "state") return { key: "ok", provider: "DeepSeek", model: "deepseek-chat" };
          if (method === "bots") return { bots: [] };
          if (method === "brain") return { memories: [], routines: [] };
          if (method === "list") {
            return {
              jobs: [
                {
                  job: "ag_legacy_curator",
                  bot: "city-curator",
                  owner: "did:zu:ada",
                  role: "curator",
                  state: "failed",
                  ask: "Legacy curator ping",
                  steps: 0,
                  tokens: 0,
                  createdAt: NOW - 4_000,
                  updatedAt: NOW - 4_000,
                },
              ],
            };
          }
          return {};
        },
      },
    });
    seedCoordinatorRole(device);
    device.seed("did:zu:ada", {
      type: "demos/bot",
      key: "city-editor",
      to: "did:zu:city",
      at: NOW - 15_000,
      body: {
        id: "city-editor",
        name: "城邦图文主编",
        icon: "✒️",
        role: "editor",
        prompt: "Prepare official community articles, recaps, and illustrated pages.",
        plugins: ["post", "archive"],
      },
    });
    device.seed("did:zu:ada", {
      type: "demos/bot",
      key: "my-assistant",
      to: "did:zu:city",
      at: NOW - 14_000,
      body: {
        id: "my-assistant",
        name: "个人日程与笔记助手",
        icon: "📓",
        role: "general",
        prompt: "Organize personal schedules, room bookings, and private notes.",
        plugins: ["events", "spaces"],
      },
    });
    device.seed("did:zu:ada", {
      type: "demos/bot",
      key: "city-fellowship",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: {
        id: "city-fellowship",
        name: "Fellowship Steward",
        icon: "tholos:aegean",
        role: "clerk",
        prompt: "Coordinate fellowship sessions.",
        plugins: ["events", "spaces"],
      },
    });

    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    await model.commands.configure.run({ refresh: true });
    await settle();

    const snap = model.sources.state.getSnapshot();
    expect(snap.bots.map((b) => b.id)).toEqual(["pol"]);
    expect(snap.pinnedBots).toEqual(["pol"]);
    expect(snap.botOrder).toEqual([]);
    expect(snap.unreadBots).toEqual([]);
    expect(snap.tasks).toEqual([]);

    const saved = await model.commands.saveBot.run({
      name: "Editor",
      prompt: "Custom editorial reviewer",
    });
    expect(saved.ok).toBe(true);
    await device.settle();
    await settle();
    if (saved.ok) {
      expect(saved.data.bot.id).not.toBe("city-editor");
      expect(model.sources.state.getSnapshot().bots.some((b) => b.id === saved.data.bot.id)).toBe(true);
    }

    device.dispose();
  });
});

describe("dead-host offline cold read and local sign-off", () => {
  test("passes command schemas and offline probes, reads cached personal tasks on dead host, and signs deliverables with block + blob SVG/PNG media offline", async () => {
    const seededDataRows: { key: string; value: ValueMap }[] = [
      {
        key: "job_offline_1",
        value: {
          job: "job_offline_1",
          bot: "content",
          owner: "did:zu:ada",
          scope: "self",
          role: "editor",
          state: "done",
          ask: "Compile winter residency recap",
          steps: 4,
          tokens: 920,
          plan: [
            { title: "Parse transcript", status: "done" },
            { title: "Render diagram", status: "done" },
          ],
          checkpoints: [{ seq: 1, label: "Outline & charts", createdAt: NOW - 5_000, bytes: 18_432 }],
          deliverables: [
            {
              id: "deliv_art_1",
              kind: "post_article",
              title: "Winter Residency Recap",
              summary: "Highlights from four weeks of local-first workshops.",
              body: JSON.stringify({
                title: "Winter Residency Recap",
                lead: "Highlights from four weeks of local-first workshops.",
                blocks: [
                  { kind: "heading", level: 2, text: "Week One" },
                  { kind: "paragraph", text: "Residents assembled the community mesh and archive." },
                  { kind: "quote", text: "Own your keys on your own device.", cite: "Opening Circle" },
                  {
                    kind: "image",
                    cid: "bafkreislidesvgcid0001",
                    mime: "image/svg+xml",
                    caption: "Slide 1 SVG",
                    slide: 1,
                    timeLabel: "0:09",
                    cover: false,
                    width: "wide",
                  },
                  { kind: "image", cid: "bafkreiheroimagecid0002", caption: "Workshop diagram", cover: true, width: "wide" },
                  ...Array.from({ length: 150 }, (_, i) => ({ kind: "paragraph", text: `Section ${i}`, timeLabel: `${i}:10`, slide: 2 })),
                  { kind: "paragraph", text: "https://city.example.org/archive/e/winter" },
                ],
              }),
              createdAt: NOW - 2_000,
              blobs: [
                {
                  path: "outputs/diagram.png",
                  cid: "bafkreiheroimagecid0002",
                  mime: "image/png",
                  size: 24_576,
                  alt: "Workshop diagram",
                },
              ],
            },
            {
              id: "over_limit",
              kind: "post_article",
              title: "Long transcript",
              summary: "Needs splitting",
              body: JSON.stringify({ blocks: Array.from({ length: 361 }, (_, i) => ({ kind: "paragraph", text: `Paragraph ${i}` })) }),
              createdAt: NOW - 1_000,
            },
          ],
          events: [{ seq: 1, kind: "user", at: NOW - 8_000, data: '{"text":"Compile winter residency recap"}' }],
          createdAt: NOW - 8_000,
          updatedAt: NOW - 2_000,
        },
      },
    ];

    const appWithPreseededData: typeof demosApp = {
      ...demosApp,
      apply(ctx) {
        const origRead = ctx.data.read.bind(ctx.data);
        let firstRead = true;
        const wrappedCtx: typeof ctx = {
          ...ctx,
          data: {
            ...ctx.data,
            async read(type: string) {
              if (type === "demos/tasks" && firstRead) {
                firstRead = false;
                for (const row of seededDataRows) {
                  await ctx.data.write("demos/tasks", row.key, { ...row.value, historyVersion: 1, cityDid: "did:zu:city" });
                }
              }
              return origRead(type);
            },
          },
        };
        demosApp.apply(wrappedCtx);
      },
    };

    const deadHost = start(appWithPreseededData, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    seedCoordinatorRole(deadHost);
    await deadHost.settle();

    const model = deadHost.model<DemosModel>("demos");
    expect(checkCommandSchemas("demos", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("demos", model.commands, 500, { probeWrites: true })).toEqual([]);

    const status = await model.commands.status.run({});
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.data.canManageCity).toBe(true);
      expect(status.data.activeBot).toBe("pol");
      expect(status.data.scope).toBe("self");
      expect(status.data.totalTasks).toBe(1);
    }

    const opened = await model.commands.open.run({ job: "job_offline_1" });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.data.plan).toHaveLength(2);
      expect(opened.data.checkpoints).toHaveLength(1);
      expect(opened.data.deliverables).toHaveLength(2);
    }

    const cps = await model.commands.checkpoints.run({});
    expect(cps.ok).toBe(true);
    if (cps.ok) {
      expect(cps.data.job).toBe("job_offline_1");
      expect(cps.data.checkpoints[0]?.bytes).toBe(18_432);
    }

    const adoptedDraft = await model.commands.adopt.run({ deliverableId: "deliv_art_1" });
    expect(adoptedDraft.ok).toBe(true);
    if (adoptedDraft.ok) {
      expect(adoptedDraft.data.target).toBe("post_draft");
      expect(adoptedDraft.data.keys).toHaveLength(1);
    }
    const postDrafts = await deadHost.ctx.data.read("post/draft");
    expect(postDrafts).toHaveLength(1);
    expect(postDrafts[0]?.value.format).toBe("article");
    expect(postDrafts[0]?.value.title).toBe("Winter Residency Recap");
    const draftBlocks = postDrafts[0]?.value.blocks;
    expect(Array.isArray(draftBlocks) && draftBlocks).toHaveLength(156);
    if (!Array.isArray(draftBlocks)) throw new Error("Missing Post blocks");
    expect(draftBlocks[3]).toMatchObject({ cover: false, slide: 1, timeLabel: "0:09" });
    expect(draftBlocks[4]).toMatchObject({ cover: true });
    expect(draftBlocks.at(-2)).toMatchObject({ text: "Section 149", timeLabel: "149:10", slide: 2 });
    expect(draftBlocks.at(-1)).toMatchObject({ text: "https://city.example.org/archive/e/winter" });
    expect(await model.commands.adopt.run({ deliverableId: "over_limit" })).toMatchObject({ ok: false, error: { code: "invalid" } });
    expect(await deadHost.ctx.data.read("post/draft")).toHaveLength(1);
    const segments = postDrafts[0]?.value.segments;
    expect(Array.isArray(segments) && segments).toHaveLength(1);
    if (Array.isArray(segments) && segments[0] && typeof segments[0] === "object" && "media" in segments[0]) {
      expect(segments[0].media).toMatchObject([
        { cid: "bafkreislidesvgcid0001", mime: "image/svg+xml" },
        { cid: "bafkreiheroimagecid0002", mime: "image/png" },
      ]);
    }

    expect(deadHost.records("demos/receipt")).toHaveLength(0);
    await deadHost.settle();
    expect(model.sources.state.getSnapshot().receipts).toHaveLength(1);
    expect(model.sources.state.getSnapshot().receipts[0]?.pending).toBe(false);

    const dryRemove = await model.commands.remove.run({ job: "job_offline_1", dryRun: true });
    expect(dryRemove.ok).toBe(true);
    if (dryRemove.ok) expect(dryRemove.data.removed).toBe(false);

    const removed = await model.commands.remove.run({ job: "job_offline_1" });
    expect(removed.ok).toBe(true);
    const afterList = await model.commands.list.run({});
    expect(afterList.ok).toBe(true);
    if (afterList.ok) expect(afterList.data.total).toBe(0);
    deadHost.as("did:zu:other", ["coordinator"]);
    await deadHost.settle();
    expect(model.sources.state.getSnapshot().receipts).toEqual([]);
    deadHost.as("did:zu:ada", ["coordinator"]);
    await deadHost.settle();
    expect(model.sources.state.getSnapshot().receipts).toHaveLength(1);
    expect(await deadHost.ctx.data.read("post/draft")).toEqual(postDrafts);

    const disconnected = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: NOW,
      offline: true,
    });
    seedCoordinatorRole(disconnected);
    await disconnected.settle();
    const disconnectedModel = disconnected.model<DemosModel>("demos");
    const discStatus = await disconnectedModel.commands.status.run({});
    expect(discStatus.ok && discStatus.data.mode).toBe("none");
    const offlineDispatch = await disconnectedModel.commands.dispatch.run({ ask: "Run while offline" });
    expect(offlineDispatch.ok).toBe(false);
    if (!offlineDispatch.ok) expect(offlineDispatch.error.code).toBe("offline");

    deadHost.dispose();
    disconnected.dispose();
    expect(deadHost.activeUnits()).toBe(0);
    expect(disconnected.activeUnits()).toBe(0);
  });
});

describe("Personal assistant execution, large binary attachments, and local sign-off", () => {
  test("uses one Bot for editing, cataloging and notices under the signed-in coordinator, large base64 attachments, question answer, steer, restore, and signing post/note, arc/item, and notice/post", async () => {
    const coordDevice = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada", "did:zu:bob"],
      now: NOW,
    });
    seedCoordinatorRole(coordDevice);

    interface MockJob {
      job: string;
      bot: string;
      owner: string;
      role: string;
      ask: string;
      state: string;
      attachments: unknown[];
      answered?: string;
      steered?: string;
      restoredSeq?: number;
    }

    const jobs = new Map<string, MockJob>();
    const observedOwners: Array<{ readonly call: string; readonly owner: unknown }> = [];
    let seqCounter = 0;

    coordDevice.serve("agent", async (call, input) => {
      if (
        call === "start" ||
        call === "list" ||
        call === "bot-home" ||
        call === "bots-status" ||
        call === "memory-list" ||
        call === "routine-list"
      ) {
        observedOwners.push({ call, owner: input.owner });
      }
      if (call === "list") {
        return {
          jobs: [...jobs.values()].map((j) => ({
            job: j.job,
            bot: j.bot,
            owner: j.owner,
            role: j.role,
            state: j.state,
            ask: j.ask,
            steps: 3,
            tokens: 500,
            deliverableCount: 1,
            checkpointCount: 2,
            createdAt: NOW,
            updatedAt: NOW + 100,
          })),
        };
      }

      if (call === "start") {
        seqCounter += 1;
        const job = `dm_job_${seqCounter}`;
        const owner = typeof input.owner === "string" ? input.owner : "";
        const role = typeof input.role === "string" ? input.role : "general";
        const bot = typeof input.bot === "string" ? input.bot : "pol";
        const ask = typeof input.ask === "string" ? input.ask : "";
        expect(role).toBe("general");
        const state = ask.startsWith("Synthesize") ? "waiting_approval" : "done";
        jobs.set(job, {
          job,
          bot,
          owner,
          role,
          ask,
          state,
          attachments: Array.isArray(input.attachments) ? input.attachments : [],
        });
        return { job, bot, state: "queued", owner, role };
      }

      if (call === "get") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        if (j.state === "waiting_approval") {
          return {
            job: j.job,
            bot: j.bot,
            owner: j.owner,
            role: j.role,
            state: "waiting_approval",
            steps: 1,
            tokens: 150,
            question: {
              callId: "q_tone_1",
              prompt: "Which tone fits this community article?",
              options: ["Civic Narrative", "Technical Recap"],
            },
            plan: [
              { title: "Inspect deck & transcribe recording", status: "done" },
              { title: "Confirm editorial angle", status: "in_progress" },
            ],
            checkpoints: [{ seq: 1, label: "Parsed transcript", createdAt: NOW, bytes: 4096 }],
            deliverables: [],
            events: [
              { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: j.ask }) },
              { seq: 2, kind: "question", at: NOW + 10, data: '{"callId":"q_tone_1"}' },
            ],
          };
        }

        const deliverableByRequest = () => {
          if (j.ask.startsWith("Synthesize")) {
            return {
              id: `d_${j.job}`,
              kind: "post_article",
              title: "Community Townhall Article",
              summary: `Tone: ${j.answered ?? "Default"}`,
              body: JSON.stringify({
                title: "Community Townhall Article",
                lead: `Tone: ${j.answered ?? "Default"}${j.steered ? ` (${j.steered})` : ""}`,
                blocks: [
                  { kind: "heading", level: 2, text: "Key Outcomes" },
                  { kind: "paragraph", text: "Shared solar grid milestone reached." },
                  { kind: "image", cid: "bafkreislidesvg99", mime: "image/svg+xml", caption: "Slide 1: Grid" },
                  { kind: "image", cid: "bafkreichartcid002", caption: "Grid output chart" },
                ],
              }),
              createdAt: NOW + 50,
              blobs: [{ path: "chart.png", cid: "bafkreichartcid002", mime: "image/png", size: 8192, alt: "Grid chart" }],
            };
          }
          if (j.ask.startsWith("Curate")) {
            return {
              id: `d_${j.job}`,
              kind: "archive_batch",
              title: "Curated Seminar Batch",
              summary: "Two archive items extracted.",
              body: JSON.stringify({
                items: [
                  {
                    kind: "link",
                    title: "Protocol Specification",
                    url: "https://zuzalu.org/spec",
                    desc: "Reference spec link",
                    tags: ["protocol", "spec"],
                  },
                  {
                    kind: "note",
                    title: "Seminar Discussion Notes",
                    text: "Key takeaways on local device signing.",
                    tags: ["seminar"],
                  },
                ],
              }),
              createdAt: NOW + 50,
              blobs: [],
            };
          }
          if (j.ask.startsWith("Draft")) {
            return {
              id: `d_${j.job}`,
              kind: "bulletin_notice",
              title: "Friday Assembly",
              summary: "Weekly assembly notice.",
              body: JSON.stringify({
                title: "Friday Assembly",
                text: "Open assembly begins at 17:00 in the main hall.",
                pinned: true,
              }),
              createdAt: NOW + 50,
              blobs: [],
            };
          }
          return {
            id: `d_${j.job}`,
            kind: "report",
            title: "Attendance CSV Audit",
            summary: "Deduplicated 48 check-ins.",
            body: JSON.stringify({
              title: "Attendance CSV Audit",
              text: "Verified 48 unique resident check-ins across 3 sessions.",
              tags: ["audit"],
            }),
            createdAt: NOW + 50,
            blobs: [],
          };
        };

        return {
          job: j.job,
          bot: j.bot,
          owner: j.owner,
          role: j.role,
          state: j.state,
          steps: 3,
          tokens: 420,
          text: "Completed deliverable.",
          plan: [
            { title: "Read inputs", status: "done" },
            { title: "Generate deliverable", status: "done" },
          ],
          checkpoints: [
            { seq: 1, label: "Initial parse", createdAt: NOW, bytes: 4096 },
            { seq: 2, label: "Final deliverable", createdAt: NOW + 50, bytes: 12_288 },
          ],
          deliverables: [deliverableByRequest()],
          events: [
            { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: j.ask }) },
            { seq: 3, kind: "done", at: NOW + 50, data: '{"text":"Completed deliverable."}' },
          ],
        };
      }

      if (call === "approve") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        const parsed = typeof input.input === "string" ? (JSON.parse(input.input) as { answer?: string }) : {};
        j.answered = parsed.answer ?? "";
        j.state = "done";
        return { job: j.job, state: "queued" };
      }

      if (call === "say") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        j.steered = String(input.text);
        j.state = "done";
        return { job: j.job, state: "queued" };
      }

      if (call === "checkpoints") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        return {
          job: j.job,
          checkpoints: [
            { seq: 1, label: "Initial parse", createdAt: NOW, bytes: 4096 },
            { seq: 2, label: "Final deliverable", createdAt: NOW + 50, bytes: 12_288 },
          ],
        };
      }

      if (call === "restore") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        j.restoredSeq = Number(input.seq);
        if (typeof input.ask === "string" && input.ask) j.steered = input.ask;
        j.state = "done";
        return { job: j.job, state: "done", restoredSeq: j.restoredSeq };
      }

      if (call === "stop") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        j.state = "stopped";
        return { job: j.job, state: "stopped" };
      }

      return {};
    });

    await coordDevice.settle();
    await settle();
    const model = coordDevice.model<DemosModel>("demos");

    expect(model.sources.state.getSnapshot().activeBot.id).toBe("pol");
    expect(model.sources.state.getSnapshot().bots.map((b) => b.id)).toEqual(["pol"]);

    const selfScoped = await model.commands.dispatch.run({
      ask: "Run a quick personal check",
      scope: "self",
    });
    expect(selfScoped.ok).toBe(true);
    if (selfScoped.ok) {
      expect(selfScoped.data.owner).toBe("did:zu:ada");
      expect(selfScoped.data.scope).toBe("self");
    }
    expect(model.sources.state.getSnapshot().scope).toBe("self");

    const largeBase64 = "A".repeat(2_500_000);
    const d1 = await model.commands.dispatch.run({
      ask: "Synthesize townhall recording and slides into an illustrated article",
      bot: "pol",
      attachments: [
        { name: "townhall.m4a", mime: "audio/mp4", base64: largeBase64 },
        {
          name: "slides.pptx",
          mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          base64: "UEsDBBQ=",
        },
      ],
      idempotencyKey: "idem_content_1",
    });
    expect(d1.ok).toBe(true);
    if (!d1.ok) return;
    expect(d1.data.owner).toBe("did:zu:ada");
    expect(d1.data.scope).toBe("self");
    expect(d1.data.bot).toBe("pol");
    expect(d1.data.role).toBe("general");

    const d1Dup = await model.commands.dispatch.run({
      ask: "Synthesize townhall recording and slides into an illustrated article",
      bot: "pol",
      idempotencyKey: "idem_content_1",
    });
    expect(d1Dup.ok && d1Dup.data.job).toBe(d1.data.job);
    await settle();

    expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    expect(model.sources.state.getSnapshot().active?.question?.options).toEqual(["Civic Narrative", "Technical Recap"]);

    const ans = await model.commands.answer.run({ choice: "Civic Narrative" });
    expect(ans.ok).toBe(true);
    await settle();

    expect(model.sources.state.getSnapshot().active?.state).toBe("done");
    expect(model.sources.state.getSnapshot().active?.deliverables[0]?.summary).toContain("Civic Narrative");

    const steered = await model.commands.steer.run({ text: "Include Q4 numbers" });
    expect(steered.ok).toBe(true);
    await settle();
    expect(model.sources.state.getSnapshot().active?.deliverables[0]?.body).toContain("Include Q4 numbers");

    const restored = await model.commands.restore.run({ seq: 1, ask: "Branch with shorter lead" });
    expect(restored.ok).toBe(true);
    if (restored.ok) expect(restored.data.restoredSeq).toBe(1);
    await settle();

    const adoptNote = await model.commands.adopt.run({
      deliverableId: `d_${d1.data.job}`,
      target: "post_note",
    });
    expect(adoptNote.ok).toBe(true);
    expect(coordDevice.records("post/note")).toHaveLength(1);
    expect(coordDevice.records("post/note")[0]?.body).toMatchObject({
      media: [
        { cid: "bafkreislidesvg99", mime: "image/svg+xml" },
        { cid: "bafkreichartcid002", mime: "image/png" },
      ],
    });
    expect(coordDevice.records("demos/receipt")).toHaveLength(0);

    const d2 = await model.commands.dispatch.run({
      ask: "Curate seminar links and notes",
    });
    expect(d2.ok).toBe(true);
    if (!d2.ok) return;
    expect(d2.data.owner).toBe("did:zu:ada");
    await settle();

    const adoptArc = await model.commands.adopt.run({ deliverableId: `d_${d2.data.job}` });
    expect(adoptArc.ok).toBe(true);
    if (adoptArc.ok) expect(adoptArc.data.keys).toHaveLength(2);
    expect(coordDevice.records("arc/item")).toHaveLength(2);

    const d3 = await model.commands.dispatch.run({
      ask: "Draft Friday assembly notice",
    });
    expect(d3.ok).toBe(true);
    if (!d3.ok) return;
    expect(d3.data.owner).toBe("did:zu:ada");
    await settle();

    const adoptNotice = await model.commands.adopt.run({ deliverableId: `d_${d3.data.job}` });
    expect(adoptNotice.ok).toBe(true);
    expect(coordDevice.records("notice/post")).toHaveLength(1);
    expect(coordDevice.records("notice/post")[0]?.body).toEqual({
      title: "Friday Assembly",
      text: "Open assembly begins at 17:00 in the main hall.",
      pinned: true,
    });

    const d4 = await model.commands.dispatch.run({
      ask: "Audit attendance CSV",
      bot: "pol",
      attachments: [{ name: "checkins.bin", mime: "application/octet-stream", base64: "AQIDBA==" }],
    });
    expect(d4.ok).toBe(true);
    if (!d4.ok) return;
    expect(d4.data.owner).toBe("did:zu:ada");
    await settle();

    const adoptReport = await model.commands.adopt.run({ deliverableId: `d_${d4.data.job}` });
    expect(adoptReport.ok).toBe(true);
    expect(coordDevice.records("arc/item")).toHaveLength(3);

    expect(observedOwners.length).toBeGreaterThan(1);
    const selfStartEntries = observedOwners.filter((entry) => entry.call === "start" && entry.owner === "did:zu:ada");
    expect(selfStartEntries.length).toBeGreaterThan(1);
    expect(observedOwners.filter((entry) => entry !== selfStartEntries[0]).every((entry) => entry.owner === "did:zu:ada")).toBe(true);

    const stopped = await model.commands.stop.run({ job: d4.data.job });
    expect(stopped.ok).toBe(true);
    if (stopped.ok) expect(stopped.data.state).toBe("stopped");

    coordDevice.dispose();
  });

  test("manages private Bots, rejects non-coordinator forged records, attaches local plugin context, and executes cross-plugin actions via commandBus", async () => {
    const invoked: Array<{
      readonly app: string;
      readonly command: string;
      readonly args: Readonly<Record<string, unknown>>;
      readonly confirmed: boolean;
    }> = [];

    const fakeCommandBus = {
      async listApps() {
        return [
          {
            app: "notes",
            title: "Notes",
            summary: "Private device notes",
            commands: {
              list: {
                doc: "List private notes.",
                effect: "read" as const,
                args: { type: "map" as const, fields: { limit: { type: "integer" as const } } },
              },
            },
          },
          {
            app: "spaces",
            title: "Spaces",
            summary: "Public rooms and schedules",
            commands: {
              book: {
                doc: "Book a room.",
                effect: "write" as const,
                confirm: true,
                args: {
                  type: "map" as const,
                  req: ["room", "hours"],
                  fields: {
                    room: { type: "string" as const },
                    hours: { type: "integer" as const },
                  },
                },
              },
            },
          },
        ];
      },
      async describeApp(app: string) {
        const all = await this.listApps();
        return all.find((item) => item.app === app);
      },
      async invoke(
        app: string,
        command: string,
        args: Readonly<Record<string, unknown>> = {},
        options?: { readonly dryRun?: boolean; readonly confirmed?: boolean },
      ) {
        if (app === "notes" && command === "list") {
          return { ok: true as const, data: { notes: [{ id: "n1", text: "Residency brainstorm" }] } };
        }
        if (app === "spaces" && command === "book") {
          if (options?.dryRun) {
            return { ok: true as const, data: { dryRun: true, app, command, args } };
          }
          invoked.push({ app, command, args, confirmed: options?.confirmed === true });
          return { ok: true as const, data: { bookingId: "bk_1", room: args.room, hours: args.hours } };
        }
        return {
          ok: false as const,
          error: { code: "not_found" as const, retryable: false, messageKey: "Command not found." },
        };
      },
    };

    let lastStartPayload: ValueMap | undefined;
    const coord = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada", "did:zu:bob"],
      now: NOW,
      commandBus: fakeCommandBus,
      services: {
        agent: async (call, input) => {
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            lastStartPayload = input;
            return {
              job: "job_bus_1",
              bot: typeof input.bot === "string" ? input.bot : "content",
              owner: typeof input.owner === "string" ? input.owner : "did:zu:city",
              role: typeof input.role === "string" ? input.role : "editor",
              state: "done",
            };
          }
          if (call === "get") {
            return {
              job: "job_bus_1",
              bot: String(lastStartPayload?.bot),
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 2,
              tokens: 210,
              deliverables: [
                {
                  id: "deliv_act_1",
                  kind: "plugin_actions",
                  title: "Book Garden Hall",
                  summary: "Reserve Garden Hall for 2 hours.",
                  body: JSON.stringify({
                    actions: [
                      {
                        id: "act_1",
                        app: "spaces",
                        command: "book",
                        label: "Reserve Garden Hall",
                        args: { room: "Garden Hall", hours: 2 },
                      },
                    ],
                  }),
                  createdAt: NOW,
                },
                {
                  id: "ambiguous",
                  kind: "plugin_actions",
                  title: "Book rooms",
                  summary: "",
                  body: JSON.stringify({
                    actions: [
                      { app: "spaces", command: "book", args: { room: "Garden Hall" } },
                      { id: " ambiguous-act-0 ", app: "spaces", command: "book", args: { room: "Library" } },
                      { id: "other", app: "spaces", command: "book", args: { room: "Studio" } },
                    ],
                  }),
                  createdAt: NOW,
                },
              ],
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Book a room from notes"}' }],
            };
          }
          return {};
        },
      },
    });
    seedCoordinatorRole(coord);
    coord.seed("did:zu:bob", {
      type: "demos/bot",
      key: "city-forged",
      to: "did:zu:city",
      at: NOW - 1_000,
      body: {
        id: "city-forged",
        name: "Forged Bot",
        icon: "🏛️",
        role: "clerk",
        prompt: "Forged by non-coordinator",
        plugins: ["spaces"],
      },
    });
    await coord.settle();
    await settle();

    const coordModel = coord.model<DemosModel>("demos");

    const coordBots = await coordModel.commands.bots.run({});
    expect(coordBots.ok).toBe(true);
    if (coordBots.ok) {
      const ids = coordBots.data.bots.map((b) => b.id);
      expect(ids).toEqual(["pol"]);
      expect(ids).not.toContain("city-forged");
    }

    const savedSalonBot = await coordModel.commands.saveBot.run({
      name: "Salon Host",
      prompt: "Coordinate evening salons.",
      plugins: ["spaces", "notes"],
    });
    expect(savedSalonBot.ok).toBe(true);
    const salonBotId = savedSalonBot.ok ? savedSalonBot.data.bot.id : "city-salon-host";
    expect(coord.records("demos/bot")).toHaveLength(1);

    const dispatched = await coordModel.commands.dispatch.run({
      ask: "Turn notes into a workshop booking",
      bot: salonBotId,
      includeLocalPluginContext: true,
    });
    expect(dispatched.ok).toBe(true);
    expect(lastStartPayload?.bot).toBe(salonBotId);
    expect(lastStartPayload?.owner).toBe("did:zu:ada");
    expect(String(lastStartPayload?.soul)).toContain("Coordinate evening salons.");
    expect(lastStartPayload?.continueBot).toBe(true);
    expect(typeof lastStartPayload?.pluginSchemas).toBe("string");
    expect(String(lastStartPayload?.pluginSchemas)).toContain("notes");
    const stagedAtts = Array.isArray(lastStartPayload?.attachments) ? lastStartPayload.attachments : [];
    expect(stagedAtts.some((a) => typeof a === "object" && a !== null && "name" in a && a.name === "local-notes-list.json")).toBe(true);
    await settle();

    expect(coordModel.commands.runAction.confirm).toBe(true);

    const rejectedSelfDemos = await coordModel.commands.runAction.run({
      app: "demos",
      command: "remove",
      argsJson: JSON.stringify({ job: "job_bus_1" }),
    });
    expect(rejectedSelfDemos.ok).toBe(false);
    if (!rejectedSelfDemos.ok) expect(rejectedSelfDemos.error.code).toBe("forbidden");
    expect(invoked).toHaveLength(0);

    await coordModel.commands.configure.run({ disabledPlugins: ["spaces"] });
    const rejectedUngranted = await coordModel.commands.runAction.run({
      deliverableId: "deliv_act_1",
      actionId: "act_1",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Garden Hall", hours: 2 }),
    });
    expect(rejectedUngranted.ok).toBe(false);
    if (!rejectedUngranted.ok) expect(rejectedUngranted.error.code).toBe("forbidden");
    expect(invoked).toHaveLength(0);

    await coordModel.commands.configure.run({ disabledPlugins: [] });

    const executedDirect = await coordModel.commands.runAction.run({
      job: "",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Garden Hall", hours: 2 }),
    });
    expect(executedDirect.ok).toBe(true);
    expect(invoked).toEqual([{ app: "spaces", command: "book", args: { room: "Garden Hall", hours: 2 }, confirmed: true }]);
    expect(coord.records("demos/receipt")).toHaveLength(0);
    expect(coordModel.sources.state.getSnapshot().receipts.some((r) => r.target === "plugin_command" && r.pending === false)).toBe(true);

    const proposal = {
      job: "job_bus_1",
      deliverableId: "deliv_act_1",
      actionId: "act_1",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Garden Hall", hours: 2 }),
    };
    const run = coordModel.commands.runAction.run;
    for (const actionId of ["ambiguous-act-0", "other"]) {
      expect(await run({ ...proposal, deliverableId: "ambiguous", actionId })).toMatchObject({
        ok: false,
        error: { code: "conflict" },
      });
    }
    expect(invoked).toHaveLength(1);
    expect((await run(proposal)).ok).toBe(true);
    expect((await run(proposal)).ok).toBe(true);
    expect(invoked).toHaveLength(2);
    expect(await run({ ...proposal, argsJson: JSON.stringify({ room: "Garden Hall", hours: 3 }) })).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
    expect(await run({ ...proposal, actionId: "unknown" })).toMatchObject({ ok: false });
    expect(await run({ ...proposal, deliverableId: "" })).toMatchObject({ ok: false });
    expect(invoked).toHaveLength(2);

    coord.dispose();
  });
});

describe("P0 reliability: unconfigured svc.agent mode, watch backoff, reload recovery, non-question tool approvals, and checkpoint restore", () => {
  test("delayed starts stay in their own bot and cannot switch the user back", async () => {
    let started = () => {};
    let release = () => {};
    const didStart = new Promise<void>((resolve) => {
      started = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (call) => {
          if (call === "state") return { key: "ok" };
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            started();
            await resume;
          }
          if (call === "get" || call === "start")
            return {
              job: "delayed-content",
              owner: "did:zu:ada",
              bot: "content",
              role: "editor",
              state: "done",
              ask: "Prepare an article",
              text: "Ready",
              steps: 1,
              tokens: 12,
              events: [],
              createdAt: NOW,
              updatedAt: NOW,
            };
          return {};
        },
      },
    });
    try {
      seedCoordinatorRole(device);
      await seedContent(device);
      await device.settle();
      const model = device.model<DemosModel>("demos");
      await model.commands.configure.run({ bot: "content" });
      const pending = model.commands.dispatch.run({ bot: "content", ask: "Prepare an article" });
      await didStart;
      await model.commands.configure.run({ bot: "pol" });
      release();
      expect((await pending).ok).toBe(true);
      const snap = model.sources.state.getSnapshot();
      expect(snap.activeBot.id).toBe("pol");
      expect(snap.active).toBeUndefined();
      expect(snap.tasks.some((task) => task.job === "delayed-content")).toBe(true);
      await model.commands.configure.run({ bot: "content" });
      expect(model.sources.state.getSnapshot().active?.job).toBe("delayed-content");
      expect(await model.commands.dispatch.run({ bot: "removed", ask: "Do not start" })).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
    } finally {
      release();
      device.dispose();
    }
  });

  test("sets mode to none when svc.agent reports unconfigured key without falling back to personal AI", async () => {
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (call) => {
          if (call === "state") return { key: "missing", provider: "DeepSeek" };
          if (call === "list") return { jobs: [] };
          if (call === "start") throw new Error("no DeepSeek key is configured for this city");
          return {};
        },
      },
    });
    seedCoordinatorRole(device);
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    expect(model.sources.state.getSnapshot().mode).toBe("none");

    const res = await model.commands.dispatch.run({ ask: "Check operations" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("external_failed");

    device.dispose();
  });

  test("applies watch exponential backoff across transient errors, keeps multi-bot pollers alive on bot switch, recovers on reload, and persists delete tombstones", async () => {
    const pauseDelays: number[] = [];
    const sharedData = new Map<string, Map<string, ValueMap>>();

    const makeApp = (): typeof demosApp => ({
      ...demosApp,
      apply(ctx) {
        const origPause = ctx.clock.pause?.bind(ctx.clock);
        const customClock: typeof ctx.clock = {
          now: () => ctx.clock.now(),
          zone: (at?: number) => ctx.clock.zone(at),
          ...(ctx.clock.day !== undefined ? { day: ctx.clock.day } : {}),
          async pause(ms?: number) {
            if (ms !== undefined && ms >= 200) pauseDelays.push(ms);
            if (origPause) await origPause(0);
          },
        };
        const customData: typeof ctx.data = {
          async read(type: string) {
            const bucket = sharedData.get(type);
            if (!bucket) return [];
            return [...bucket.entries()].map(([key, value]) => ({ key, value }));
          },
          async write(type: string, key: string, value: ValueMap) {
            let bucket = sharedData.get(type);
            if (!bucket) {
              bucket = new Map();
              sharedData.set(type, bucket);
            }
            bucket.set(key, value);
          },
          async remove(type: string, key: string) {
            sharedData.get(type)?.delete(key);
          },
        };
        const proxiedCtx = new Proxy(ctx, {
          get(target, prop, receiver) {
            if (prop === "clock") return customClock;
            if (prop === "data") return customData;
            const val: unknown = Reflect.get(target, prop, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
        demosApp.apply(proxiedCtx);
      },
    });

    let job1Started = false;
    let job1Gets = 0;
    let job2State = "running";
    let permanentRefusalMode = false;

    const serveAgent = (dev: ReturnType<typeof start>) => {
      dev.serve("agent", async (call, input) => {
        if (call === "state") return { key: "ok", provider: "DeepSeek" };
        if (call === "list") {
          return {
            jobs: [
              ...(job1Started
                ? [
                    {
                      job: "job_backoff_1",
                      bot: "content",
                      owner: "did:zu:ada",
                      role: "editor",
                      state: "done",
                      ask: "[Standing instructions: Synthesize talks.]\n\nWrite spring recap",
                      steps: 2,
                      tokens: 180,
                      deliverableCount: 1,
                      checkpointCount: 0,
                      createdAt: NOW,
                      updatedAt: NOW + 50,
                    },
                  ]
                : []),
              {
                job: "job_deleted_1",
                bot: "pol",
                owner: "did:zu:ada",
                role: "general",
                state: "done",
                ask: "Old task to delete",
                steps: 1,
                tokens: 40,
                deliverableCount: 0,
                checkpointCount: 0,
                createdAt: NOW - 100,
                updatedAt: NOW - 50,
              },
              {
                job: "job_reload_finished",
                bot: "pol",
                owner: "did:zu:ada",
                role: "general",
                state: "done",
                ask: "[Standing instructions: Coordinate city.]\n\nFinished while tab closed",
                steps: 2,
                tokens: 120,
                deliverableCount: 1,
                checkpointCount: 0,
                createdAt: NOW - 20,
                updatedAt: NOW + 80,
              },
            ],
          };
        }
        if (call === "start") {
          const bot = typeof input.bot === "string" ? input.bot : "content";
          if (bot === "content") {
            job1Started = true;
            return { job: "job_backoff_1", bot, owner: "did:zu:ada", role: "editor", state: "running" };
          }
          return { job: "job_other_bot", bot, owner: "did:zu:ada", role: "general", state: "running" };
        }
        if (call === "get") {
          const jobId = String(input.job);
          if (jobId === "job_backoff_1") {
            if (permanentRefusalMode) {
              throw Object.assign(new Error("permanent upstream refusal"), { word: "deny", status: 403 });
            }
            job1Gets += 1;
            if (job1Gets <= 4) {
              throw new Error(`transient gateway error ${job1Gets}`);
            }
            return {
              job: "job_backoff_1",
              bot: "content",
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 2,
              tokens: 180,
              text: "Recovered after backoff.",
              deliverables: [
                {
                  id: "deliv_rec_1",
                  kind: "report",
                  title: "Spring Recap",
                  summary: "Recovered summary",
                  body: JSON.stringify({ title: "Spring Recap", text: "Full recovered report." }),
                  createdAt: NOW + 50,
                },
              ],
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Write spring recap"}' }],
            };
          }
          if (jobId === "job_other_bot") {
            return {
              job: "job_other_bot",
              bot: "pol",
              owner: "did:zu:ada",
              role: "general",
              state: job2State,
              steps: 1,
              tokens: 90,
              ...(job2State === "done" ? { text: "Background bot completed while viewing Content." } : {}),
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check room calendar"}' }],
            };
          }
          if (jobId === "job_reload_finished") {
            return {
              job: "job_reload_finished",
              bot: "pol",
              owner: "did:zu:ada",
              role: "general",
              state: "done",
              steps: 2,
              tokens: 120,
              text: "Hydrated on refresh.",
              deliverables: [
                {
                  id: "deliv_reload_1",
                  kind: "report",
                  title: "Hydrated Deliverable",
                  summary: "Loaded automatically",
                  body: JSON.stringify({ title: "Hydrated Deliverable", text: "Hydrated content" }),
                  createdAt: NOW + 80,
                },
              ],
              events: [
                {
                  seq: 1,
                  kind: "user",
                  at: NOW - 20,
                  data: '{"ask":"[Standing instructions: Coordinate city.]\\n\\nFinished while tab closed"}',
                },
              ],
            };
          }
          return {
            job: jobId,
            bot: "pol",
            owner: "did:zu:ada",
            role: "general",
            state: "done",
            steps: 1,
            tokens: 40,
            text: "Old task",
            events: [],
          };
        }
        return {};
      });
    };

    const dev1 = start(makeApp(), {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
    });
    seedCoordinatorRole(dev1);
    await seedContent(dev1);
    serveAgent(dev1);
    await dev1.settle();
    await settle();

    const model1 = dev1.model<DemosModel>("demos");

    const reloadHydrated = await model1.commands.open.run({ job: "job_reload_finished" });
    expect(reloadHydrated.ok).toBe(true);
    if (reloadHydrated.ok) {
      expect(reloadHydrated.data.text).toBe("Hydrated on refresh.");
      expect(reloadHydrated.data.deliverables).toHaveLength(1);
    }
    const listSummary = model1.sources.state.getSnapshot().tasks.find((t) => t.job === "job_reload_finished");
    expect(listSummary?.ask).toBe("Finished while tab closed");

    pauseDelays.length = 0;
    const dBackoff = await model1.commands.dispatch.run({ ask: "Write spring recap", bot: "content" });
    expect(dBackoff.ok).toBe(true);
    await settle();
    expect(pauseDelays).toHaveLength(4);
    expect(pauseDelays[0]).toBeGreaterThanOrEqual(200);
    expect(pauseDelays[0]).toBeLessThanOrEqual(400);
    expect(pauseDelays[1]).toBeGreaterThanOrEqual(400);
    expect(pauseDelays[1]).toBeLessThanOrEqual(800);
    expect(pauseDelays[2]).toBeGreaterThanOrEqual(800);
    expect(pauseDelays[2]).toBeLessThanOrEqual(1600);
    expect(pauseDelays[3]).toBeGreaterThanOrEqual(1600);
    expect(pauseDelays[3]).toBeLessThanOrEqual(3200);
    expect(model1.sources.state.getSnapshot().error).toBeUndefined();
    expect(model1.sources.state.getSnapshot().active?.state).toBe("done");
    expect(model1.sources.state.getSnapshot().active?.text).toBe("Recovered after backoff.");

    const dOther = await model1.commands.dispatch.run({ ask: "Check room calendar", bot: "pol" });
    expect(dOther.ok).toBe(true);
    await model1.commands.configure.run({ bot: "content" });
    job2State = "done";
    await settle();
    const otherAfterSwitch = await model1.commands.open.run({ job: "job_other_bot" });
    expect(otherAfterSwitch.ok && otherAfterSwitch.data.state).toBe("done");
    expect(otherAfterSwitch.ok && otherAfterSwitch.data.text).toBe("Background bot completed while viewing Content.");

    const removed = await model1.commands.remove.run({ job: "job_deleted_1" });
    expect(removed.ok).toBe(true);
    await model1.commands.configure.run({ refresh: true });
    expect(model1.sources.state.getSnapshot().tasks.some((t) => t.job === "job_deleted_1")).toBe(false);

    permanentRefusalMode = true;
    pauseDelays.length = 0;
    await model1.commands.dispatch.run({ ask: "Trigger permanent refusal", bot: "content" });
    await settle();
    await settle();
    expect(model1.sources.state.getSnapshot().error).toContain("permanent upstream refusal");

    dev1.dispose();

    const dev2 = start(makeApp(), {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW + 1000,
    });
    seedCoordinatorRole(dev2);
    await seedContent(dev2);
    serveAgent(dev2);
    await dev2.settle();
    await settle();
    const model2 = dev2.model<DemosModel>("demos");
    expect(model2.sources.state.getSnapshot().tasks.some((t) => t.job === "job_deleted_1")).toBe(false);
    dev2.dispose();
  });

  test("preserves non-question tool arguments on approve, clears ghost deliverables on checkpoint restore, and keeps draft receipts local", async () => {
    const approveCalls: ValueMap[] = [];
    let currentPhase: "tool_pending" | "has_deliverable" | "restored_empty" = "tool_pending";

    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (call, input) => {
          if (call === "state") return { key: "ok", provider: "DeepSeek" };
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            currentPhase = "tool_pending";
            return {
              job: "job_tool_1",
              bot: typeof input.bot === "string" ? input.bot : "content",
              owner: "did:zu:ada",
              role: "editor",
              state: "queued",
            };
          }
          if (call === "get") {
            if (currentPhase === "tool_pending") {
              return {
                job: "job_tool_1",
                bot: "content",
                owner: "did:zu:ada",
                role: "editor",
                state: "waiting_approval",
                steps: 1,
                tokens: 100,
                pending: {
                  callId: "call_exec_1",
                  tool: "sandbox_exec",
                  input: JSON.stringify({ language: "python", code: "print(42)" }),
                },
                checkpoints: [{ seq: 1, label: "Before deliverable", createdAt: NOW, bytes: 1024 }],
                events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Run analysis"}' }],
              };
            }
            if (currentPhase === "has_deliverable") {
              return {
                job: "job_tool_1",
                bot: "content",
                owner: "did:zu:ada",
                role: "editor",
                state: "done",
                steps: 2,
                tokens: 220,
                text: "Analysis complete.",
                plan: [{ title: "Execute script", status: "done" }],
                checkpoints: [
                  { seq: 1, label: "Before deliverable", createdAt: NOW, bytes: 1024 },
                  { seq: 2, label: "After deliverable", createdAt: NOW + 20, bytes: 2048 },
                ],
                deliverables: [
                  {
                    id: "deliv_draft_1",
                    kind: "post_article",
                    title: "City Analysis Draft",
                    summary: "City summary",
                    body: JSON.stringify({
                      title: "City Analysis Draft",
                      lead: "City summary",
                      blocks: [{ kind: "paragraph", text: "Computed 42." }],
                    }),
                    createdAt: NOW + 20,
                  },
                ],
                events: [
                  { seq: 1, kind: "user", at: NOW, data: '{"text":"Run analysis"}' },
                  { seq: 2, kind: "done", at: NOW + 20, data: '{"text":"Analysis complete."}' },
                ],
              };
            }
            return {
              job: "job_tool_1",
              bot: "content",
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 1,
              tokens: 100,
              checkpoints: [
                { seq: 1, label: "Before deliverable", createdAt: NOW, bytes: 1024 },
                { seq: 2, label: "After deliverable", createdAt: NOW + 20, bytes: 2048 },
              ],
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Run analysis"}' }],
            };
          }
          if (call === "approve") {
            approveCalls.push(input);
            currentPhase = "has_deliverable";
            return { job: "job_tool_1", state: "queued" };
          }
          if (call === "restore") {
            currentPhase = "restored_empty";
            return { job: "job_tool_1", state: "done", restoredSeq: Number(input.seq) };
          }
          return {};
        },
      },
    });
    seedCoordinatorRole(device);
    await seedContent(device);
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");

    await model.commands.dispatch.run({ ask: "Run analysis", bot: "content" });
    await settle();
    expect(model.sources.state.getSnapshot().active?.pending?.tool).toBe("sandbox_exec");

    const approvedEmpty = await model.commands.answer.run({ allow: true });
    expect(approvedEmpty.ok).toBe(true);
    expect(approveCalls).toHaveLength(1);
    expect(approveCalls[0]?.allow).toBe(true);
    expect(approveCalls[0]?.input).toBeUndefined();
    await settle();

    expect(model.sources.state.getSnapshot().active?.deliverables).toHaveLength(1);

    const draftAdopt = await model.commands.adopt.run({ deliverableId: "deliv_draft_1", target: "post_draft" });
    expect(draftAdopt.ok).toBe(true);
    expect(device.records("demos/receipt")).toHaveLength(0);

    const restored = await model.commands.restore.run({ seq: 1 });
    expect(restored.ok).toBe(true);
    const afterRestore = model.sources.state.getSnapshot().active;
    expect(afterRestore?.deliverables).toEqual([]);
    expect(afterRestore?.plan).toEqual([]);
    expect(afterRestore?.text).toBeUndefined();

    device.dispose();
  });
});

describe("Agent Studio v2: projectHomeTurns, rich HTML sanitization, adaptive poller, memories, routines, and handoff under personal ownership", () => {
  test("projects chronological multi-turn events with attachments, steer, routine, handoff, web citations, and live draftText", () => {
    const detail: DemosTaskDetail = {
      job: "job_turns_1",
      bot: "content",
      owner: "did:zu:ada",
      scope: "self",
      role: "editor",
      state: "running",
      ask: "Summarize community energy notes",
      steps: 4,
      tokens: 640,
      draftText: "Drafting section two with live metrics [1]...",
      pollMs: 150,
      plan: [],
      checkpoints: [{ seq: 3, label: "Fetched sources", createdAt: NOW + 30, bytes: 4096 }],
      deliverables: [
        {
          id: "deliv_t1",
          kind: "post_article",
          title: "Solar Microgrid Recap",
          summary: "Clean energy summary",
          body: JSON.stringify({
            title: "Solar Microgrid Recap",
            blocks: [
              {
                kind: "paragraph",
                html: '<p>Verified <strong>42 kW</strong> output and <a href="https://zuzalu.org/grid">grid report</a><script>alert(1)</script> <a href="javascript:evil()">bad</a></p><ul><li><em>North</em> array</li><li><code>18.4 kWh</code> battery</li></ul>',
              },
            ],
          }),
          createdAt: NOW + 40,
          blobs: [],
        },
      ],
      events: [
        {
          seq: 1,
          kind: "routine",
          at: NOW,
          data: JSON.stringify({
            routineId: "rt_morning",
            name: "Morning Energy Check",
            triggerKind: "schedule",
            schedule: "daily:08:00",
          }),
        },
        {
          seq: 2,
          kind: "user",
          at: NOW + 1,
          data: JSON.stringify({ text: "[Routine: Morning Energy Check]\nCheck solar metrics" }),
        },
        {
          seq: 3,
          kind: "tool_call",
          at: NOW + 10,
          data: JSON.stringify({
            callId: "c_web_1",
            tool: "web_search",
            input: { query: "community microgrid benchmarks" },
          }),
        },
        {
          seq: 4,
          kind: "tool_result",
          at: NOW + 15,
          data: JSON.stringify({
            callId: "c_web_1",
            tool: "web_search",
            ok: true,
            output: JSON.stringify({
              provider: "brave",
              results: [
                {
                  url: "https://zuzalu.org/grid-2026",
                  site: "zuzalu.org",
                  title: "Civic Microgrid Report 2026",
                  snippet: "Peak solar output reached 42 kW.",
                },
              ],
            }),
          }),
        },
        {
          seq: 5,
          kind: "assistant",
          at: NOW + 20,
          data: JSON.stringify({ text: "Initial benchmark comparison is ready [1]." }),
        },
        {
          seq: 6,
          kind: "checkpoint",
          at: NOW + 30,
          data: JSON.stringify({ seq: 3, label: "Fetched sources" }),
        },
        {
          seq: 7,
          kind: "deliverable",
          at: NOW + 40,
          data: JSON.stringify({ id: "deliv_t1" }),
        },
        {
          seq: 8,
          kind: "user",
          at: NOW + 50,
          data: JSON.stringify({
            text: "Fold in the attached inverter log",
            attachments: ["uploads/inverter-q4.csv", "local-notes-list.json"],
            localContext: true,
          }),
        },
        {
          seq: 9,
          kind: "steer",
          at: NOW + 55,
          data: JSON.stringify({ text: "Keep the lead under 40 words" }),
        },
        {
          seq: 10,
          kind: "handoff",
          at: NOW + 60,
          data: JSON.stringify({
            fromBot: "pol",
            toBot: "content",
            summary: "Verified schedule availability.",
            ask: "Add Friday demo time",
            includeWorkspace: true,
          }),
        },
      ],
      createdAt: NOW,
      updatedAt: NOW + 65,
    };

    const turns = projectHomeTurns(detail);
    expect(turns.map((t) => t.kind)).toEqual(["routine", "assistant", "checkpoint", "deliverable", "user", "user", "handoff", "assistant"]);

    expect(turns[1]).toMatchObject({ citations: [{ title: "Civic Microgrid Report 2026" }] });
    const deliv = detail.deliverables[0];
    expect(deliv).toBeDefined();
    if (deliv) {
      const preview = previewDeliverable(deliv);
      expect(preview.kind).toBe("post_article");
      if (preview.kind === "post_article") {
        const rich = preview.blocks[0]?.richBlocks ?? [];
        expect(rich.map((b) => b.kind)).toEqual(["paragraph", "ul"]);
        const serialized = JSON.stringify(rich);
        expect(serialized).not.toContain("alert(1)");
        expect(serialized).not.toContain("javascript:");
        expect(serialized).toContain("https://zuzalu.org/grid");
      }
    }
  });

  test("computes adaptive streaming/backoff poll intervals and preserves pending flag on unconfirmed City Agents", () => {
    expect(computeAdaptivePollDelayMs({ draftText: "Streaming token", pollMs: 400 }, 0)).toBe(150);
    expect(computeAdaptivePollDelayMs({ pollMs: 220 }, 0)).toBe(220);
    expect(computeAdaptivePollDelayMs({ pollMs: 60000 }, 0)).toBe(15000);
    expect(computeAdaptivePollDelayMs({}, 0)).toBe(400);
    expect(computeAdaptivePollDelayMs(undefined, 1)).toBe(400);
    expect(computeAdaptivePollDelayMs(undefined, 2)).toBe(800);
    expect(computeAdaptivePollDelayMs(undefined, 3)).toBe(1600);
    expect(computeAdaptivePollDelayMs(undefined, 5)).toBe(6400);
    expect(computeAdaptivePollDelayMs(undefined, 6)).toBe(10000);

    const merged = mergeCityBots(
      [
        {
          key: "content",
          cid: "bafkreicontent",
          id: "content",
          by: "did:zu:ada",
          name: "Content",
          icon: "✒️",
          role: "editor",
          prompt: "Updated Content prompt",
          plugins: ["post", "archive"],
          removed: false,
          at: NOW,
          pending: true,
        },
        {
          key: "city-salon",
          cid: "bafkreisalon",
          id: "city-salon",
          by: "did:zu:ada",
          name: "Salon Host",
          icon: "🏛️",
          role: "clerk",
          prompt: "Host salons",
          plugins: ["events"],
          removed: false,
          at: NOW,
          pending: true,
        },
      ],
      new Set(["did:zu:ada"]),
    );
    const contentBot = merged.find((b) => b.id === "content");
    const salon = merged.find((b) => b.id === "city-salon");
    expect(contentBot?.pending).toBe(true);
    expect(contentBot?.custom).toBeUndefined();
    expect(salon?.pending).toBe(true);
    expect(salon?.custom).toBe(true);
  });

  test("drives Memory CRUD, Routine schedule/event CRUD & Run Now, Bot Handoff, Checkpoint Branching, follow-up Steer with attachments, and Web taint locking with owner = did:zu:ada", async () => {
    const startCalls: ValueMap[] = [];
    const sayCalls: ValueMap[] = [];
    const handoffCalls: ValueMap[] = [];
    const ownerCheckedCalls: Array<{ readonly call: string; readonly owner: unknown }> = [];
    const storedMemories: Array<{ id: string; bot: string; topic: string; text: string; updatedAt: number }> = [];
    const storedRoutines: Array<{
      id: string;
      bot: string;
      owner: string;
      role: string;
      name: string;
      prompt: string;
      enabled: boolean;
      triggerKind: string;
      schedule?: string;
      eventType?: string;
      updatedAt: number;
    }> = [];
    let nextTainted = false;

    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (call, input) => {
          if (
            call === "start" ||
            call === "list" ||
            call === "bot-home" ||
            call === "bots-status" ||
            call === "memory-list" ||
            call === "memory-save" ||
            call === "memory-delete" ||
            call === "routine-list" ||
            call === "routine-save" ||
            call === "routine-delete" ||
            call === "routine-run" ||
            call === "handoff"
          ) {
            ownerCheckedCalls.push({ call, owner: input.owner });
          }
          if (call === "state") return { key: "ok", provider: "DeepSeek" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "content",
                  owner: "did:zu:ada",
                  latestJob: "job_home_1",
                  state: "done",
                  unread: 2,
                  tainted: nextTainted,
                  summary: "Drafted energy lead",
                  updatedAt: NOW + 10,
                },
              ],
            };
          }
          if (call === "memory-list") {
            const bot = String(input.bot ?? "");
            return { memories: storedMemories.filter((m) => m.bot === bot) };
          }
          if (call === "memory-save") {
            const mem = {
              id: typeof input.id === "string" ? input.id : `mem_${storedMemories.length + 1}`,
              bot: String(input.bot),
              topic: typeof input.topic === "string" && input.topic ? input.topic : "general",
              text: String(input.text),
              updatedAt: NOW + 5,
            };
            const idx = storedMemories.findIndex((m) => m.id === mem.id);
            if (idx >= 0) storedMemories[idx] = mem;
            else storedMemories.push(mem);
            return { memory: mem };
          }
          if (call === "memory-delete") {
            const id = String(input.id);
            const idx = storedMemories.findIndex((m) => m.id === id);
            if (idx >= 0) storedMemories.splice(idx, 1);
            return { deleted: true, id };
          }
          if (call === "routine-list") {
            const bot = typeof input.bot === "string" ? input.bot : undefined;
            return { routines: bot ? storedRoutines.filter((r) => r.bot === bot) : storedRoutines };
          }
          if (call === "routine-save") {
            const triggerKind = typeof input.eventType === "string" && input.eventType ? "event" : "schedule";
            const rt = {
              id: typeof input.id === "string" ? input.id : `rt_${storedRoutines.length + 1}`,
              bot: String(input.bot),
              owner: String(input.owner),
              role: typeof input.role === "string" ? input.role : "editor",
              name: String(input.name),
              prompt: String(input.prompt),
              enabled: input.enabled !== false,
              triggerKind,
              ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
              ...(typeof input.eventType === "string" ? { eventType: input.eventType } : {}),
              updatedAt: NOW + 8,
            };
            const idx = storedRoutines.findIndex((r) => r.id === rt.id);
            if (idx >= 0) storedRoutines[idx] = rt;
            else storedRoutines.push(rt);
            return { routine: rt };
          }
          if (call === "routine-delete") {
            const id = String(input.id);
            const idx = storedRoutines.findIndex((r) => r.id === id);
            if (idx >= 0) storedRoutines.splice(idx, 1);
            return { deleted: true, id };
          }
          if (call === "routine-run") {
            return { job: "job_routine_run_1", state: "done" };
          }
          if (call === "handoff") {
            handoffCalls.push(input);
            return { job: "job_handoff_dest", state: "done", toBot: String(input.toBot) };
          }
          if (call === "start") {
            startCalls.push(input);
            const jobId = `job_start_${startCalls.length}`;
            return {
              job: jobId,
              bot: typeof input.bot === "string" ? input.bot : "content",
              owner: String(input.owner),
              role: typeof input.role === "string" ? input.role : "editor",
              state: "done",
            };
          }
          if (call === "say") {
            sayCalls.push(input);
            return { job: String(input.job), state: "done" };
          }
          if (call === "get") {
            const jobId = String(input.job);
            const bot = jobId === "job_handoff_dest" ? "pol" : "content";
            return {
              job: jobId,
              bot,
              owner: "did:zu:ada",
              role: bot === "pol" ? "general" : "editor",
              state: "done",
              steps: 2,
              tokens: 200,
              tainted: nextTainted,
              text: `Completed ${jobId}`,
              checkpoints: [{ seq: 1, label: "Outline checkpoint", createdAt: NOW, bytes: 2048 }],
              deliverables: [],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Initial prompt"}' },
                { seq: 2, kind: "assistant", at: NOW + 5, data: JSON.stringify({ text: `Completed ${jobId}` }) },
              ],
            };
          }
          return {};
        },
      },
    });
    seedCoordinatorRole(device);
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    await seedContent(device);
    expect(model.sources.state.getSnapshot().botStatuses.content?.unread).toBe(2);

    const savedMem = await model.commands.saveMemory.run({
      bot: "content",
      topic: "style",
      text: "Prefer concise active-voice headings.",
    });
    expect(savedMem.ok).toBe(true);
    expect(model.sources.state.getSnapshot().memories).toHaveLength(1);

    const memId = savedMem.ok ? savedMem.data.memory.id : "";
    const delMem = await model.commands.deleteMemory.run({ id: memId, bot: "content" });
    expect(delMem.ok).toBe(true);
    expect(model.sources.state.getSnapshot().memories).toHaveLength(0);

    const savedRt = await model.commands.saveRoutine.run({
      bot: "pol",
      name: "Daily Event Check",
      prompt: "Check events and room conflicts.",
      schedule: "daily:08:00",
    });
    expect(savedRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(1);
    const rtId = savedRt.ok ? savedRt.data.routine.id : "";

    const ranRt = await model.commands.runRoutine.run({ id: rtId, bot: "pol" });
    expect(ranRt.ok && ranRt.data.job).toBe("job_routine_run_1");
    await settle();

    const delRt = await model.commands.deleteRoutine.run({ id: rtId, bot: "pol" });
    expect(delRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(0);

    await model.commands.dispatch.run({ ask: "Research solar pricing", bot: "content", web: true });
    expect(startCalls.at(-1)?.uses).toEqual(["records", "blobs", "vision", "web", "art"]);
    await settle();

    const steeredWithFile = await model.commands.steer.run({
      text: "Compare against this quote",
      attachments: [{ name: "quote.txt", mime: "text/plain", text: "Inverter: 1200" }],
    });
    expect(steeredWithFile.ok).toBe(true);
    expect(sayCalls).toHaveLength(1);
    expect(Array.isArray(sayCalls[0]?.attachments) && sayCalls[0]?.attachments).toHaveLength(1);
    expect(sayCalls[0]?.soul).toBe("");
    expect(startCalls.at(-1)?.soul).toBe("");

    nextTainted = true;
    await model.commands.configure.run({ refresh: true });
    await settle();
    await model.commands.dispatch.run({ ask: "Follow up while tainted", bot: "content", web: true });
    expect(startCalls.at(-1)?.uses).toEqual(["records", "blobs", "vision", "web", "art"]);

    const branched = await model.commands.branchCheckpoint.run({
      seq: 1,
      ask: "Branch into a short executive summary",
    });
    expect(branched.ok).toBe(true);
    expect(startCalls.at(-1)?.fromCheckpoint).toBe(1);
    expect(startCalls.at(-1)?.continueBot).toBe(true);

    const sourceTask = model.sources.state.getSnapshot().active;
    expect(sourceTask?.bot).toBe("content");
    const handedOff = await model.commands.handoffBot.run({
      fromBot: "content",
      toBot: "pol",
      ask: "Schedule Friday review room",
      includeWorkspace: true,
    });
    expect(handedOff.ok).toBe(true);
    expect(handoffCalls).toHaveLength(1);
    expect(handoffCalls[0]?.toBot).toBe("pol");
    expect(handoffCalls[0]?.owner).toBe("did:zu:ada");
    expect(handoffCalls[0]?.fromJob).toBe(sourceTask?.job);
    expect(model.sources.state.getSnapshot().activeBot.id).toBe("content");
    expect(model.sources.state.getSnapshot().active?.job).toBe(sourceTask?.job);

    expect(ownerCheckedCalls.length).toBeGreaterThanOrEqual(10);
    expect(ownerCheckedCalls.every((c) => c.owner === "did:zu:ada")).toBe(true);

    device.dispose();
  });

  test("projectHomeTurns projects ask_card, connector/approval permission_card, and routine_card controls in-place without raw trace clutter", () => {
    const detail: DemosTaskDetail = {
      job: "job_controls_1",
      bot: "pol",
      owner: "did:zu:ada",
      scope: "self",
      role: "general",
      state: "done",
      ask: "Set up daily routine and save skill",
      steps: 4,
      tokens: 480,
      plan: [],
      checkpoints: [],
      deliverables: [],
      createdAt: NOW,
      updatedAt: NOW + 40,
      events: [
        { seq: 1, kind: "user", at: NOW, data: '{"text":"Set up daily routine and save skill"}' },
        {
          seq: 2,
          kind: "tool_call",
          at: NOW + 5,
          data: JSON.stringify({
            callId: "c_ask",
            tool: "ask_owner",
            input: { prompt: "When should it run?", options: ["08:00 Daily", "09:00 Weekdays"] },
          }),
        },
        {
          seq: 3,
          kind: "tool_result",
          at: NOW + 10,
          data: JSON.stringify({ callId: "c_ask", tool: "ask_owner", result: { answered: true, answer: "08:00 Daily" } }),
        },
        {
          seq: 4,
          kind: "tool_call",
          at: NOW + 12,
          data: JSON.stringify({ callId: "c_conn", tool: "query_plugin", input: { plugin: "spaces" } }),
        },
        {
          seq: 5,
          kind: "tool_result",
          at: NOW + 13,
          data: JSON.stringify({
            callId: "c_conn",
            tool: "query_plugin",
            result: { blocked: true, error: "plugin spaces is not granted to this Demos bot" },
          }),
        },
        {
          seq: 6,
          kind: "tool_call",
          at: NOW + 15,
          data: JSON.stringify({
            callId: "c_rt",
            tool: "routine_save",
            input: { name: "Morning Venue Check", prompt: "Check overlaps", schedule: "daily:08:00" },
          }),
        },
        {
          seq: 7,
          kind: "tool_result",
          at: NOW + 16,
          data: JSON.stringify({
            callId: "c_rt",
            tool: "routine_save",
            result: {
              ok: true,
              widget: "routine",
              routine: {
                id: "rtn_1",
                bot: "pol",
                name: "Morning Venue Check",
                prompt: "Check overlaps",
                enabled: true,
                triggerKind: "schedule",
                schedule: "daily:08:00",
              },
            },
          }),
        },
        {
          seq: 8,
          kind: "tool_call",
          at: NOW + 18,
          data: JSON.stringify({
            callId: "c_sk",
            tool: "skill_save",
            input: { name: "Conflict Brief", summary: "Summarize venue clashes", steps: ["Query events", "Draft notice"] },
          }),
        },
        {
          seq: 9,
          kind: "tool_result",
          at: NOW + 19,
          data: JSON.stringify({
            callId: "c_sk",
            tool: "skill_save",
            result: {
              ok: true,
              widget: "skill",
              skill: {
                id: "mem_sk_1",
                bot: "pol",
                name: "Conflict Brief",
                summary: "Summarize venue clashes",
                steps: ["Query events", "Draft notice"],
              },
            },
          }),
        },
        { seq: 10, kind: "assistant", at: NOW + 25, data: '{"text":"All set."}' },
      ],
    };

    const turns = projectHomeTurns(detail);
    expect(turns.map((t) => t.kind)).toEqual(["user", "ask_card", "permission_card", "routine_card", "assistant"]);
    const askTurn = turns[1];
    expect(askTurn?.kind === "ask_card" && askTurn.answer).toBe("08:00 Daily");
    const permTurn = turns[2];
    expect(permTurn?.kind === "permission_card" && permTurn.app).toBe("spaces");
    const rtTurn = turns[3];
    expect(rtTurn?.kind === "routine_card" && rtTurn.schedule).toBe("daily:08:00");
  });

  test("caches describeApp plugin schemas across turns and invalidates cleanly when granted apps change", async () => {
    const described: string[] = [];
    const fakeBus = {
      async listApps() {
        return [
          {
            app: "spaces",
            title: "Spaces",
            summary: "Rooms",
            commands: {
              list: { doc: "List rooms.", effect: "read" as const, args: { type: "map" as const, fields: {} } },
            },
          },
          {
            app: "events",
            title: "Events",
            summary: "Calendar",
            commands: {
              list: { doc: "List events.", effect: "read" as const, args: { type: "map" as const, fields: {} } },
            },
          },
        ];
      },
      async describeApp(app: string) {
        described.push(app);
        return (await this.listApps()).find((item) => item.app === app);
      },
      async invoke() {
        return { ok: true as const, data: {} };
      },
    };

    const startSchemas: unknown[] = [];
    const grants: unknown[] = [];
    const saySchemas: unknown[] = [];
    const device = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      roles: ["coordinator"],
      now: NOW,
      commandBus: fakeBus,
      services: {
        agent: async (call, input) => {
          if (call === "state") return { key: "ok" };
          if (call === "bots-status") return { bots: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "routine-list") return { routines: [] };
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            grants.push(input.plugins);
            startSchemas.push(input.pluginSchemas);
            return { job: "dm_cache_1", state: "done", bot: "pol", owner: "did:zu:bob", role: "general" };
          }
          if (call === "say") {
            saySchemas.push(input.pluginSchemas);
            grants.push(input.botGrants);
            return { job: "dm_cache_1", state: "done" };
          }
          if (call === "get") {
            return {
              job: "dm_cache_1",
              bot: "pol",
              owner: "did:zu:bob",
              role: "general",
              state: "done",
              ask: "Turn 1",
              steps: 1,
              tokens: 10,
              plan: [],
              checkpoints: [],
              deliverables: [],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Turn 1"}' },
                { seq: 2, kind: "assistant", at: NOW + 1, data: '{"text":"Done"}' },
              ],
            };
          }
          return {};
        },
      },
    });
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    const turn1 = await model.commands.dispatch.run({ ask: "Turn 1", bot: "pol" });
    expect(turn1.ok).toBe(true);
    const firstTurnCalls = described.length;
    expect(firstTurnCalls).toBeGreaterThanOrEqual(2);
    expect(described).toContain("events");
    expect(described).toContain("spaces");
    expect(typeof startSchemas[0]).toBe("string");

    const turn2 = await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 2" });
    expect(turn2.ok).toBe(true);
    expect(described).toHaveLength(firstTurnCalls);
    expect(saySchemas[0]).toBe(startSchemas[0]);

    const toggled = await model.commands.configure.run({ disabledPlugins: ["events"] });
    expect(toggled.ok).toBe(true);

    const turn3 = await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 3" });
    expect(turn3.ok).toBe(true);
    expect(described.length).toBeGreaterThan(firstTurnCalls);
    expect(described.slice(firstTurnCalls)).not.toContain("events");
    expect(described.slice(firstTurnCalls)).toContain("spaces");
    expect(grants[0]).toEqual(expect.arrayContaining(["archive", "events", "post"]));
    expect(grants[1]).toMatchObject({ bot: "pol", plugins: grants[0] });
    expect(grants[2]).toMatchObject({ bot: "pol", plugins: expect.not.arrayContaining(["events"]) });
    expect(String(saySchemas[1])).toContain("spaces");
    expect(JSON.parse(String(saySchemas[1]))).not.toHaveProperty("events");
    await model.commands.saveBot.run({ id: "pol", name: "Pol", plugins: ["events"] });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 4" })).ok).toBe(true);
    expect(grants[3]).toMatchObject({ plugins: [] });

    await model.commands.configure.run({ disabledPlugins: [], webEnabled: false });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 5" })).ok).toBe(true);
    expect(grants[4]).toMatchObject({ plugins: ["events"], uses: expect.not.arrayContaining(["web"]) });
    expect(JSON.parse(String(saySchemas[3]))).toHaveProperty("events.list");
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 6" })).ok).toBe(true);
    expect(saySchemas[4]).toBe(saySchemas[3]);
    expect(startSchemas).toHaveLength(1);
    expect(grants).toHaveLength(6);
    await model.commands.saveBot.run({ id: "pol", name: "Pol", plugins: [] });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 7" })).ok).toBe(true);
    expect(grants[6]).toMatchObject({ bot: "pol", plugins: [] });
    expect(startSchemas).toHaveLength(1);

    device.dispose();
  });

  test("keeps awaitingVerification assistant text rendered while running during checkpoint export and hides it when stopped", () => {
    const runningDetail: DemosTaskDetail = {
      job: "dm_verify_1",
      bot: "pol",
      owner: "did:zu:bob",
      scope: "self",
      role: "general",
      state: "running",
      ask: "Summarize today",
      steps: 2,
      tokens: 120,
      plan: [],
      checkpoints: [],
      deliverables: [],
      createdAt: NOW,
      updatedAt: NOW + 10,
      events: [
        { seq: 1, kind: "user", at: NOW, data: '{"text":"Summarize today"}' },
        {
          seq: 2,
          kind: "assistant",
          at: NOW + 10,
          data: JSON.stringify({ text: "Here is your summary.", awaitingVerification: true }),
        },
      ],
    };

    const runningTurns = projectHomeTurns(runningDetail);
    expect(runningTurns).toHaveLength(2);
    expect(runningTurns[1]).toMatchObject({ kind: "assistant", text: "Here is your summary.", streaming: true });

    const stoppedTurns = projectHomeTurns({ ...runningDetail, state: "stopped" });
    expect(stoppedTurns.map((turn) => turn.kind)).toEqual(["user", "status"]);
    expect(stoppedTurns.some((turn) => turn.kind === "assistant")).toBe(false);
  });
});
