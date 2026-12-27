import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
import { parseStoredLocalReceipt } from "../src/adopt.ts";
import * as demosApp from "../src/index.ts";
import {
  type DemosDeliverable,
  type DemosModel,
  type DemosTaskDetail,
  deliverableToCleanArticleText,
  deliverableToMarkdown,
  previewDeliverable,
} from "../src/model.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { seedContent } from "./legacy-bot.ts";
import { createPeerCommandBus, type PeerBusServices } from "./peer-bus.ts";
import { makeWireMessage, threadSnapshotFromTest, wireStateFromTest, withEntries } from "./test-entries.ts";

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

describe("Assistant positioning: one default Bot, clean manuscript formatter, and strict coordinator gate", () => {
  test("formats clean standalone manuscripts without raw blob URLs", () => {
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
        demos: async () => {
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
      visModel.commands.configure.run({ bot: "demos" }),
      visModel.commands.saveMemory.run({ text: "Fact" }),
      visModel.commands.deleteMemory.run({ id: "mem_1" }),
      visModel.commands.saveRoutine.run({ name: "Daily", prompt: "Check", schedule: "daily:08:00" }),
      visModel.commands.deleteRoutine.run({ id: "rt_1" }),
      visModel.commands.runRoutine.run({ id: "rt_1" }),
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
    let residentPromoted = false;
    const resident = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      now: NOW,
      commandBus: residentBus,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return residentPromoted ? { key: "ok" } : {};
          if (call === "bots-list") return { bots: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "routines-list") return { routines: [] };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            residentOwners.push(input.owner);
            return { threadId: "dm_bob_1", state: "idle" };
          }
          if (call === "threads-get") {
            return threadSnapshotFromTest("dm_bob_1", {
              job: "dm_bob_1",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "done",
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
            }) as unknown as ValueMap;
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
    residentPromoted = true;
    resident.as("did:zu:bob", ["coordinator"]);
    await resident.settle();
    expect(resModel.sources.state.getSnapshot().bots.map((b) => b.id)).toEqual(["demos"]);
    const personalChat = await resModel.commands.dispatch.run({ ask: "Book Studio A", bot: "demos" });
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
                  pinnedBots: ["demos", "city-editor"],
                  botOrder: ["demos", "city-editor", "my-assistant", "content"],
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
        demos: async (method): Promise<ValueMap> => {
          if (method === "settings-get") return { key: "ok", provider: "DeepSeek", model: "deepseek-chat" };
          if (method === "bots-list") return { bots: [] };
          if (method === "memory-list") return { memories: [] };
          if (method === "routines-list") return { routines: [] };
          if (method === "threads-list") {
            return {
              threads: [
                {
                  threadId: "ag_legacy_curator",
                  botId: "city-curator",
                  ownerDid: "did:zu:ada",
                  title: "Legacy curator ping",
                  state: "failed",
                  tokens: 0,
                  artifactCount: 0,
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
    expect(snap.bots.map((b) => b.id)).toEqual(["demos"]);
    expect(snap.pinnedBots).toEqual(["demos"]);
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
          bot: "demos",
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

    const pureDeadHost = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    seedCoordinatorRole(pureDeadHost);
    await pureDeadHost.settle();
    const pureDeadModel = pureDeadHost.model<DemosModel>("demos");
    expect(pureDeadModel.sources.state.getSnapshot().ready).toBe(true);
    expect(checkCommandSchemas("demos", pureDeadModel.commands)).toEqual([]);
    expect(await checkCommandsOffline("demos", pureDeadModel.commands, 500, { probeWrites: true })).toEqual([]);
    pureDeadHost.dispose();

    let deadHostPeer: PeerBusServices | undefined;
    const deadHost = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: NOW,
      commandBus: createPeerCommandBus(() => deadHostPeer!),
      services: {
        demos: async (call, args): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") {
            return {
              threads: seededDataRows.map((r) => ({
                threadId: String(r.value.job),
                botId: String(r.value.bot),
                ownerDid: String(r.value.owner),
                title: String(r.value.ask),
                state: wireStateFromTest(String(r.value.state)),
                tokens: Number(r.value.tokens ?? 0),
                artifactCount: Array.isArray(r.value.deliverables) ? r.value.deliverables.length : 0,
                createdAt: Number(r.value.createdAt ?? NOW),
                updatedAt: Number(r.value.updatedAt ?? NOW),
              })),
            };
          }
          if (call === "threads-get") {
            const row = seededDataRows.find((r) => r.key === args.threadId)?.value;
            if (!row) return {};
            return threadSnapshotFromTest(String(row.job), {
              job: String(row.job),
              bot: String(row.bot),
              owner: String(row.owner),
              state: String(row.state),
              tokens: Number(row.tokens ?? 0),
              deliverables: (row.deliverables as unknown as DemosDeliverable[]).map((d) => ({ ...d, blobs: d.blobs ?? [] })),
              events: row.events as unknown as Array<{ seq: number; kind: string; at: number; data: string }>,
            }) as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    deadHostPeer = deadHost.ctx;
    seedCoordinatorRole(deadHost);
    await deadHost.settle();
    await settle();
    deadHost.serve("demos", undefined);
    deadHost.online(false);

    const model = deadHost.model<DemosModel>("demos");
    expect(checkCommandSchemas("demos", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("demos", model.commands, 500, { probeWrites: true })).toEqual([]);
    expect(await deadHost.ctx.data.read("demos/tasks")).toEqual([]);

    const status = await model.commands.status.run({});
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.data.canManageCity).toBe(true);
      expect(status.data.activeBot).toBe("demos");
      expect(status.data.scope).toBe("self");
      expect(status.data.totalTasks).toBe(1);
    }

    const opened = await model.commands.open.run({ job: "job_offline_1" });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.data.deliverables).toHaveLength(2);
    }

    const cps = await model.commands.checkpoints.run({});
    expect(cps.ok).toBe(true);
    if (cps.ok) {
      expect(cps.data.job).toBe("job_offline_1");
      expect(cps.data.checkpoints).toEqual([]);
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
    let coordPeer: PeerBusServices | undefined;
    const coordDevice = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada", "did:zu:bob"],
      now: NOW,
      commandBus: createPeerCommandBus(() => coordPeer!),
    });
    coordPeer = coordDevice.ctx;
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
    const jobsByRequest = new Map<string, string>();
    const observedOwners: Array<{ readonly call: string; readonly owner: unknown }> = [];
    let seqCounter = 0;

    coordDevice.serve("demos", async (call, input): Promise<ValueMap> => {
      if (
        call === "threads-send" ||
        call === "threads-list" ||
        call === "bots-get" ||
        call === "bots-list" ||
        call === "memory-list" ||
        call === "routines-list"
      ) {
        observedOwners.push({ call, owner: input.owner });
      }
      if (call === "settings-get") return { key: "ok" };
      if (call === "threads-list") {
        return {
          threads: [...jobs.values()].map((j) => ({
            threadId: j.job,
            botId: j.bot,
            ownerDid: j.owner,
            title: j.ask,
            state: wireStateFromTest(j.state),
            tokens: 500,
            artifactCount: 1,
            createdAt: NOW,
            updatedAt: NOW + 100,
          })),
        };
      }

      if (call === "threads-send") {
        const existingJob = typeof input.threadId === "string" ? jobs.get(input.threadId) : undefined;
        if (existingJob) {
          existingJob.steered = String(input.text);
          existingJob.state = "done";
          return { threadId: existingJob.job, state: "running" };
        }
        const reqId = typeof input.requestId === "string" ? input.requestId : "";
        const existingId = reqId ? jobsByRequest.get(reqId) : undefined;
        if (existingId) {
          return { threadId: existingId, state: "running" };
        }
        seqCounter += 1;
        const job = `dm_job_${seqCounter}`;
        const owner = typeof input.owner === "string" ? input.owner : "";
        const role = "general";
        const bot = typeof input.bot === "string" ? input.bot : "demos";
        const ask = typeof input.text === "string" ? input.text : "";
        const state = ask.startsWith("Synthesize") ? "waiting_approval" : "done";
        jobs.set(job, {
          job,
          bot,
          owner,
          role,
          ask,
          state,
          attachments: Array.isArray(input.inlineAttachments) ? input.inlineAttachments : [],
        });
        if (reqId) jobsByRequest.set(reqId, job);
        return { threadId: job, state: "running" };
      }

      if (call === "threads-get") {
        const j = jobs.get(String(input.threadId));
        if (!j) throw new Error("job not found");
        if (j.state === "waiting_approval") {
          return threadSnapshotFromTest(j.job, {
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
            deliverables: [],
            events: [{ seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: j.ask }) }],
          }) as unknown as ValueMap;
        }

        const deliverableByRequest = (): DemosDeliverable => {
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

        return threadSnapshotFromTest(j.job, {
          job: j.job,
          bot: j.bot,
          owner: j.owner,
          role: j.role,
          state: j.state,
          steps: 3,
          tokens: 420,
          text: "Completed deliverable.",
          deliverables: [deliverableByRequest()],
          events: [
            { seq: 1, kind: "user", at: NOW, data: JSON.stringify({ text: j.ask }) },
            { seq: 2, kind: "assistant", at: NOW + 50, data: '{"text":"Completed deliverable."}' },
          ],
        }) as unknown as ValueMap;
      }

      if (call === "threads-answer") {
        const j = jobs.get(String(input.threadId));
        if (!j) throw new Error("job not found");
        j.answered = String(input.answer ?? "");
        j.state = "done";
        return { threadId: j.job, state: "running" };
      }

      if (call === "threads-stop") {
        const j = jobs.get(String(input.threadId));
        if (!j) throw new Error("job not found");
        j.state = "stopped";
        return { threadId: j.job, state: "stopped" };
      }

      return {};
    });

    await coordDevice.settle();
    await settle();
    const model = coordDevice.model<DemosModel>("demos");

    expect(model.sources.state.getSnapshot().activeBot.id).toBe("demos");
    expect(model.sources.state.getSnapshot().bots.map((b) => b.id)).toEqual(["demos"]);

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
      bot: "demos",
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
    expect(d1.data.bot).toBe("demos");
    expect(d1.data.role).toBe("general");

    const d1Dup = await model.commands.dispatch.run({
      ask: "Synthesize townhall recording and slides into an illustrated article",
      bot: "demos",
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
    expect(restored).toMatchObject({ ok: false, error: { code: "unavailable" } });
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
      bot: "demos",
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
    const selfStartEntries = observedOwners.filter((entry) => entry.call === "threads-send" && entry.owner === "did:zu:ada");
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
            app: "events",
            title: "Events",
            summary: "Events",
            commands: {
              create: {
                doc: "Publish",
                effect: "write" as const,
                args: { type: "map" as const, fields: { title: { type: "string" as const } }, req: ["title"] },
              },
            },
          },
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
        if (app === "events" && command === "create") {
          return {
            ok: true as const,
            data: { id: "did:zu:ada~event-1234", code: "event-1234", slug: "private-title-event-1234", private: "private-result" },
          };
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
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            lastStartPayload = input;
            return { threadId: "job_bus_1", state: "idle" };
          }
          if (call === "threads-get") {
            return threadSnapshotFromTest("job_bus_1", {
              job: "job_bus_1",
              bot: String(lastStartPayload?.bot),
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 2,
              tokens: 210,
              deliverables: [
                {
                  id: "publish",
                  kind: "plugin_actions",
                  title: "Publish",
                  summary: "",
                  body: JSON.stringify({ actions: [{ id: "post", app: "events", command: "create", args: { title: "Initial" } }] }),
                  createdAt: NOW,
                  blobs: [],
                },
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
                  blobs: [],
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
                  blobs: [],
                },
              ],
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Book a room from notes"}' }],
            }) as unknown as ValueMap;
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
      expect(ids).toEqual(["demos"]);
      expect(ids).not.toContain("city-forged");
    }

    const savedSalonBot = await coordModel.commands.saveBot.run({
      name: "Salon Host",
      prompt: "Coordinate evening salons.",
      plugins: ["spaces", "notes", "events"],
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
    const stagedAtts = Array.isArray(lastStartPayload?.inlineAttachments) ? lastStartPayload.inlineAttachments : [];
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
    const creation = {
      ...proposal,
      deliverableId: "publish",
      actionId: "post",
      app: "events",
      command: "create",
      argsJson: JSON.stringify({
        title: "Private title",
        link: "https://example.test",
        guests: ["private-guest"],
        about: "private-description",
      }),
    };
    expect((await run(creation)).ok).toBe(true);
    const saved = (await coord.ctx.data.read("demos/local-receipts")).find((row) => row.value.deliverableId === "publish");
    expect(saved && parseStoredLocalReceipt(saved.key, saved.value)).toMatchObject({
      title: "events.create",
      targetKeys: ["events.create", "post", "event-1234"],
    });
    expect(JSON.stringify(saved)).not.toMatch(/private|example\.test|resultJson/i);
    expect(coord.records("demos/receipt")).toHaveLength(0);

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
    let toolPeer: PeerBusServices | undefined;
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      commandBus: createPeerCommandBus(() => toolPeer!),
      services: {
        demos: async (call): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            started();
            await resume;
            return { threadId: "delayed-content", state: "idle" };
          }
          if (call === "threads-get") {
            return threadSnapshotFromTest("delayed-content", {
              job: "delayed-content",
              owner: "did:zu:ada",
              bot: "content",
              role: "editor",
              state: "done",
              text: "Ready",
              steps: 1,
              tokens: 12,
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Prepare an article"}' },
                { seq: 2, kind: "assistant", at: NOW, data: '{"text":"Ready"}' },
              ],
            }) as unknown as ValueMap;
          }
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
      await model.commands.configure.run({ bot: "demos" });
      release();
      expect((await pending).ok).toBe(true);
      const snap = model.sources.state.getSnapshot();
      expect(snap.activeBot.id).toBe("demos");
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
    let toolPeer: PeerBusServices | undefined;
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      commandBus: createPeerCommandBus(() => toolPeer!),
      services: {
        demos: async (call): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "missing", provider: "DeepSeek" };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") throw new Error("no DeepSeek key is configured for this city");
          return {};
        },
      },
    });
    toolPeer = device.ctx;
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

  test("applies watch exponential backoff across transient errors, keeps background subscriptions alive on bot switch, recovers on reload, and persists delete tombstones", async () => {
    const pauseDelays: number[] = [];
    const sharedData = new Map<string, Map<string, ValueMap>>();
    const sharedLocalStore = new Map<string, string>();
    const localStoreAdapter = {
      read: (key: string) => sharedLocalStore.get(key) ?? null,
      write: (key: string, value: string) => void sharedLocalStore.set(key, value),
      remove: (key: string) => void sharedLocalStore.delete(key),
    };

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
      dev.serve("demos", async (call, input): Promise<ValueMap> => {
        if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
        if (call === "threads-list") {
          return {
            threads: [
              ...(job1Started
                ? [
                    {
                      threadId: "job_backoff_1",
                      botId: "content",
                      ownerDid: "did:zu:ada",
                      title: "[Standing instructions: Synthesize talks.]\n\nWrite spring recap",
                      state: "idle",
                      tokens: 180,
                      artifactCount: 1,
                      createdAt: NOW,
                      updatedAt: NOW + 50,
                    },
                  ]
                : []),
              {
                threadId: "job_deleted_1",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Old task to delete",
                state: "idle",
                tokens: 40,
                artifactCount: 0,
                createdAt: NOW - 100,
                updatedAt: NOW - 50,
              },
              {
                threadId: "job_reload_finished",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "[Standing instructions: Coordinate city.]\n\nFinished while tab closed",
                state: "idle",
                tokens: 120,
                artifactCount: 1,
                createdAt: NOW - 20,
                updatedAt: NOW + 80,
              },
            ],
          };
        }
        if (call === "threads-send") {
          const bot = typeof input.bot === "string" ? input.bot : "content";
          if (bot === "content") {
            job1Started = true;
            return { threadId: "job_backoff_1", state: "running" };
          }
          return { threadId: "job_other_bot", state: "running" };
        }
        if (call === "threads-get") {
          const jobId = String(input.threadId);
          if (jobId === "job_backoff_1") {
            if (permanentRefusalMode) {
              throw Object.assign(new Error("permanent upstream refusal"), { word: "deny", status: 403 });
            }
            job1Gets += 1;
            if (job1Gets <= 4) {
              throw new Error(`transient gateway error ${job1Gets}`);
            }
            return threadSnapshotFromTest("job_backoff_1", {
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
                  blobs: [],
                },
              ],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Write spring recap"}' },
                { seq: 2, kind: "assistant", at: NOW + 50, data: '{"text":"Recovered after backoff."}' },
              ],
            }) as unknown as ValueMap;
          }
          if (jobId === "job_other_bot") {
            return threadSnapshotFromTest("job_other_bot", {
              job: "job_other_bot",
              bot: "demos",
              owner: "did:zu:ada",
              role: "general",
              state: job2State,
              steps: 1,
              tokens: 90,
              ...(job2State === "done" ? { text: "Background bot completed while viewing Content." } : {}),
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Check room calendar"}' },
                ...(job2State === "done"
                  ? [{ seq: 2, kind: "assistant", at: NOW + 10, data: '{"text":"Background bot completed while viewing Content."}' }]
                  : []),
              ],
            }) as unknown as ValueMap;
          }
          if (jobId === "job_reload_finished") {
            return threadSnapshotFromTest("job_reload_finished", {
              job: "job_reload_finished",
              bot: "demos",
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
                  blobs: [],
                },
              ],
              events: [
                {
                  seq: 1,
                  kind: "user",
                  at: NOW - 20,
                  data: '{"ask":"[Standing instructions: Coordinate city.]\\n\\nFinished while tab closed"}',
                },
                { seq: 2, kind: "assistant", at: NOW + 80, data: '{"text":"Hydrated on refresh."}' },
              ],
            }) as unknown as ValueMap;
          }
          return threadSnapshotFromTest(jobId, {
            job: jobId,
            bot: "demos",
            owner: "did:zu:ada",
            role: "general",
            state: "done",
            steps: 1,
            tokens: 40,
            text: "Old task",
            events: [{ seq: 1, kind: "assistant", at: NOW - 50, data: '{"text":"Old task"}' }],
          }) as unknown as ValueMap;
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
    model1.registerLocalStore?.(localStoreAdapter);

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

    const dOther = await model1.commands.dispatch.run({ ask: "Check room calendar", bot: "demos" });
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
    model2.registerLocalStore?.(localStoreAdapter);
    expect(model2.sources.state.getSnapshot().tasks.some((t) => t.job === "job_deleted_1")).toBe(false);
    expect(sharedData.has("demos/tasks")).toBe(false);
    expect(sharedData.has("demos/deleted-tasks")).toBe(false);
    dev2.dispose();
  });

  test("preserves non-question tool arguments on devices-submit, rejects retired restore, and keeps draft receipts local", async () => {
    const approveCalls: ValueMap[] = [];
    let currentPhase: "tool_pending" | "has_deliverable" = "tool_pending";

    let toolPeer: PeerBusServices | undefined;
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      commandBus: createPeerCommandBus(() => toolPeer!),
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            currentPhase = "tool_pending";
            return { threadId: "job_tool_1", state: "running" };
          }
          if (call === "threads-get") {
            if (currentPhase === "tool_pending") {
              return threadSnapshotFromTest("job_tool_1", {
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
                events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Run analysis"}' }],
              }) as unknown as ValueMap;
            }
            return threadSnapshotFromTest("job_tool_1", {
              job: "job_tool_1",
              bot: "content",
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 2,
              tokens: 220,
              text: "Analysis complete.",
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
                  blobs: [],
                },
              ],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Run analysis"}' },
                { seq: 2, kind: "assistant", at: NOW + 20, data: '{"text":"Analysis complete."}' },
              ],
            }) as unknown as ValueMap;
          }
          if (call === "devices-submit") {
            approveCalls.push(input);
            currentPhase = "has_deliverable";
            return {
              item: {
                workId: String(input.workId ?? "call_exec_1"),
                threadId: "job_tool_1",
                botId: "content",
                connector: "device",
                action: "sandbox_exec",
                summary: "Run analysis",
                payloadJson: JSON.stringify({ language: "python", code: "print(42)" }),
                status: "submitted",
                createdAt: NOW,
                updatedAt: NOW + 10,
              },
            };
          }
          return {};
        },
      },
    });
    toolPeer = device.ctx;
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
    expect(approveCalls[0]).toMatchObject({ workId: "call_exec_1", outcome: "approved" });
    expect(approveCalls[0]?.signedPayloadJson).toBeUndefined();
    await settle();

    expect(model.sources.state.getSnapshot().active?.deliverables).toHaveLength(1);

    const draftAdopt = await model.commands.adopt.run({ deliverableId: "deliv_draft_1", target: "post_draft" });
    expect(draftAdopt.ok).toBe(true);
    expect(device.records("demos/receipt")).toHaveLength(0);

    const restored = await model.commands.restore.run({ seq: 1 });
    expect(restored).toMatchObject({ ok: false, error: { code: "unavailable" } });

    device.dispose();
  });
});

