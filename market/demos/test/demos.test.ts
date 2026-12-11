import { checkUnit } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { mergeCityBots } from "../src/bots.ts";
import * as demosApp from "../src/index.ts";
import { type DemosModel, type DemosTaskDetail, previewDeliverable } from "../src/model.ts";
import { computeAdaptivePollDelayMs } from "../src/storage.ts";
import { projectHomeTurns } from "../src/turns.ts";
import { demosBotsUnit, demosReceiptsUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 11, 10, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

describe("demosReceiptsUnit pure fold", () => {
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
          scope: "self",
          kind: "post_article",
          target: "post_draft",
          title: "Initial Article Draft",
          targetKeys: ["draft-1"],
        }),
        mk("did:zu:ada", "demos/receipt", "job1~d1~post_draft", NOW - 10_000, {
          job: "job1",
          deliverableId: "d1",
          role: "editor",
          scope: "self",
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
    expect(view[0]?.targetKeys).toEqual(["draft-2"]);
  });

  test("demosBotsUnit folds out-of-order City Demos bot creates, updates, and retractions idempotently", () => {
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

describe("dead-host offline cold read and local sign-off", () => {
  test("passes command schemas and offline probes, reads cached tasks on dead host, and signs deliverables offline", async () => {
    const seededDataRows: { key: string; value: ValueMap }[] = [
      {
        key: "job_offline_1",
        value: {
          job: "job_offline_1",
          owner: "did:zu:city",
          scope: "city",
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
                  { kind: "image", cid: "bafkreiheroimagecid0001", caption: "Workshop diagram", width: "wide" },
                ],
              }),
              createdAt: NOW - 2_000,
              blobs: [
                {
                  path: "outputs/diagram.png",
                  cid: "bafkreiheroimagecid0001",
                  mime: "image/png",
                  size: 24_576,
                  alt: "Workshop diagram",
                },
              ],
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
                  await ctx.data.write("demos/tasks", row.key, row.value);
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
    deadHost.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });
    await deadHost.settle();

    const model = deadHost.model<DemosModel>("demos");
    expect(checkCommandSchemas("demos", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("demos", model.commands, 500, { probeWrites: true })).toEqual([]);

    const status = await model.commands.status.run({});
    expect(status.ok).toBe(true);
    if (status.ok) {
      expect(status.data.canManageCity).toBe(true);
      expect(status.data.totalTasks).toBe(1);
    }

    const opened = await model.commands.open.run({ job: "job_offline_1" });
    expect(opened.ok).toBe(true);
    if (opened.ok) {
      expect(opened.data.plan).toHaveLength(2);
      expect(opened.data.checkpoints).toHaveLength(1);
      expect(opened.data.deliverables).toHaveLength(1);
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
    const draftBlocks = postDrafts[0]?.value.blocks as readonly Record<string, unknown>[];
    expect(draftBlocks).toHaveLength(4);
    expect((draftBlocks[3]?.media as Record<string, unknown> | undefined)?.cid).toBe("bafkreiheroimagecid0001");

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

    const disconnected = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      now: NOW,
      offline: true,
    });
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

describe("end-to-end specialist roles, personal vs city scope, interactive checkpoints, and local sign-off", () => {
  test("drives all 4 roles, self/city ownership, file attachments, question answer, steer, restore, and signing post/note, arc/item, and notice/post", async () => {
    const coordDevice = start(demosApp, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada", "did:zu:bob"],
      now: NOW,
    });
    coordDevice.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 20_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });

    interface MockJob {
      job: string;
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
    let seqCounter = 0;

    coordDevice.serve("agent", async (call, input) => {
      if (call === "list") {
        const ownerFilter = typeof input.owner === "string" ? input.owner : "did:zu:ada";
        return {
          jobs: [...jobs.values()]
            .filter((j) => j.owner === ownerFilter)
            .map((j) => ({
              job: j.job,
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
        const owner = typeof input.owner === "string" ? input.owner : "did:zu:ada";
        const role = typeof input.role === "string" ? input.role : "general";
        const ask = typeof input.ask === "string" ? input.ask : "";
        const state = role === "editor" ? "waiting_approval" : "done";
        jobs.set(job, {
          job,
          owner,
          role,
          ask,
          state,
          attachments: Array.isArray(input.attachments) ? input.attachments : [],
        });
        return { job, state: "queued", owner, role };
      }

      if (call === "get") {
        const j = jobs.get(String(input.job));
        if (!j) throw new Error("job not found");
        if (j.state === "waiting_approval") {
          return {
            job: j.job,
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
              { title: "Read attached transcript", status: "done" },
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

        const deliverableByRole = () => {
          if (j.role === "editor") {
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
                  { kind: "image", cid: "bafkreichartcid002", caption: "Grid output chart" },
                ],
              }),
              createdAt: NOW + 50,
              blobs: [{ path: "chart.png", cid: "bafkreichartcid002", mime: "image/png", size: 8192, alt: "Grid chart" }],
            };
          }
          if (j.role === "curator") {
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
          if (j.role === "clerk") {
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
          deliverables: [deliverableByRole()],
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

    const rolesRes = await model.commands.roles.run({ limit: 2 });
    expect(rolesRes.ok).toBe(true);
    if (rolesRes.ok) {
      expect(rolesRes.data.roles.map((r) => r.id)).toEqual(["editor", "curator"]);
      expect(rolesRes.data.nextCursor).toBe("curator");
    }

    const d1 = await model.commands.dispatch.run({
      ask: "Turn townhall transcript into an illustrated article",
      role: "editor",
      scope: "self",
      attachments: [{ name: "townhall.md", mime: "text/markdown", text: "# Notes\nSolar grid milestone." }],
      idempotencyKey: "idem_editor_1",
    });
    expect(d1.ok).toBe(true);
    if (!d1.ok) return;
    expect(d1.data.owner).toBe("did:zu:ada");
    expect(d1.data.role).toBe("editor");

    const d1Dup = await model.commands.dispatch.run({
      ask: "Turn townhall transcript into an illustrated article",
      role: "editor",
      scope: "self",
      idempotencyKey: "idem_editor_1",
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
      media: [{ cid: "bafkreichartcid002", mime: "image/png" }],
    });

    const d2 = await model.commands.dispatch.run({
      ask: "Curate seminar links and notes",
      role: "curator",
      scope: "city",
    });
    expect(d2.ok).toBe(true);
    if (!d2.ok) return;
    expect(d2.data.owner).toBe("did:zu:city");
    expect(d2.data.scope).toBe("city");
    await settle();

    const adoptArc = await model.commands.adopt.run({ deliverableId: `d_${d2.data.job}` });
    expect(adoptArc.ok).toBe(true);
    if (adoptArc.ok) expect(adoptArc.data.keys).toHaveLength(2);
    expect(coordDevice.records("arc/item")).toHaveLength(2);

    const d3 = await model.commands.dispatch.run({
      ask: "Draft Friday assembly notice",
      role: "clerk",
      scope: "city",
    });
    expect(d3.ok).toBe(true);
    if (!d3.ok) return;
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
      role: "general",
      scope: "self",
      attachments: [{ name: "checkins.bin", mime: "application/octet-stream", base64: "AQIDBA==" }],
    });
    expect(d4.ok).toBe(true);
    if (!d4.ok) return;
    await settle();

    const adoptReport = await model.commands.adopt.run({ deliverableId: `d_${d4.data.job}` });
    expect(adoptReport.ok).toBe(true);
    expect(coordDevice.records("arc/item")).toHaveLength(3);

    const cityTasks = await model.commands.list.run({ scope: "city" });
    expect(cityTasks.ok).toBe(true);
    if (cityTasks.ok) expect(cityTasks.data.total).toBe(2);

    const stopped = await model.commands.stop.run({ job: d4.data.job });
    expect(stopped.ok).toBe(true);
    if (stopped.ok) expect(stopped.data.state).toBe("stopped");

    const residentDevice = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:ada", "did:zu:bob"],
      now: NOW,
    });
    residentDevice.serve("ai", async (call) => {
      if (call === "chat") {
        return {
          text: "# Resident Notice Draft\n\nCommunity potluck at 19:00.",
          model: "deepseek-chat",
          tokens: 64,
          cut: false,
        };
      }
      return {};
    });
    await residentDevice.settle();
    await settle();
    const resModel = residentDevice.model<DemosModel>("demos");

    const deniedScope = await resModel.commands.dispatch.run({
      ask: "Try city scope as non-coordinator",
      scope: "city",
    });
    expect(deniedScope.ok).toBe(false);
    if (!deniedScope.ok) expect(deniedScope.error.code).toBe("forbidden");

    const aiFallback = await resModel.commands.dispatch.run({
      ask: "Draft potluck notice",
      role: "clerk",
    });
    expect(aiFallback.ok).toBe(true);
    if (aiFallback.ok) expect(aiFallback.data.mode).toBe("ai");
    await settle();

    const aiDelivId = resModel.sources.state.getSnapshot().active?.deliverables[0]?.id ?? "";
    const deniedBulletin = await resModel.commands.adopt.run({
      deliverableId: aiDelivId,
      target: "bulletin_notice",
    });
    expect(deniedBulletin.ok).toBe(false);
    if (!deniedBulletin.ok) expect(deniedBulletin.error.code).toBe("forbidden");

    const allowedDraft = await resModel.commands.adopt.run({
      deliverableId: aiDelivId,
      target: "post_draft",
    });
    expect(allowedDraft.ok).toBe(true);

    coordDevice.dispose();
    residentDevice.dispose();
  });

  test("manages City and Personal Demos bots, enforces coordinator ward, attaches local plugin context without tainting, and executes cross-plugin actions via commandBus", async () => {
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
              bot: typeof input.bot === "string" ? input.bot : "my-writer",
              owner: typeof input.owner === "string" ? input.owner : "did:zu:ada",
              role: typeof input.role === "string" ? input.role : "editor",
              state: "done",
            };
          }
          if (call === "get") {
            return {
              job: "job_bus_1",
              bot: "my-writer",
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
              ],
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Book a room from my notes"}' }],
            };
          }
          return {};
        },
      },
    });
    coord.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });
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
      expect(ids).toContain("city-ops");
      expect(ids).toContain("my-writer");
      expect(ids).not.toContain("city-forged");
    }

    const savedCityBot = await coordModel.commands.saveBot.run({
      name: "Salon Host",
      scope: "city",
      role: "clerk",
      prompt: "Coordinate evening salons.",
      plugins: ["spaces", "notes"],
    });
    expect(savedCityBot.ok).toBe(true);
    expect(coord.records("demos/bot")).toHaveLength(2);

    const pluginsOut = await coordModel.commands.plugins.run({});
    expect(pluginsOut.ok).toBe(true);
    if (pluginsOut.ok) {
      expect(pluginsOut.data.plugins.map((p) => p.app)).toEqual(["notes", "spaces"]);
    }

    const dispatched = await coordModel.commands.dispatch.run({
      ask: "Turn my private notes into a workshop booking",
      bot: "my-writer",
      includeLocalPluginContext: true,
    });
    expect(dispatched.ok).toBe(true);
    expect(lastStartPayload?.bot).toBe("my-writer");
    expect(lastStartPayload?.ask).toBe("Turn my private notes into a workshop booking");
    expect(String(lastStartPayload?.ask)).not.toContain("[Standing instructions:");
    expect(String(lastStartPayload?.soul)).toContain("Turn personal notes");
    expect(lastStartPayload?.continueBot).toBe(true);
    expect(coordModel.sources.state.getSnapshot().active?.ask).toBe("Turn my private notes into a workshop booking");
    expect(lastStartPayload?.tainted).toBeUndefined();
    expect(lastStartPayload?.sandbox).toBeUndefined();
    expect(lastStartPayload?.profile).toBeUndefined();
    expect(lastStartPayload?.uses).toBeUndefined();
    expect(typeof lastStartPayload?.pluginSchemas).toBe("string");
    expect(String(lastStartPayload?.pluginSchemas)).toContain("notes");
    const stagedAtts = Array.isArray(lastStartPayload?.attachments) ? lastStartPayload.attachments : [];
    expect(stagedAtts.some((a) => typeof a === "object" && a !== null && (a as { name?: string }).name === "local-notes-list.json")).toBe(
      true,
    );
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

    const salonBotId = savedCityBot.ok ? savedCityBot.data.bot.id : "city-salon-host";
    await coordModel.commands.configure.run({ bot: salonBotId, clearActive: true });

    const executed = await coordModel.commands.runAction.run({
      deliverableId: "deliv_act_1",
      actionId: "act_1",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Garden Hall", hours: 2 }),
    });
    expect(executed.ok).toBe(true);
    expect(invoked).toEqual([{ app: "spaces", command: "book", args: { room: "Garden Hall", hours: 2 }, confirmed: true }]);
    expect(coord.records("demos/receipt")).toHaveLength(0);
    expect(coordModel.sources.state.getSnapshot().receipts.some((r) => r.target === "plugin_command" && r.pending === false)).toBe(true);

    const resident = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      now: NOW,
    });
    await resident.settle();
    await settle();
    const resModel = resident.model<DemosModel>("demos");

    const resBots = await resModel.commands.bots.run({});
    expect(resBots.ok).toBe(true);
    if (resBots.ok) {
      expect(resBots.data.bots.every((b) => b.scope === "self")).toBe(true);
    }

    const deniedSaveCity = await resModel.commands.saveBot.run({
      name: "Unauthorized City Bot",
      scope: "city",
    });
    expect(deniedSaveCity.ok).toBe(false);
    if (!deniedSaveCity.ok) expect(deniedSaveCity.error.code).toBe("forbidden");

    coord.dispose();
    resident.dispose();
  });
});

