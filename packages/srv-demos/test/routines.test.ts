import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseSkill } from "agents/skills";
import { describe, expect, it } from "vitest";
import { call, closeServer, makeDataDir, openServer, say, until } from "./support.ts";

describe("routines", () => {
  it("refuses a schedule that is not valid, and keeps the one before", async () => {
    const server = await openServer(() => say("ok"));
    const base = { ownerId: "alice", botId: "demos", name: "Daily", prompt: "Sum up." };
    const routine = server.routines.upsert({ ...base, schedule: "0 9 * * *" });
    expect(() => server.routines.upsert({ ...base, id: routine.id, schedule: "every day" })).toThrow('Schedule "every day"');
    expect(() => server.routines.upsert({ ...base, schedule: "0 9 * * *", timezone: "Mars/Base" })).toThrow("Mars/Base");
    expect(() => server.routines.upsert({ ...base, schedule: "2020-01-01T00:00:00" })).toThrow("no next run");
    expect(server.routines.list({ ownerId: "alice" })).toMatchObject([{ id: routine.id, schedule: "0 9 * * *" }]);
  });

  it("records webhook dispatch atomically with event dedup, recovers on restart, and settles thread origin", async () => {
    const dataDir = makeDataDir();
    let modelCalls = 0;
    const first = await openServer(
      () => {
        modelCalls += 1;
        return say("Webhook handled.");
      },
      { dataDir },
    );
    const routine = first.routines.upsert({
      ownerId: "alice",
      botId: "demos",
      name: "Ticket watcher",
      prompt: "Inspect incoming ticket.",
      eventType: "ticket.opened",
    });

    const home = first.threads.create({ ownerId: "alice", botId: "demos", isHome: true });
    await closeServer(first);

    const db = new DatabaseSync(join(dataDir, "demos.sqlite"));
    const now = Date.now();
    db.prepare("INSERT INTO demos_webhook_events (event_id, event_type, seq, received_at) VALUES (?, ?, ?, ?)").run(
      "ev_crash_1",
      "ticket.opened",
      1,
      now,
    );
    db.prepare(
      `INSERT INTO demos_dispatches (
         dispatch_id, request_id, thread_id, owner_id, bot_id, asker_id, payer_id,
         trigger_kind, source_seq, payload_json, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'webhook', 1, ?, 'queued', ?, ?)`,
    ).run(
      "dsp_wh_crash_1",
      `wh:ev_crash_1:${routine.id}:alice:demos`,
      home.threadId,
      "alice",
      "demos",
      "alice",
      "alice",
      JSON.stringify({ text: "Inspect incoming ticket.", whenBusy: "followUp" }),
      now,
      now,
    );
    db.prepare(
      `UPDATE demos_threads
       SET origin_kind = 'event', origin_routine_id = ?, origin_trigger_json = ?, origin_settled = 0
       WHERE thread_id = ?`,
    ).run(routine.id, JSON.stringify({ kind: "event", eventId: "ev_crash_1" }), home.threadId);
    db.close();

    const second = await openServer(
      () => {
        modelCalls += 1;
        return say("Webhook handled.");
      },
      { dataDir },
    );
    await until("reconciled webhook reply", async () => {
      const view = await second.threads.get({ threadId: home.threadId });
      return (
        view.thread.originSettled && view.messages.some((m) => m.blocks.some((b) => b.kind === "text" && b.text === "Webhook handled."))
      );
    });
    expect(modelCalls).toBe(1);

    const dup = await second.routines.webhook({
      eventId: "ev_crash_1",
      eventType: "ticket.opened",
      payload: { id: 1 },
    });
    expect(dup).toEqual({ accepted: false, matchedCount: 0 });
    await second.waitForThreadIdle(home.threadId);
    expect(modelCalls).toBe(1);

    const runRes = await second.routines.run({ ownerId: "alice", id: routine.id });
    expect(runRes.threadId).toBe(home.threadId);
    await second.waitForThreadIdle(home.threadId);
    const afterManual = second.engine.collab.getThread(home.threadId);
    expect(afterManual?.originKind).toBe("routine");
    expect(afterManual?.originRoutineId).toBe(routine.id);
    expect(afterManual?.originSettled).toBe(true);
    expect(modelCalls).toBe(2);
  });
});

describe("a Bot's own skills", () => {
  it("advertises summaries only and loads the selected override with the registered read tool", async () => {
    let instructions = "";
    let loaded = "";
    const server = await openServer(({ system, last }) => {
      if (last.role !== "toolResult") {
        instructions = system;
        return call("read", { path: "skill://writing" });
      }
      loaded = last.text;
      return say("ok");
    });
    const who = { ownerId: "alice", botId: "writer" };
    const change = {
      slug: "writing",
      action: "upsert",
      markdown: "---\nname: writing\ndescription: Write   weekly notes.\n---\nPrivate step: compare drafts.",
    };
    server.bots.update({ ...who, skillChangeJson: JSON.stringify(change) });
    const { threadId } = await server.threads.send({ ...who, text: "Write a weekly note." });
    await server.waitForThreadIdle(threadId);
    expect(server.engine.registeredToolNames()).toContain("read");
    expect(instructions).toContain("`read` on `skill://<name>`");
    expect(instructions).not.toContain("activate_skill");
    expect(instructions).not.toContain("Private step:");
    expect(instructions).toContain("- writing: Write weekly notes.");
    expect(loaded).toContain("Private step: compare drafts.");
    const prompt = await server.engine.routines.renderSkillsPrompt(who.ownerId, who.botId);
    const listed = Array.from(prompt?.matchAll(/^- ([\w-]+): /gm) ?? [], (match) => match[1]);
    expect(listed.sort()).toEqual(
      server.skills
        .list(who)
        .map((s) => s.slug)
        .sort(),
    );
    expect(prompt?.split("\n")).toHaveLength(listed.length + 1);
  });

  it("omits the catalog when no skills are installed", async () => {
    const server = await openServer(() => say("ok"), { skillsDir: makeDataDir() });
    expect(await server.engine.routines.renderSkillsPrompt("alice", "writer")).toBeUndefined();
  });

  it("keep a summary that is not plain YAML", async () => {
    const server = await openServer(() => say("ok"));
    const summary = 'Weekly: collect "wins", then post #team';
    const change = { slug: "weekly-brief", action: "upsert", name: "Weekly", summary, steps: ["Collect", "Post"] };
    server.bots.update({ ownerId: "alice", botId: "writer", skillChangeJson: JSON.stringify(change) });
    const path = join(server.engine.vmPool.botWorkspaceDir("alice", "writer"), ".agents", "skills", "weekly-brief", "SKILL.md");
    const parsed = parseSkill(readFileSync(path, "utf8"), { directory: "weekly-brief" });
    expect(parsed).toMatchObject({ ok: true });
    expect(JSON.stringify(parsed)).toContain(JSON.stringify(summary).slice(1, -1));
    expect(await server.engine.routines.renderSkillsPrompt("alice", "writer")).toContain("weekly-brief");
  });

  it("refuse a file without a name or a description", async () => {
    const server = await openServer(() => say("ok"));
    const change = { slug: "broken", action: "upsert", markdown: "# No frontmatter" };
    expect(() => server.bots.update({ ownerId: "alice", botId: "writer", skillChangeJson: JSON.stringify(change) })).toThrow(
      "Skill broken:",
    );
  });
});