describe("Agent Studio v2: projectHomeTurns, rich HTML sanitization, memories, and routines under personal ownership", () => {
  test("projects chronological multi-turn events with attachments, steer, routine, web citations, and live draftText", () => {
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
      draftText: "Drafting section two with live metrics [1]...\n\nNext",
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
      ],
      createdAt: NOW,
      updatedAt: NOW + 65,
    };

    const turns = projectHomeTurns(withEntries(detail));
    expect(turns.map((t) => t.kind)).toEqual(["routine", "assistant", "checkpoint", "deliverable", "user", "user", "assistant"]);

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

  test("drives Memory CRUD, Routine schedule/event CRUD & Run Now, Checkpoint Branching, and follow-up Steer with attachments with owner = did:zu:ada", async () => {
    const startCalls: ValueMap[] = [];
    const sayCalls: ValueMap[] = [];
    const ownerCheckedCalls: Array<{ readonly call: string; readonly owner: unknown }> = [];
    const storedMemories: Array<{ id: string; bot: string; topic: string; text: string; updatedAt: number }> = [];
    const storedRoutines: Array<{
      id: string;
      botId: string;
      ownerDid: string;
      name: string;
      prompt: string;
      enabled: boolean;
      schedule?: string;
      eventType?: string;
      createdAt: number;
      updatedAt: number;
    }> = [];

    let toolPeer: PeerBusServices | undefined;
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      commandBus: createPeerCommandBus(() => toolPeer!),
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (
            call === "threads-send" ||
            call === "threads-list" ||
            call === "bots-get" ||
            call === "bots-list" ||
            call === "memory-list" ||
            call === "memory-save" ||
            call === "memory-remove" ||
            call === "routines-list" ||
            call === "routines-save" ||
            call === "routines-remove" ||
            call === "routines-run"
          ) {
            ownerCheckedCalls.push({ call, owner: input.owner });
          }
          if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
          if (call === "threads-list") return { threads: [] };
          if (call === "bots-list") {
            return {
              bots: [
                {
                  botId: "content",
                  ownerDid: "did:zu:ada",
                  agentDid: "did:zu:agent-content",
                  homeThreadId: "job_home_1",
                  homeState: "idle",
                  unread: 2,
                  memoryCount: 0,
                  routineCount: 0,
                  skillCount: 0,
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
          if (call === "memory-remove") {
            const id = String(input.id);
            const idx = storedMemories.findIndex((m) => m.id === id);
            if (idx >= 0) storedMemories.splice(idx, 1);
            return { removed: true };
          }
          if (call === "routines-list") {
            const bot = typeof input.bot === "string" ? input.bot : undefined;
            return { routines: bot ? storedRoutines.filter((r) => r.botId === bot) : storedRoutines };
          }
          if (call === "routines-save") {
            const rt = {
              id: typeof input.id === "string" ? input.id : `rt_${storedRoutines.length + 1}`,
              botId: String(input.bot),
              ownerDid: String(input.owner),
              name: String(input.name),
              prompt: String(input.prompt),
              enabled: input.enabled !== false,
              ...(typeof input.schedule === "string" ? { schedule: input.schedule } : {}),
              ...(typeof input.eventType === "string" ? { eventType: input.eventType } : {}),
              createdAt: NOW,
              updatedAt: NOW + 8,
            };
            const idx = storedRoutines.findIndex((r) => r.id === rt.id);
            if (idx >= 0) storedRoutines[idx] = rt;
            else storedRoutines.push(rt);
            return { routine: rt };
          }
          if (call === "routines-remove") {
            const id = String(input.id);
            const idx = storedRoutines.findIndex((r) => r.id === id);
            if (idx >= 0) storedRoutines.splice(idx, 1);
            return { removed: true };
          }
          if (call === "routines-run") {
            return { threadId: "job_routine_run_1", state: "idle" };
          }
          if (call === "threads-send") {
            if (typeof input.threadId === "string" && input.threadId) {
              sayCalls.push(input);
              return { threadId: input.threadId, state: "idle" };
            }
            startCalls.push(input);
            const jobId = `job_start_${startCalls.length}`;
            return { threadId: jobId, state: "idle" };
          }
          if (call === "threads-get") {
            const jobId = String(input.threadId);
            return threadSnapshotFromTest(jobId, {
              job: jobId,
              bot: "content",
              owner: "did:zu:ada",
              role: "editor",
              state: "done",
              steps: 2,
              tokens: 200,
              text: `Completed ${jobId}`,
              deliverables: [],
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Initial prompt"}' },
                { seq: 2, kind: "assistant", at: NOW + 5, data: JSON.stringify({ text: `Completed ${jobId}` }) },
              ],
            }) as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    toolPeer = device.ctx;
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
      bot: "demos",
      name: "Daily Event Check",
      prompt: "Check events and room conflicts.",
      schedule: "daily:08:00",
    });
    expect(savedRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(1);
    const rtId = savedRt.ok ? savedRt.data.routine.id : "";

    const ranRt = await model.commands.runRoutine.run({ id: rtId, bot: "demos" });
    expect(ranRt.ok && ranRt.data.job).toBe("job_routine_run_1");
    await settle();

    const delRt = await model.commands.deleteRoutine.run({ id: rtId, bot: "demos" });
    expect(delRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(0);

    await model.commands.dispatch.run({ ask: "Research solar pricing", bot: "content", web: true });
    expect(startCalls.at(-1)).toMatchObject({ bot: "content", owner: "did:zu:ada", text: "Research solar pricing" });
    await settle();

    const steeredWithFile = await model.commands.steer.run({
      text: "Compare against this quote",
      attachments: [{ name: "quote.txt", mime: "text/plain", text: "Inverter: 1200" }],
    });
    expect(steeredWithFile.ok).toBe(true);
    expect(sayCalls).toHaveLength(1);
    expect(Array.isArray(sayCalls[0]?.inlineAttachments) && sayCalls[0]?.inlineAttachments).toHaveLength(1);
    expect(sayCalls[0]?.soul).toBe("");
    expect(startCalls.at(-1)?.soul).toBe("");

    await model.commands.configure.run({ refresh: true });
    await settle();
    await model.commands.dispatch.run({ ask: "Follow up with web search", bot: "content", web: true });
    expect(startCalls.at(-1)).toMatchObject({ bot: "content", text: "Follow up with web search" });

    const branched = await model.commands.branchCheckpoint.run({
      seq: 1,
      ask: "Branch into a short executive summary",
    });
    expect(branched.ok).toBe(true);
    expect(startCalls.at(-1)).toMatchObject({ bot: "content", text: "Branch into a short executive summary" });

    expect(model.sources.state.getSnapshot().active?.bot).toBe("content");
    expect(ownerCheckedCalls.length).toBeGreaterThanOrEqual(10);
    expect(ownerCheckedCalls.every((c) => c.owner === "did:zu:ada")).toBe(true);

    device.dispose();
  });

  test("projectHomeTurns projects ask_card, connector/approval permission_card, and routine_card controls in-place without raw trace clutter", () => {
    const detail: DemosTaskDetail = {
      job: "job_controls_1",
      bot: "demos",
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
                bot: "demos",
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
                bot: "demos",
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

    const turns = projectHomeTurns(withEntries(detail));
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

    const sendPayloads: ValueMap[] = [];
    const device = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      roles: ["coordinator"],
      now: NOW,
      commandBus: fakeBus,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok" };
          if (call === "bots-list") return { bots: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "routines-list") return { routines: [] };
          if (call === "threads-list") return { threads: [] };
          if (call === "threads-send") {
            sendPayloads.push(input);
            return { threadId: "dm_cache_1", state: "idle" };
          }
          if (call === "threads-get") {
            return threadSnapshotFromTest("dm_cache_1", {
              job: "dm_cache_1",
              bot: "demos",
              owner: "did:zu:bob",
              role: "general",
              state: "done",
              steps: 1,
              tokens: 10,
              events: [
                { seq: 1, kind: "user", at: NOW, data: '{"text":"Turn 1"}' },
                { seq: 2, kind: "assistant", at: NOW + 1, data: '{"text":"Done"}' },
              ],
            }) as unknown as ValueMap;
          }
          return {};
        },
      },
    });
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    const turn1 = await model.commands.dispatch.run({ ask: "Turn 1", bot: "demos" });
    expect(turn1.ok).toBe(true);
    const firstTurnCalls = described.length;
    expect(firstTurnCalls).toBeGreaterThanOrEqual(2);
    expect(described).toContain("events");
    expect(described).toContain("spaces");

    const turn2 = await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 2" });
    expect(turn2.ok).toBe(true);
    expect(described).toHaveLength(firstTurnCalls);

    const toggled = await model.commands.configure.run({ disabledPlugins: ["events"] });
    expect(toggled.ok).toBe(true);

    const turn3 = await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 3" });
    expect(turn3.ok).toBe(true);
    expect(described.length).toBeGreaterThan(firstTurnCalls);
    expect(described.slice(firstTurnCalls)).not.toContain("events");
    expect(described.slice(firstTurnCalls)).toContain("spaces");

    const afterTurn3 = described.length;
    await model.commands.saveBot.run({ id: "demos", name: "Demos", plugins: ["events"] });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 4" })).ok).toBe(true);
    expect(described).toHaveLength(afterTurn3);

    await model.commands.configure.run({ disabledPlugins: [], webEnabled: false });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 5" })).ok).toBe(true);
    expect(described.slice(afterTurn3)).toContain("events");
    const afterTurn5 = described.length;
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 6" })).ok).toBe(true);
    expect(described).toHaveLength(afterTurn5);
    await model.commands.saveBot.run({ id: "demos", name: "Demos", plugins: [] });
    expect((await model.commands.steer.run({ job: "dm_cache_1", text: "Turn 7" })).ok).toBe(true);
    expect(sendPayloads).toHaveLength(7);

    device.dispose();
  });

  test("keeps awaitingVerification assistant text rendered while running during checkpoint export and hides it when stopped", () => {
    const runningDetail: DemosTaskDetail = {
      job: "dm_verify_1",
      bot: "demos",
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

    const runningTurns = projectHomeTurns(withEntries(runningDetail));
    expect(runningTurns).toHaveLength(2);
    expect(runningTurns[1]).toMatchObject({ kind: "assistant", text: "Here is your summary.", streaming: true });

    const stoppedTurns = projectHomeTurns(withEntries({ ...runningDetail, state: "stopped" }));
    expect(stoppedTurns.map((turn) => turn.kind)).toEqual(["user", "status"]);
    expect(stoppedTurns.some((turn) => turn.kind === "assistant")).toBe(false);
  });

  test("steer sends only threads-send without pre-declining via devices-submit, preserves pending state on conflict, refreshes stale page on refused approval, and blocks auto-approve of declined card", async () => {
    const deviceSubmits: ValueMap[] = [];
    const threadSends: ValueMap[] = [];
    let phase: "fri_pending" | "multi_conflict" | "sat_pending" = "fri_pending";

    let peer: PeerBusServices | undefined;
    const requirePeer = (): PeerBusServices => {
      if (!peer) throw new Error("Peer bus not ready");
      return peer;
    };
    const makeDevice = () =>
      start(demosApp, {
        me: "did:zu:ada",
        city: "did:zu:city",
        roles: ["coordinator"],
        residents: ["did:zu:ada"],
        now: NOW,
        commandBus: createPeerCommandBus(requirePeer),
        services: {
          demos: async (call, input): Promise<ValueMap> => {
            if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
            if (call === "threads-list") {
              return {
                threads: [
                  {
                    threadId: "job_f8_1",
                    botId: "demos",
                    ownerDid: "did:zu:ada",
                    title: "发周五活动通知",
                    state: "idle",
                    tokens: phase === "sat_pending" ? 120 : 60,
                    artifactCount: 0,
                    createdAt: NOW,
                    updatedAt: phase === "sat_pending" ? NOW + 20 : NOW,
                  },
                ],
              };
            }
            if (call === "threads-get") {
              if (phase === "sat_pending") {
                return {
                  thread: {
                    threadId: "job_f8_1",
                    botId: "demos",
                    ownerDid: "did:zu:ada",
                    title: "发周五活动通知",
                    state: "idle",
                    tokens: 120,
                    artifactCount: 0,
                    createdAt: NOW,
                    updatedAt: NOW + 20,
                  },
                  messages: [
                    {
                      seq: 1,
                      eventSeq: 1,
                      messageId: "m1",
                      threadId: "job_f8_1",
                      role: "user",
                      authorDid: "did:zu:ada",
                      createdAt: NOW,
                      blocksJson: JSON.stringify([{ kind: "text", text: "发周五活动通知" }]),
                    },
                    {
                      seq: 2,
                      eventSeq: 3,
                      messageId: "m2",
                      threadId: "job_f8_1",
                      role: "bot",
                      authorDid: "did:zu:ada",
                      authorBotId: "demos",
                      createdAt: NOW + 2,
                      blocksJson: JSON.stringify([
                        {
                          kind: "device_work",
                          workId: "dw_fri",
                          connector: "pol",
                          action: "service_call",
                          summary: "Publish Friday",
                          payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周五" } }),
                          status: "declined",
                        },
                      ]),
                    },
                    {
                      seq: 3,
                      eventSeq: 4,
                      messageId: "m3",
                      threadId: "job_f8_1",
                      role: "user",
                      authorDid: "did:zu:ada",
                      requestId: String(threadSends.at(-1)?.requestId ?? "req_sat"),
                      createdAt: NOW + 10,
                      blocksJson: JSON.stringify([{ kind: "text", text: "改成周六" }]),
                    },
                    {
                      seq: 4,
                      eventSeq: 5,
                      messageId: "m4",
                      threadId: "job_f8_1",
                      role: "bot",
                      authorDid: "did:zu:ada",
                      authorBotId: "demos",
                      createdAt: NOW + 15,
                      blocksJson: JSON.stringify([
                        {
                          kind: "device_work",
                          workId: "dw_sat",
                          connector: "pol",
                          action: "service_call",
                          summary: "Publish Saturday",
                          payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周六" } }),
                          status: "pending",
                        },
                      ]),
                    },
                  ],
                  cursor: 5,
                  hasMoreBefore: false,
                  queued: [],
                } as unknown as ValueMap;
              }
              return {
                thread: {
                  threadId: "job_f8_1",
                  botId: "demos",
                  ownerDid: "did:zu:ada",
                  title: "发周五活动通知",
                  state: "idle",
                  tokens: 60,
                  artifactCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW,
                },
                messages: [
                  {
                    seq: 1,
                    eventSeq: 1,
                    messageId: "m1",
                    threadId: "job_f8_1",
                    role: "user",
                    authorDid: "did:zu:ada",
                    createdAt: NOW,
                    blocksJson: JSON.stringify([{ kind: "text", text: "发周五活动通知" }]),
                  },
                  {
                    seq: 2,
                    eventSeq: 2,
                    messageId: "m2",
                    threadId: "job_f8_1",
                    role: "bot",
                    authorDid: "did:zu:ada",
                    authorBotId: "demos",
                    createdAt: NOW + 2,
                    blocksJson: JSON.stringify([
                      {
                        kind: "device_work",
                        workId: "dw_fri",
                        connector: "pol",
                        action: "service_call",
                        summary: "Publish Friday",
                        payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周五" } }),
                        status: "pending",
                      },
                    ]),
                  },
                ],
                cursor: 2,
                hasMoreBefore: false,
                queued: [],
              } as unknown as ValueMap;
            }
            if (call === "threads-send") {
              threadSends.push(input);
              if (phase === "multi_conflict") {
                const msg =
                  "There are multiple pending approvals for this assistant in this thread. Handle the other pending approvals first, then try again.";
                throw Object.assign(new Error("Idempotency key already used with different input."), {
                  word: "conflict",
                  status: 400,
                  service: "demos",
                  call: "threads-send",
                  detail: `demos/threads-send answered 400: ${msg}`,
                });
              }
              phase = "sat_pending";
              return { threadId: "job_f8_1", state: "idle" };
            }
            if (call === "devices-submit") {
              deviceSubmits.push(input);
              if (input.workId === "dw_fri" && phase === "sat_pending") {
                throw Object.assign(new Error("This entry isn’t valid, so the city won’t accept it."), {
                  word: "bad",
                  status: 400,
                  service: "demos",
                  call: "devices-submit",
                  detail: "demos/devices-submit answered 400: This was already declined.",
                });
              }
              return {
                item: {
                  workId: String(input.workId),
                  threadId: "job_f8_1",
                  botId: "demos",
                  connector: "pol",
                  action: "service_call",
                  summary: "Publish Saturday",
                  payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周六" } }),
                  status: input.outcome === "approved" ? "submitted" : "declined",
                  createdAt: NOW + 15,
                  updatedAt: NOW + 25,
                },
              };
            }
            return {};
          },
        },
      });

    const devA = makeDevice();
    peer = devA.ctx;
    seedCoordinatorRole(devA);
    await devA.settle();
    await settle();
    const modelA = devA.model<DemosModel>("demos");

    const devB = makeDevice();
    seedCoordinatorRole(devB);
    await devB.settle();
    await settle();
    const modelB = devB.model<DemosModel>("demos");

    expect(modelA.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_fri");
    expect(modelB.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_fri");

    phase = "multi_conflict";
    const blocked = await modelA.commands.steer.run({ job: "job_f8_1", text: "改成周六" });
    expect(blocked).toMatchObject({
      ok: false,
      error: { code: "conflict", messageKey: expect.stringContaining("multiple pending approvals") },
    });
    expect(deviceSubmits).toHaveLength(0);
    expect(modelA.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    expect(modelA.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_fri");

    phase = "fri_pending";
    const revised = await modelA.commands.steer.run({ job: "job_f8_1", text: "改成周六" });
    expect(revised.ok).toBe(true);
    expect(deviceSubmits).toHaveLength(0);
    expect(threadSends.at(-1)).toMatchObject({ threadId: "job_f8_1", text: "改成周六" });
    await settle();

    const staleApprove = await modelB.commands.answer.run({
      job: "job_f8_1",
      callId: "dw_fri",
      allow: true,
      choice: "",
      approvalScope: "assistant",
    });
    expect(staleApprove).toMatchObject({
      ok: false,
      error: { messageKey: "This was already declined." },
    });
    const connectorRows = await devB.ctx.data.read("demos/connectors");
    const savedApprovalRows = connectorRows.filter((row) => row.key.includes("approvals"));
    expect(savedApprovalRows).toEqual([]);
    expect(modelB.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_sat");

    await modelA.commands.open.run({ job: "job_f8_1" });
    expect(modelA.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_sat");
    const satApproved = await modelA.commands.answer.run({ job: "job_f8_1", callId: "dw_sat", allow: true, choice: "" });
    expect(satApproved.ok).toBe(true);
    expect(deviceSubmits.at(-1)).toMatchObject({ workId: "dw_sat", outcome: "approved" });

    devA.dispose();
    devB.dispose();
  });

  test("auto-approval refuses declined old card without executing, does not auto-approve changed Saturday payload, and recovers lost devices-submit receipt", async () => {
    const deviceSubmits: ValueMap[] = [];
    const getCalls: ValueMap[] = [];
    const executedDays: string[] = [];
    let phase: "fri_grant" | "fri_declined_stale" | "sat_new" | "sat_submitted" = "fri_grant";
    let dropFirstSubmitReceipt = false;

    let peer: PeerBusServices | undefined;
    const requirePeer = (): PeerBusServices => {
      if (!peer) throw new Error("Peer bus not ready");
      return peer;
    };
    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      commandBus: createPeerCommandBus(requirePeer),
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
          if (call === "threads-list") {
            return {
              threads: [
                {
                  threadId: "job_auto_1",
                  botId: "demos",
                  ownerDid: "did:zu:ada",
                  title: "Auto test",
                  state: "idle",
                  tokens: 60,
                  artifactCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 10,
                },
              ],
            };
          }
          if (call === "threads-get") {
            getCalls.push(input);
            const allMsgs = [
              {
                seq: 1,
                eventSeq: 1,
                messageId: "ma1",
                threadId: "job_auto_1",
                role: "user",
                authorDid: "did:zu:ada",
                createdAt: NOW,
                blocksJson: JSON.stringify([{ kind: "text", text: "Publish notice" }]),
              },
              {
                seq: 2,
                eventSeq: phase === "fri_grant" ? 2 : 3,
                messageId: "ma2",
                threadId: "job_auto_1",
                role: "bot",
                authorDid: "did:zu:ada",
                authorBotId: "demos",
                createdAt: NOW + 2,
                blocksJson: JSON.stringify([
                  {
                    kind: "device_work",
                    workId: "dw_g1",
                    connector: "pol",
                    action: "notice_publish",
                    summary: "Publish dw_g1",
                    payloadJson: JSON.stringify({ day: "周五" }),
                    status: phase === "fri_grant" ? "pending" : "submitted",
                  },
                ]),
              },
              ...(phase === "fri_declined_stale" || phase === "sat_new" || phase === "sat_submitted"
                ? [
                    {
                      seq: 3,
                      eventSeq: phase === "fri_declined_stale" ? 4 : 5,
                      messageId: "ma3",
                      threadId: "job_auto_1",
                      role: "bot",
                      authorDid: "did:zu:ada",
                      authorBotId: "demos",
                      createdAt: NOW + 4,
                      blocksJson: JSON.stringify([
                        {
                          kind: "device_work",
                          workId: "dw_g2",
                          connector: "pol",
                          action: "notice_publish",
                          summary: "Publish dw_g2",
                          payloadJson: JSON.stringify({ day: "周五" }),
                          status: phase === "fri_declined_stale" ? "pending" : "declined",
                        },
                      ]),
                    },
                  ]
                : []),
              ...(phase === "sat_new" || phase === "sat_submitted"
                ? [
                    {
                      seq: 4,
                      eventSeq: phase === "sat_submitted" ? 7 : 6,
                      messageId: "ma4",
                      threadId: "job_auto_1",
                      role: "bot",
                      authorDid: "did:zu:ada",
                      authorBotId: "demos",
                      createdAt: NOW + 6,
                      blocksJson: JSON.stringify([
                        {
                          kind: "device_work",
                          workId: "dw_g3",
                          connector: "pol",
                          action: "notice_publish",
                          summary: "Publish dw_g3",
                          payloadJson: JSON.stringify({ day: "周六" }),
                          status: phase === "sat_submitted" ? "submitted" : "pending",
                        },
                      ]),
                    },
                  ]
                : []),
            ];
            const afterSeq = Number(input.afterSeq ?? 0);
            const cursor = phase === "fri_grant" ? 2 : phase === "fri_declined_stale" ? 4 : phase === "sat_new" ? 6 : 7;
            return {
              thread: {
                threadId: "job_auto_1",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "Auto test",
                state: "idle",
                tokens: 60,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 10,
              },
              messages: afterSeq > 0 ? allMsgs.filter((m) => m.seq > afterSeq) : allMsgs,
              cursor,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          if (call === "devices-submit") {
            deviceSubmits.push(input);
            if (input.workId === "dw_g2") {
              throw Object.assign(new Error("This entry isn’t valid, so the city won’t accept it."), {
                word: "bad",
                status: 400,
                service: "demos",
                call: "devices-submit",
                detail: "demos/devices-submit answered 400: This was already declined.",
              });
            }
            if (input.workId === "dw_g3" && dropFirstSubmitReceipt) {
              dropFirstSubmitReceipt = false;
              executedDays.push("周六");
              phase = "sat_submitted";
              throw Object.assign(new Error("The city’s server didn’t respond in time."), {
                word: "timeout",
                status: 504,
                service: "demos",
                call: "devices-submit",
              });
            }
            executedDays.push(input.workId === "dw_g1" ? "周五-initial" : "周六");
            return {
              item: {
                workId: String(input.workId),
                threadId: "job_auto_1",
                botId: "demos",
                connector: "pol",
                action: "notice_publish",
                summary: "Publish",
                payloadJson: JSON.stringify({ day: input.workId === "dw_g1" ? "周五" : "周六" }),
                status: "submitted",
                createdAt: NOW,
                updatedAt: NOW + 5,
              },
            };
          }
          return {};
        },
      },
    });
    peer = device.ctx;
    seedCoordinatorRole(device);
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    const seeded = await model.commands.answer.run({
      job: "job_auto_1",
      callId: "dw_g1",
      allow: true,
      choice: "",
      approvalScope: "assistant",
    });
    expect(seeded.ok).toBe(true);
    expect(executedDays).toEqual(["周五-initial"]);

    phase = "fri_declined_stale";
    await model.commands.open.run({ job: "job_auto_1" });
    await settle();
    expect(deviceSubmits.some((d) => d.workId === "dw_g2")).toBe(true);
    expect(executedDays).toEqual(["周五-initial"]);

    phase = "sat_new";
    const submitsBeforeSat = deviceSubmits.length;
    await model.commands.open.run({ job: "job_auto_1" });
    await settle();
    expect(deviceSubmits).toHaveLength(submitsBeforeSat);
    expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_g3");

    dropFirstSubmitReceipt = true;
    const satRes = await model.commands.answer.run({ job: "job_auto_1", callId: "dw_g3", allow: true, choice: "" });
    expect(satRes.ok).toBe(true);
    expect(executedDays).toEqual(["周五-initial", "周六"]);
    expect(getCalls.at(-1)?.afterSeq).toBeUndefined();

    device.dispose();
  });

  test("incremental afterSeq polling keeps new pending card across trailing final reply and syncs declined old card without reload", async () => {
    const getProbes: Array<{ threadId: string; afterSeq?: number }> = [];
    const deviceSubmits: ValueMap[] = [];
    const executedDays: string[] = [];
    let pollStage: "initial" | "after_steer_1" | "after_steer_2" | "after_steer_3" | "after_steer_final" | "sat_approved" = "initial";
    let satApprovedCount = 0;

    const buildMsgs = () => {
      const friStatus = pollStage === "initial" ? "pending" : "declined";
      const msgs = [
        makeWireMessage({
          threadId: "job_poll_f8",
          seq: 1,
          eventSeq: 1,
          role: "user",
          at: NOW,
          blocks: [{ kind: "text", text: "发周五活动通知" }],
        }),
        makeWireMessage({
          threadId: "job_poll_f8",
          seq: 2,
          eventSeq: pollStage === "initial" ? 2 : 4,
          role: "bot",
          at: NOW + 1,
          blocks: [
            {
              kind: "device_work",
              workId: "dw_poll_fri",
              connector: "pol",
              action: "service_call",
              summary: "Approve calling notice/publish",
              payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周五", title: "活动通知" } }),
              status: friStatus,
            },
          ],
        }),
        makeWireMessage({
          threadId: "job_poll_f8",
          seq: 3,
          eventSeq: 3,
          role: "bot",
          at: NOW + 2,
          blocks: [{ kind: "text", text: "请确认周五活动通知。" }],
        }),
      ];
      if (pollStage !== "initial") {
        msgs.push(
          makeWireMessage({
            threadId: "job_poll_f8",
            seq: 4,
            eventSeq: 5,
            role: "user",
            at: NOW + 5,
            blocks: [{ kind: "text", text: "改成周六" }],
          }),
        );
      }
      if (
        pollStage === "after_steer_2" ||
        pollStage === "after_steer_3" ||
        pollStage === "after_steer_final" ||
        pollStage === "sat_approved"
      ) {
        msgs.push(
          makeWireMessage({
            threadId: "job_poll_f8",
            seq: 5,
            eventSeq: pollStage === "sat_approved" ? 8 : 6,
            role: "bot",
            at: NOW + 6,
            blocks: [
              {
                kind: "device_work",
                workId: "dw_poll_sat",
                connector: "pol",
                action: "service_call",
                summary: "Approve calling notice/publish",
                payloadJson: JSON.stringify({ service: "notice", call: "publish", arguments: { day: "周六", title: "活动通知" } }),
                status: pollStage === "sat_approved" ? "submitted" : "pending",
              },
            ],
          }),
        );
      }
      if (pollStage === "after_steer_final" || pollStage === "sat_approved") {
        msgs.push(
          makeWireMessage({
            threadId: "job_poll_f8",
            seq: 6,
            eventSeq: 7,
            role: "bot",
            at: NOW + 7,
            blocks: [{ kind: "text", text: "已改为周六，请在下方确认新审批卡。" }],
          }),
        );
      }
      if (pollStage === "sat_approved") {
        msgs.push(
          makeWireMessage({
            threadId: "job_poll_f8",
            seq: 7,
            eventSeq: 9,
            role: "bot",
            at: NOW + 8,
            blocks: [{ kind: "text", text: "周六通知已发出。" }],
          }),
        );
      }
      return msgs;
    };

    const device = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      now: NOW,
      services: {
        demos: async (call, input): Promise<ValueMap> => {
          if (call === "settings-get") return { key: "ok", provider: "DeepSeek" };
          if (call === "bots-list") return { bots: [] };
          if (call === "routines-list") return { routines: [] };
          if (call === "memory-list") return { memories: [] };
          if (call === "threads-list") {
            return {
              threads: [
                {
                  threadId: "job_poll_f8",
                  botId: "demos",
                  ownerDid: "did:zu:ada",
                  title: "发周五活动通知",
                  state: "idle",
                  tokens: 40,
                  artifactCount: 0,
                  createdAt: NOW,
                  updatedAt: NOW + 2,
                },
              ],
            };
          }
          if (call === "threads-send") {
            pollStage = "after_steer_1";
            return { threadId: "job_poll_f8", state: "running" };
          }
          if (call === "threads-get") {
            const afterSeq = input.afterSeq !== undefined ? Number(input.afterSeq) : undefined;
            getProbes.push({ threadId: String(input.threadId), ...(afterSeq !== undefined ? { afterSeq } : {}) });
            const allMsgs = buildMsgs();
            const runningNow = pollStage === "after_steer_1" || pollStage === "after_steer_2" || pollStage === "after_steer_3";
            const filtered = afterSeq !== undefined && afterSeq > 0 ? allMsgs.filter((m) => Number(m.seq) > afterSeq) : allMsgs;
            const cursor = Math.max(0, ...allMsgs.map((m) => Number(m.eventSeq ?? m.seq)));
            if (pollStage === "after_steer_1") pollStage = "after_steer_2";
            else if (pollStage === "after_steer_2") pollStage = "after_steer_3";
            else if (pollStage === "after_steer_3") pollStage = "after_steer_final";
            return {
              thread: {
                threadId: "job_poll_f8",
                botId: "demos",
                ownerDid: "did:zu:ada",
                title: "发周五活动通知",
                state: runningNow ? "running" : "idle",
                tokens: 80,
                artifactCount: 0,
                createdAt: NOW,
                updatedAt: NOW + 10,
              },
              messages: filtered,
              cursor,
              hasMoreBefore: false,
              queued: [],
            } as unknown as ValueMap;
          }
          if (call === "devices-submit") {
            deviceSubmits.push(input);
            if (input.workId === "dw_poll_fri") {
              throw Object.assign(new Error("This entry isn’t valid, so the city won’t accept it."), {
                word: "bad",
                status: 400,
                service: "demos",
                call: "devices-submit",
                detail: "demos/devices-submit answered 400: This was already declined.",
              });
            }
            if (input.workId === "dw_poll_sat" && input.outcome === "approved") {
              if (satApprovedCount === 0) {
                satApprovedCount += 1;
                executedDays.push("周六");
              }
              pollStage = "sat_approved";
            }
            return {
              item: {
                workId: String(input.workId),
                threadId: "job_poll_f8",
                botId: "demos",
                connector: "pol",
                action: "service_call",
                summary: "Approve calling notice/publish",
                payloadJson: JSON.stringify({ day: "周六" }),
                status: "submitted",
                createdAt: NOW,
                updatedAt: NOW + 10,
              },
            };
          }
          return {};
        },
      },
    });
    (device.ctx.clock as { pause: (ms?: number) => Promise<void> }).pause = (ms = 0) =>
      new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 10)));
    seedCoordinatorRole(device);
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    await model.commands.open.run({ job: "job_poll_f8" });
    expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_poll_fri");

    const probesBeforeSteer = getProbes.length;
    const steered = await model.commands.steer.run({ job: "job_poll_f8", text: "改成周六" });
    expect(steered.ok).toBe(true);
    expect(deviceSubmits).toEqual([]);

    await vi.waitFor(() => {
      const cur = model.sources.state.getSnapshot().active;
      expect(cur?.state).toBe("waiting_approval");
      expect(cur?.pending?.callId).toBe("dw_poll_sat");
    });

    const steerProbes = getProbes.slice(probesBeforeSteer);
    expect(steerProbes[0]?.afterSeq).toBeUndefined();
    expect(steerProbes.some((p) => p.afterSeq === 4)).toBe(true);
    expect(steerProbes.some((p) => p.afterSeq === 5)).toBe(true);

    const activeAfterSteer = model.sources.state.getSnapshot().active;
    expect(activeAfterSteer).toBeDefined();
    const friHistoryEntry = activeAfterSteer?.entries?.find((e) => e.entryId === 2);
    expect(JSON.parse(friHistoryEntry?.data ?? "{}")).toMatchObject({ phase: "res", status: "declined" });
    expect(projectHomeTurns(activeAfterSteer).filter((t) => t.kind === "permission_card")).toMatchObject([
      { id: "device-work-dw_poll_fri", status: "denied" },
    ]);

    await model.commands.open.run({ job: "job_poll_f8" });
    expect(model.sources.state.getSnapshot().active?.state).toBe("waiting_approval");
    expect(model.sources.state.getSnapshot().active?.pending?.callId).toBe("dw_poll_sat");

    const approved = await model.commands.answer.run({ job: "job_poll_f8", callId: "dw_poll_sat", allow: true, choice: "" });
    expect(approved.ok).toBe(true);
    expect(executedDays).toEqual(["周六"]);
    expect(deviceSubmits.map((s) => s.workId)).toEqual(["dw_poll_sat"]);

    await vi.waitFor(() => {
      const cur = model.sources.state.getSnapshot().active;
      expect(cur?.state).toBe("done");
      expect(cur?.pending).toBeUndefined();
    });
    expect(projectHomeTurns(model.sources.state.getSnapshot().active).filter((t) => t.kind === "permission_card")).toMatchObject([
      { id: "device-work-dw_poll_fri", status: "denied" },
      { id: "device-work-dw_poll_sat", status: "approved" },
    ]);

    device.dispose();
  });
});
