import { checkUnit } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import * as demosApp from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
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

    expect(deadHost.records("demos/receipt")).toHaveLength(1);
    await deadHost.settle();
    expect(model.sources.state.getSnapshot().receipts).toHaveLength(1);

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

    const executed = await coordModel.commands.runAction.run({
      deliverableId: "deliv_act_1",
      actionId: "act_1",
      app: "spaces",
      command: "book",
      argsJson: JSON.stringify({ room: "Garden Hall", hours: 2 }),
    });
    expect(executed.ok).toBe(true);
    expect(invoked).toEqual([{ app: "spaces", command: "book", args: { room: "Garden Hall", hours: 2 }, confirmed: true }]);
    expect(coord.records("demos/receipt").some((r) => r.body?.target === "plugin_command")).toBe(true);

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