describe("P0 reliability: personal AI routing, watch backoff, reload recovery, non-question tool approvals, checkpoint ghosting, and receipt privacy", () => {
  test("routes through svc.ai when svc.agent city key is missing and personal-ai is opted in", async () => {
    const appWithPersonalAi: typeof demosApp = {
      ...demosApp,
      apply(ctx) {
        const personalAiServices = {
          list: () => [{ name: "ai", chosen: "personal-ai", active: "personal-ai" }],
        };
        const proxiedCtx = new Proxy(ctx, {
          get(target, prop, receiver) {
            if (prop === "services") return personalAiServices;
            const val: unknown = Reflect.get(target, prop, receiver);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
        demosApp.apply(proxiedCtx);
      },
    };

    let agentStartCalled = false;
    let aiChatCalled = false;

    const device = start(appWithPersonalAi, {
      me: "did:zu:ada",
      city: "did:zu:city",
      roles: ["coordinator"],
      residents: ["did:zu:ada"],
      now: NOW,
      services: {
        agent: async (call) => {
          if (call === "state") return { key: "missing", provider: "DeepSeek" };
          if (call === "list") return { jobs: [] };
          if (call === "start") {
            agentStartCalled = true;
            throw new Error("no DeepSeek key is configured for this city");
          }
          return {};
        },
        ai: async (call) => {
          if (call === "chat") {
            aiChatCalled = true;
            return {
              text: "# Personal AI Draft\n\nSynthesized cleanly with personal key.",
              model: "personal-model",
              tokens: 88,
              cut: false,
            };
          }
          return {};
        },
      },
    });
    device.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    expect(model.sources.state.getSnapshot().mode).toBe("ai");
    expect(model.sources.state.getSnapshot().personalAi).toBe(true);

    const res = await model.commands.dispatch.run({ ask: "Draft personal recap" });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.mode).toBe("ai");
    expect(aiChatCalled).toBe(true);
    expect(agentStartCalled).toBe(false);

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
            if (ms !== undefined && ms >= 400) pauseDelays.push(ms);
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
    let failForeverMode = false;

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
                      bot: "my-writer",
                      owner: "did:zu:ada",
                      role: "editor",
                      state: "done",
                      ask: "[Standing instructions: Turn personal notes into pages.]\n\nWrite spring recap",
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
                bot: "my-assistant",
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
                bot: "my-assistant",
                owner: "did:zu:ada",
                role: "general",
                state: "done",
                ask: "[Standing instructions: Organize schedules.]\n\nFinished while tab closed",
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
          const bot = typeof input.bot === "string" ? input.bot : "my-writer";
          if (bot === "my-writer") {
            job1Started = true;
            return { job: "job_backoff_1", bot, owner: "did:zu:ada", role: "editor", state: "running" };
          }
          return { job: "job_other_bot", bot, owner: "did:zu:ada", role: "general", state: "running" };
        }
        if (call === "get") {
          const jobId = String(input.job);
          if (jobId === "job_backoff_1") {
            if (failForeverMode) {
              throw new Error("persistent upstream gateway timeout");
            }
            job1Gets += 1;
            if (job1Gets <= 4) {
              throw new Error(`transient gateway error ${job1Gets}`);
            }
            return {
              job: "job_backoff_1",
              bot: "my-writer",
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
              bot: "my-assistant",
              owner: "did:zu:ada",
              role: "general",
              state: job2State,
              steps: 1,
              tokens: 90,
              ...(job2State === "done" ? { text: "Background bot completed while viewing writer." } : {}),
              events: [{ seq: 1, kind: "user", at: NOW, data: '{"text":"Check room calendar"}' }],
            };
          }
          if (jobId === "job_reload_finished") {
            return {
              job: "job_reload_finished",
              bot: "my-assistant",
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
                  data: '{"ask":"[Standing instructions: Organize schedules.]\\n\\nFinished while tab closed"}',
                },
              ],
            };
          }
          return {
            job: jobId,
            bot: "my-assistant",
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
      residents: ["did:zu:ada"],
      now: NOW,
    });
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
    const dBackoff = await model1.commands.dispatch.run({ ask: "Write spring recap", bot: "my-writer" });
    expect(dBackoff.ok).toBe(true);
    await settle();
    expect(pauseDelays.slice(0, 4)).toEqual([400, 800, 1600, 3200]);
    expect(model1.sources.state.getSnapshot().error).toBeUndefined();
    expect(model1.sources.state.getSnapshot().active?.state).toBe("done");
    expect(model1.sources.state.getSnapshot().active?.text).toBe("Recovered after backoff.");

    const dOther = await model1.commands.dispatch.run({ ask: "Check room calendar", bot: "my-assistant" });
    expect(dOther.ok).toBe(true);
    await model1.commands.configure.run({ bot: "my-writer" });
    job2State = "done";
    await settle();
    const otherAfterSwitch = await model1.commands.open.run({ job: "job_other_bot" });
    expect(otherAfterSwitch.ok && otherAfterSwitch.data.state).toBe("done");
    expect(otherAfterSwitch.ok && otherAfterSwitch.data.text).toBe("Background bot completed while viewing writer.");

    const removed = await model1.commands.remove.run({ job: "job_deleted_1" });
    expect(removed.ok).toBe(true);
    await model1.commands.configure.run({ refresh: true });
    expect(model1.sources.state.getSnapshot().tasks.some((t) => t.job === "job_deleted_1")).toBe(false);

    failForeverMode = true;
    pauseDelays.length = 0;
    await model1.commands.dispatch.run({ ask: "Trigger permanent outage", bot: "my-writer" });
    await settle();
    await settle();
    expect(model1.sources.state.getSnapshot().error).toContain("persistent upstream gateway timeout");

    dev1.dispose();

    const dev2 = start(makeApp(), {
      me: "did:zu:ada",
      city: "did:zu:city",
      residents: ["did:zu:ada"],
      now: NOW + 1000,
    });
    serveAgent(dev2);
    await dev2.settle();
    await settle();
    const model2 = dev2.model<DemosModel>("demos");
    expect(model2.sources.state.getSnapshot().tasks.some((t) => t.job === "job_deleted_1")).toBe(false);
    dev2.dispose();
  });

  test("preserves non-question tool arguments on approve, clears ghost deliverables on checkpoint restore, and never leaks personal or draft receipts publicly", async () => {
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
              bot: typeof input.bot === "string" ? input.bot : "my-writer",
              owner: typeof input.owner === "string" ? input.owner : "did:zu:ada",
              role: "editor",
              state: "queued",
            };
          }
          if (call === "get") {
            if (currentPhase === "tool_pending") {
              return {
                job: "job_tool_1",
                bot: "my-writer",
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
                bot: "my-writer",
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
                    id: "deliv_self_1",
                    kind: "post_article",
                    title: "Private Analysis Draft",
                    summary: "Personal summary",
                    body: JSON.stringify({
                      title: "Private Analysis Draft",
                      lead: "Personal summary",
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
              bot: "my-writer",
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
    device.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");

    await model.commands.dispatch.run({ ask: "Run analysis", bot: "my-writer", scope: "self" });
    await settle();
    expect(model.sources.state.getSnapshot().active?.pending?.tool).toBe("sandbox_exec");

    const approvedEmpty = await model.commands.answer.run({ allow: true });
    expect(approvedEmpty.ok).toBe(true);
    expect(approveCalls).toHaveLength(1);
    expect(approveCalls[0]?.allow).toBe(true);
    expect(approveCalls[0]?.input).toBeUndefined();
    await settle();

    expect(model.sources.state.getSnapshot().active?.deliverables).toHaveLength(1);

    const selfDraftAdopt = await model.commands.adopt.run({ deliverableId: "deliv_self_1", target: "post_draft" });
    expect(selfDraftAdopt.ok).toBe(true);
    expect(device.records("demos/receipt")).toHaveLength(0);

    const selfNoteAdopt = await model.commands.adopt.run({ deliverableId: "deliv_self_1", target: "post_note" });
    expect(selfNoteAdopt.ok).toBe(true);
    expect(device.records("post/note")).toHaveLength(1);
    expect(device.records("demos/receipt")).toHaveLength(0);
    expect(model.sources.state.getSnapshot().receipts.length).toBeGreaterThanOrEqual(2);
    expect(model.sources.state.getSnapshot().receipts.every((r) => r.pending === false)).toBe(true);

    const restored = await model.commands.restore.run({ seq: 1 });
    expect(restored.ok).toBe(true);
    const afterRestore = model.sources.state.getSnapshot().active;
    expect(afterRestore?.deliverables).toEqual([]);
    expect(afterRestore?.plan).toEqual([]);
    expect(afterRestore?.text).toBeUndefined();

    device.dispose();
  });
});

describe("Agent Studio v2: projectHomeTurns, rich HTML sanitization, adaptive poller, memories, routines, handoff, and multi-turn svc.ai", () => {
  test("projects chronological multi-turn events with attachments, steer, routine, handoff, tool traces, web citations, and live draftText", () => {
    const detail: DemosTaskDetail = {
      job: "job_turns_1",
      bot: "my-writer",
      owner: "did:zu:ada",
      scope: "self",
      role: "editor",
      state: "running",
      ask: "Summarize community energy notes",
      steps: 4,
      tokens: 640,
      draftText: "Drafting section two with live metrics [1]...",
      pollMs: 150,
      tainted: false,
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
            fromBot: "my-assistant",
            toBot: "my-writer",
            summary: " Verified schedule availability.",
            ask: "Add Friday demo time",
            includeWorkspace: true,
          }),
        },
      ],
      createdAt: NOW,
      updatedAt: NOW + 65,
    };

    const turns = projectHomeTurns(detail);
    expect(turns.map((t) => t.kind)).toEqual([
      "routine",
      "tools",
      "assistant",
      "checkpoint",
      "deliverable",
      "user",
      "user",
      "handoff",
      "assistant",
    ]);

    const routineTurn = turns[0];
    expect(routineTurn?.kind === "routine" && routineTurn.name).toBe("Morning Energy Check");

    const toolGroup = turns[1];
    expect(toolGroup?.kind === "tools" && toolGroup.traces[0]?.tool).toBe("web_search");
    expect(toolGroup?.kind === "tools" && toolGroup.traces[0]?.inputSummary).toContain("community microgrid benchmarks");
    expect(toolGroup?.kind === "tools" && toolGroup.traces[0]?.pending).toBe(false);

    const firstAssistant = turns[2];
    expect(firstAssistant?.kind === "assistant" && firstAssistant.streaming).toBe(false);
    expect(firstAssistant?.kind === "assistant" && firstAssistant.citations).toEqual([
      {
        index: 1,
        url: "https://zuzalu.org/grid-2026",
        site: "zuzalu.org",
        title: "Civic Microgrid Report 2026",
        snippet: "Peak solar output reached 42 kW.",
      },
    ]);

    const followUpUser = turns[5];
    expect(followUpUser?.kind === "user" && followUpUser.attachments).toEqual(["inverter-q4.csv"]);
    expect(followUpUser?.kind === "user" && followUpUser.localContext).toBe(true);

    const steerTurn = turns[6];
    expect(steerTurn?.kind === "user" && steerTurn.isSteer).toBe(true);

    const handoffTurn = turns[7];
    expect(handoffTurn?.kind === "handoff" && handoffTurn.direction).toBe("incoming");
    expect(handoffTurn?.kind === "handoff" && handoffTurn.includeWorkspace).toBe(true);

    const liveDraft = turns[8];
    expect(liveDraft?.kind === "assistant" && liveDraft.streaming).toBe(true);
    expect(liveDraft?.kind === "assistant" && liveDraft.text).toContain("Drafting section two");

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
    expect(computeAdaptivePollDelayMs({}, 0)).toBe(400);
    expect(computeAdaptivePollDelayMs(undefined, 1)).toBe(400);
    expect(computeAdaptivePollDelayMs(undefined, 2)).toBe(800);
    expect(computeAdaptivePollDelayMs(undefined, 3)).toBe(1600);
    expect(computeAdaptivePollDelayMs(undefined, 6)).toBe(3200);

    const merged = mergeCityBots(
      [
        {
          key: "city-editor",
          cid: "bafkreieditor",
          id: "city-editor",
          by: "did:zu:ada",
          name: "City Editorial Lead",
          icon: "✒️",
          role: "editor",
          prompt: "Updated city prompt",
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
    const editor = merged.find((b) => b.id === "city-editor");
    const salon = merged.find((b) => b.id === "city-salon");
    expect(editor?.pending).toBe(true);
    expect(salon?.pending).toBe(true);
    expect(salon?.custom).toBe(true);
  });

  test("drives Memory CRUD, Routine schedule/event CRUD & Run Now, Bot Handoff, Checkpoint Branching, follow-up Steer with attachments, Web taint locking, and multi-turn svc.ai history", async () => {
    const startCalls: ValueMap[] = [];
    const sayCalls: ValueMap[] = [];
    const handoffCalls: ValueMap[] = [];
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
          if (call === "state") return { key: "ok", provider: "DeepSeek" };
          if (call === "list") return { jobs: [] };
          if (call === "bots-status") {
            return {
              bots: [
                {
                  bot: "my-writer",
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
              owner: typeof input.owner === "string" ? input.owner : "did:zu:ada",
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
              bot: typeof input.bot === "string" ? input.bot : "my-writer",
              owner: typeof input.owner === "string" ? input.owner : "did:zu:ada",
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
            const bot = jobId === "job_handoff_dest" ? "my-assistant" : "my-writer";
            return {
              job: jobId,
              bot,
              owner: "did:zu:ada",
              role: bot === "my-assistant" ? "general" : "editor",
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
    device.seed("did:zu:city", {
      type: "city/role",
      key: "coord-ada",
      to: "did:zu:city",
      at: NOW - 10_000,
      body: { who: "did:zu:ada", kind: "coordinator", ok: true },
    });
    await device.settle();
    await settle();

    const model = device.model<DemosModel>("demos");
    expect(model.sources.state.getSnapshot().botStatuses["my-writer"]?.unread).toBe(2);

    const savedMem = await model.commands.saveMemory.run({
      bot: "my-writer",
      topic: "style",
      text: "Prefer concise active-voice headings.",
    });
    expect(savedMem.ok).toBe(true);
    expect(model.sources.state.getSnapshot().memories).toHaveLength(1);

    const memId = savedMem.ok ? savedMem.data.memory.id : "";
    const delMem = await model.commands.deleteMemory.run({ id: memId, bot: "my-writer" });
    expect(delMem.ok).toBe(true);
    expect(model.sources.state.getSnapshot().memories).toHaveLength(0);

    const savedRt = await model.commands.saveRoutine.run({
      bot: "my-writer",
      name: "Daily Digest",
      prompt: "Summarize new community posts.",
      schedule: "daily:08:00",
    });
    expect(savedRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(1);
    const rtId = savedRt.ok ? savedRt.data.routine.id : "";

    const ranRt = await model.commands.runRoutine.run({ id: rtId, bot: "my-writer" });
    expect(ranRt.ok && ranRt.data.job).toBe("job_routine_run_1");
    await settle();

    const delRt = await model.commands.deleteRoutine.run({ id: rtId, bot: "my-writer" });
    expect(delRt.ok).toBe(true);
    expect(model.sources.state.getSnapshot().routines).toHaveLength(0);

    await model.commands.dispatch.run({ ask: "Research solar pricing", bot: "my-writer", web: true });
    expect(startCalls.at(-1)?.uses).toEqual(["records", "blobs", "vision", "web", "art", "sandbox"]);
    await settle();

    const steeredWithFile = await model.commands.steer.run({
      text: "Compare against this quote",
      attachments: [{ name: "quote.txt", mime: "text/plain", text: "Inverter: 1200" }],
    });
    expect(steeredWithFile.ok).toBe(true);
    expect(sayCalls).toHaveLength(1);
    expect(Array.isArray(sayCalls[0]?.attachments) && sayCalls[0]?.attachments).toHaveLength(1);
    expect(String(sayCalls[0]?.soul)).toContain("Turn personal notes");

    nextTainted = true;
    await model.commands.configure.run({ refresh: true });
    await settle();
    await model.commands.dispatch.run({ ask: "Follow up while tainted", bot: "my-writer", web: true });
    expect(startCalls.at(-1)?.uses).toEqual(["records", "blobs", "vision", "art", "sandbox"]);

    const branched = await model.commands.branchCheckpoint.run({
      seq: 1,
      ask: "Branch into a short executive summary",
    });
    expect(branched.ok).toBe(true);
    expect(startCalls.at(-1)?.fromCheckpoint).toBe(1);
    expect(startCalls.at(-1)?.continueBot).toBe(true);

    const handedOff = await model.commands.handoffBot.run({
      toBot: "my-assistant",
      ask: "Schedule Friday review room",
      includeWorkspace: true,
    });
    expect(handedOff.ok).toBe(true);
    expect(handoffCalls).toHaveLength(1);
    expect(handoffCalls[0]?.toBot).toBe("my-assistant");
    expect(model.sources.state.getSnapshot().activeBot.id).toBe("my-assistant");

    device.dispose();

    const aiMessagesSeen: unknown[] = [];
    const aiDevice = start(demosApp, {
      me: "did:zu:bob",
      city: "did:zu:city",
      residents: ["did:zu:bob"],
      now: NOW,
      services: {
        ai: async (call, input) => {
          if (call === "chat") {
            aiMessagesSeen.push(input.messages);
            return {
              text: `Turn ${aiMessagesSeen.length} response`,
              model: "personal-model",
              tokens: 50,
              cut: false,
            };
          }
          return {};
        },
      },
    });
    await aiDevice.settle();
    await settle();
    const aiModel = aiDevice.model<DemosModel>("demos");

    await aiModel.commands.dispatch.run({ ask: "First personal turn", bot: "my-writer" });
    await settle();
    await aiModel.commands.steer.run({ text: "Second personal turn" });
    await settle();

    expect(aiMessagesSeen).toHaveLength(2);
    const secondCallMsgs = aiMessagesSeen[1] as ReadonlyArray<{ readonly role: string; readonly content: string }>;
    expect(secondCallMsgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    const aiTurns = projectHomeTurns(aiModel.sources.state.getSnapshot().active);
    expect(aiTurns.filter((t) => t.kind === "user")).toHaveLength(2);
    expect(aiTurns.filter((t) => t.kind === "assistant")).toHaveLength(2);

    aiDevice.dispose();
  });
});
