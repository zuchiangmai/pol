import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanManuscript, fromUtf8, isManuscript, recapSource, shortCodeOfId, transcriptBytes, utf8 } from "@pol/app-kit";
import { deliver, Storage as HostStorage, type Stat, staticKeys } from "@pol/host";
import { asObject, KeyState, memoryLimits, memoryQuota, Quota, QuotaLedger } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  createGenesis,
  decode,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { describe, expect, onTestFinished, test } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import type { CityRecordSigner } from "../src/city-pass.ts";
import { editorialInstructions } from "../src/editorial-skills.ts";
import { type ManuscriptModelMessage, ManuscriptWriterScheduler } from "../src/manuscript-writer.ts";
import { eventMaterials, nextRecap, recapStillPublic } from "../src/recap-sources.ts";
import type { AgentRunner } from "../src/runner.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";
import { SAMPLE_M4A, SAMPLE_PNG } from "./fixtures/event-media.ts";

function isArticleReview(content: unknown) {
  return typeof content === "string" && content.startsWith("Review this illustrated event draft");
}

const acceptedReview = { text: '{"verdict":"pass","issues":[]}', tokens: 17, model: "reviewer", cut: false };

describe("ManuscriptWriterScheduler host-side automatic manuscript authoring", () => {
  function writeRawBlob(root: string, bytes: Uint8Array): { readonly cid: string; readonly size: number } {
    const cid = Cid.of(RAW, bytes);
    const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, target);
    return { cid: cid.toString(), size: bytes.byteLength };
  }

  async function signedCity() {
    const dir = mkdtempSync(join(tmpdir(), "pol-manuscript-writer-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    let nowMs = 1_797_050_000_000;
    const storage = new HostStorage(dir, { now: () => nowMs });
    const dbPath = agentDbPath(dir);
    const openStore = () => {
      const store = new AgentStore(dbPath);
      onTestFinished(() => store.close());
      return store;
    };
    onTestFinished(() => storage.close());

    const citySignerKey = secretKeySigner(randomSecretKey());
    const residentSignerKey = secretKeySigner(randomSecretKey());
    const rotSecret = randomRotationSecret("p256");
    const { did: CITY } = await createGenesis({
      rotation: rotationKey("p256", rotSecret),
      zuKeys: [citySignerKey.pub],
    });
    const resRotSecret = randomRotationSecret("p256");
    const { did: RESIDENT } = await createGenesis({
      rotation: rotationKey("p256", resRotSecret),
      zuKeys: [residentSignerKey.pub],
    });
    const resolver = staticKeys({
      [CITY]: [citySignerKey.pub],
      [RESIDENT]: [residentSignerKey.pub],
    });

    const putSigned = async (
      by: string,
      signer: ReturnType<typeof secretKeySigner>,
      type: string,
      key: string,
      body: ValueMap,
    ): Promise<{ readonly stat: Stat; readonly cid?: Cid }> => {
      const held = storage.existing(by)?.atPath(type, key) ?? [];
      const { current } = resolvePath(held, storage.lookup);
      const prev = sortPrev(current.map((r) => r.cid));
      const last = held.reduce((m, r) => Math.max(m, Number(r.header.at)), Number.NEGATIVE_INFINITY);
      const bCid = bodyCid(body);
      nowMs += 10;
      const signed = await signRecord(
        {
          by,
          to: CITY,
          type,
          key,
          at: nextAt(
            nowMs,
            current.map((r) => r.header.at),
            Number.isFinite(last) ? last : undefined,
          ),
          ...(prev.length > 0 ? { prev } : {}),
          body: bCid,
        },
        signer,
      );
      const cid = recordCid(signed);
      const res = await deliver(
        { storage, keys: resolver },
        {
          recs: [signed],
          blocks: { [bCid.toString()]: body },
        },
      );
      const stat = res[cid.toString()] ?? "bad";
      return stat === "ok" ? { stat, cid } : { stat };
    };

    const citySigner: CityRecordSigner = {
      putRecord: (type, key, body) => putSigned(CITY, citySignerKey, type, key, body),
      remove: async () => ({ stat: "bad" }),
    };

    await putSigned(CITY, citySignerKey, "city/role", "res-1", {
      who: RESIDENT,
      kind: "resident",
      ok: true,
    });

    return {
      dir,
      CITY,
      RESIDENT,
      storage,
      openStore,
      citySigner,
      now: () => nowMs,
      advance: (ms: number) => {
        nowMs += ms;
      },
      put: (type: string, key: string, body: ValueMap) => putSigned(RESIDENT, residentSignerKey, type, key, body),
    };
  }

  function startPersonalRecap(runner: AgentRunner, asker: string, input: Awaited<ReturnType<typeof nextRecap>>, preference: string) {
    if (!input) throw new Error("Expected public event materials");
    return runner.start(
      asker,
      {
        bot: "pol",
        role: "editor",
        profile: "writing",
        uses: ["blobs", "vision"],
        plugins: [],
        ask: [`[Event recap ${input.source.id}]`, editorialInstructions(Boolean(input.source.audio)), preference].join("\n"),
        attachments: [{ name: "session.json", mime: "application/json", text: input.material }, ...input.attachments],
      },
      { kind: "routine", eventPayload: { manual: true, recap: input.source } },
    );
  }

  async function checkDraftRule(repair: boolean) {
    const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
    const vm = createPiVm(join(dir, "vm-event-drafts"));
    const sandbox = vm.sandbox();
    const store = openStore();
    const config = Config({});
    const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
    const tools = new ToolRegistry(
      createBuiltinTools({ storage, store, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
    );
    const prompts: string[] = [];
    const started = new Set<string>();
    let active = true;
    let interrupt: (() => Promise<void>) | undefined;
    let speechCalls = 0;
    const transcribeAudio = async () => {
      speechCalls++;
      return { model: "offline", segments: [{ index: 0, startMs: 1000, endMs: 3000, timeLabel: "0:01", text: "[inaudible]" }] };
    };
    const { runner, routines, gate, provider } = agentProvider({
      config,
      city: CITY,
      store,
      storage,
      meter,
      tools,
      transcribeAudio,
      keys: new KeyState("mock"),
      completer: {
        provider: "Mock",
        model: "editor",
        async chat(req) {
          if (isArticleReview(req.messages[0]?.content)) return acceptedReview;
          const answer = { text: "Done", tokens: 40, model: "editor", cut: false };
          if (started.has(req.user)) return answer;
          started.add(req.user);
          if (interrupt) {
            await interrupt();
            return answer;
          }
          prompts.push(JSON.stringify(req.messages));
          return {
            ...answer,
            calls: [
              {
                id: "actual",
                type: "function",
                function: {
                  name: "deliver_draft",
                  arguments: JSON.stringify({
                    kind: "post_article",
                    title: "下一种坐姿",
                    body: {
                      lang: "zh-Hans",
                      lead: "为什么要换坐姿？",
                      blocks: [
                        { kind: "paragraph", text: "比起固定的坐姿，定时换个姿势更重要。" },
                        { kind: "image", asset: 1, caption: "现场示范" },
                      ],
                    },
                  }),
                },
              },
            ],
          };
        },
      },
      getSandbox: () => sandbox,
      getPublicGateUrl: vm.getPublicGateUrl,
      is: (asker) => active && asker === RESIDENT,
      now,
    });
    vm.attach(gate);
    onTestFinished(async () => {
      routines.dispose();
      runner.dispose();
      await sandbox.dispose?.();
    });
    const prefs = {
      name: "Event drafts",
      bot: "pol",
      prompt: "workshop",
      schedule: "draft-event:0:zh-Hans:-:3",
      plugins: ["archive", "post"],
    };
    expect(() => routines.save(RESIDENT, prefs)).toThrow();
    expect(() => routines.save(RESIDENT, { ...prefs, owner: CITY, enabled: false })).toThrow();
    const row = routines.save(RESIDENT, { ...prefs, enabled: false });
    const update = { ...prefs, id: row.id };
    expect(() => routines.save(RESIDENT, { ...update, enabled: true })).toThrow();
    const audio = writeRawBlob(dir, SAMPLE_M4A);
    const tx = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "0", text: "The best posture is the next posture." }] }));
    const pic = writeRawBlob(dir, SAMPLE_PNG);
    const deck = (key: string, file = pic) =>
      put("arc/deck", key, {
        title: "Slides",
        event: RESIDENT + "~" + key,
        pages: 1,
        files: [{ ...file, type: file === pic ? "image/png" : "image/jpeg" }],
      });
    const talk = async (key: string, title: string) => {
      const start = now(),
        end = start + 60000;
      await put("ev/event", key, { title, start, end, place: "Hall", about: "Posture" });
      await put("tape/take", key, {
        event: RESIDENT + "~" + key,
        title: "Recording",
        start,
        end,
        ...(!repair || key !== "new" ? { text: { file: tx.cid, size: tx.size } } : {}),
        parts: [{ n: 0, t0: 0, dur: 60000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
      });
      advance(65000);
    };
    await talk("old", "Earlier workshop");
    await deck("old");
    const who = { asker: RESIDENT, to: CITY };
    expect(await provider.call("routine-run", { id: row.id }, who)).toMatchObject({ skipped: true, reason: "match:Earlier workshop" });
    expect(() => routines.save(RESIDENT, { ...update, enabled: true, prompt: "*" })).toThrow();
    expect(() => routines.save(RESIDENT, { ...update, enabled: true, plugins: ["archive"] })).toThrow();
    routines.save(RESIDENT, { ...update, enabled: true });
    const memory = store.saveMemory({
      city: CITY,
      owner: RESIDENT,
      bot: row.bot,
      kind: "article",
      origin: "owner",
      text: "Open with a question.",
      now: now(),
    });
    const voice = "我写稿时偏好用具体的反例作结。";
    const area = { city: CITY, owner: RESIDENT, bot: row.bot, project: "" };
    const sourceJob = store.createJob({
      city: CITY,
      asker: RESIDENT,
      bot: row.bot,
      ask: voice,
      slot: "main",
      think: false,
      now: now(),
    }).job;
    store.updateJob(sourceJob.id, { state: "done", updatedAt: now() });
    store.observations.record(area, {
      job: sourceJob.id,
      seq: 1,
      now: now(),
      revision: store.observations.revision(area),
      facts: [
        { kind: "writing", text: voice },
        { kind: "person", text: "Private relationship." },
      ],
      forget: [],
    });
    await talk("other", "Another talk");
    await deck("other");
    await talk("new", "New Workshop");
    await routines.tick();
    expect(prompts).toHaveLength(0);
    await deck("new");
    const [a] = await Promise.all([routines.tick(), routines.tick()]);
    const id = a[0]?.job;
    if (!id) throw new Error(JSON.stringify(a));
    if (repair) {
      const waiting = store.getJob(id);
      expect(waiting, waiting?.error).toMatchObject({ state: "queued", queuedRoutine: true });
      const cursor = store.getRoutine(CITY, row.id)?.lastCursor;
      expect(speechCalls).toBe(1);
      expect(prompts).toHaveLength(0);
      await deck("new");
      for (let i = 0; i < 2; i++) {
        advance(90_000);
        await runner.drain();
        await routines.tick();
      }
      expect(speechCalls).toBe(1);
      expect(prompts).toHaveLength(0);
      const start = now() - 240_000;
      await put("tape/take", "new", {
        event: RESIDENT + "~new",
        title: "Recording",
        start,
        end: start + 60_000,
        text: { file: tx.cid, size: tx.size },
        parts: [{ n: 0, t0: 0, dur: 60000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
      });
      advance(90_000);
      await runner.drain();
      expect(store.getRoutine(CITY, row.id)).toMatchObject({ lastCursor: cursor, lastJob: id, lastStatus: "done" });
      expect(speechCalls).toBe(1);
    }
    const job = runner.get(RESIDENT, id).job;
    expect(
      job.state,
      JSON.stringify([job.error, job.stopReason, runner.get(RESIDENT, id).events.filter((e) => e.kind === "tool_result")]).slice(0, 600),
    ).toBe("done");
    expect(job).toMatchObject({ owner: RESIDENT, payer: RESIDENT, bot: row.bot });
    expect(job.deliverables).toHaveLength(1);
    expect(store.recap(id)).toMatchObject({ reviewOnly: true, event: RESIDENT + "~new" });
    expect(store.recapHistory(CITY, CITY)).toHaveLength(0);
    await routines.tick();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Preferred opening for this article: a question");
    expect(prompts[0]).toContain(voice);
    expect(prompts[0]).not.toContain("Private relationship.");
    store.deleteMemory(CITY, RESIDENT, row.bot, memory.id);
    const page = writeRawBlob(dir, new Uint8Array([255, 216, 255, 224, 0, 8, 74, 70, 73, 70, 0, 0, 255, 217]));
    await deck("new", page);
    await routines.tick();
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("Preferred opening");
    await routines.tick();
    expect(prompts).toHaveLength(2);
    await talk("last", "Workshop");
    await deck("last");
    await routines.tick();
    expect(prompts).toHaveLength(3);
    expect(store.getRoutine(CITY, row.id)?.enabled).toBe(false);
    await talk("over", "Workshop");
    await deck("over");
    expect(await routines.tick()).toEqual([]);
    expect(prompts).toHaveLength(3);
    await provider.call("routine-run", { id: row.id }, who);
    routines.save(RESIDENT, { ...update, enabled: true });
    await talk("retired", "Workshop");
    await deck("retired");
    active = false;
    expect(await routines.tick()).toEqual([]);
    expect(store.getRoutine(CITY, row.id)?.enabled).toBe(false);
    active = true;
    expect(await routines.tick()).toEqual([]);
    expect(prompts).toHaveLength(3);
    await provider.call("routine-run", { id: row.id }, who);
    routines.save(RESIDENT, { ...update, enabled: true });
    await talk("interrupt", "Workshop");
    await deck("interrupt");
    interrupt = async () => {
      active = false;
      await routines.tick();
    };
    const [interrupted] = await routines.tick();
    expect(interrupted?.job).toBeDefined();
    const stopped = store.getRoutine(CITY, row.id);
    expect(stopped).toMatchObject({ enabled: false, lastStatus: "unavailable" });
    if (!stopped?.lastJob) throw new Error("Missing draft job");
    expect(store.getOwnedJob(CITY, RESIDENT, stopped.lastJob)).toMatchObject({ state: "stopped" });
    expect(() => runner.stop(RESIDENT, stopped.lastJob ?? "")).toThrow();
  }
  test.each([false, true])("personal draft previews are free and each version runs once (repair: %s)", checkDraftRule, 30000);

  test.each([false, true])(
    "a personal writer can wait for a late deck and requires its sources to stay public until delivery (withdrawn: %s)",
    async (withdrawn) => {
      const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
      const vm = createPiVm(join(dir, "vm"));
      const sandbox = vm.sandbox();
      const store = openStore();
      const config = Config({});
      const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
      const tools = new ToolRegistry(
        createBuiltinTools({ storage, store, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      );
      let calls = 0;
      const legacyPrompts: string[] = [];
      const prefs = { name: "After events", bot: "pol", prompt: "Write in English.", schedule: "after-event:30" };
      const routine = store.saveRoutine({
        ...prefs,
        city: CITY,
        owner: CITY,
        asker: RESIDENT,
        role: "editor",
        triggerKind: "schedule",
        enabled: true,
        now: now(),
      });
      const { runner, routines, gate, provider } = agentProvider({
        config,
        city: CITY,
        getCitySite: () => "https://city.example.org/",
        store,
        storage,
        meter,
        tools,
        keys: new KeyState("mock"),
        completer: {
          provider: "Mock",
          model: "editor",
          async chat(req) {
            if (isArticleReview(req.messages[0]?.content)) return acceptedReview;
            expect(req.slot).toBe("writing");
            legacyPrompts.push(JSON.stringify(req.messages));
            const answer = { text: "Two drafts ready for review.", tokens: 100, model: "editor", cut: false };
            if (++calls > 1) {
              if (withdrawn) await put("arc/mark", `${RESIDENT}~take`, { to: "hide" });
              return answer;
            }
            const draft = (lang: "en" | "zh-Hans", title: string, blocks: object[]) => ({
              type: "function",
              id: lang,
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({
                  kind: "post_article",
                  title,
                  body: { lang, title, lead: title, blocks },
                }),
              },
            });
            return {
              ...answer,
              calls: [
                draft("en", "The idea in one picture", [
                  { kind: "paragraph", text: "Organizers opened a new library to residents." },
                  { kind: "image", asset: 1, caption: "The library slide" },
                ]),
                draft("zh-Hans", "一图读懂新图书馆", [
                  { kind: "paragraph", text: "组织者向居民开放了一座新的社区图书馆。" },
                  { kind: "image", asset: 1, caption: "图书馆幻灯片" },
                ]),
              ],
            };
          },
        },
        getSandbox: () => sandbox,
        getPublicGateUrl: vm.getPublicGateUrl,
        is: (asker) => asker === RESIDENT,
        now,
      });
      vm.attach(gate);
      onTestFinished(async () => {
        routines.dispose();
        runner.dispose();
        await sandbox.dispose?.();
      });
      store.saveMemory({ city: CITY, owner: CITY, bot: "pol", text: "Private editorial note", tainted: true, now: now() });
      store.saveMemory({
        city: CITY,
        owner: RESIDENT,
        bot: "pol",
        kind: "article",
        origin: "owner",
        text: "Open with a question.",
        now: now(),
      });
      expect(() => routines.save(RESIDENT, prefs)).toThrow();
      expect(() => routines.save(RESIDENT, { ...prefs, owner: CITY, schedule: "after-event:99999" })).toThrow();
      const select = () =>
        nextRecap({
          storage,
          city: CITY,
          now: now(),
          manual: true,
          delay: 30,
          since: routine.createdAt,
          history: store.recapHistory(CITY, RESIDENT),
          is: (who) => who === RESIDENT,
        });
      expect(() => routines.save(RESIDENT, { ...prefs, owner: CITY })).toThrow();
      const event = `${RESIDENT}~library`;
      const start = now();
      await put("ev/event", "library", { title: "Library", start, end: start + 150_000, place: "Hall", about: "Opening" });
      const file = writeRawBlob(
        dir,
        transcriptBytes({
          segs: [
            { t: 1000, d: 2000, sp: "", text: "Today we opened the library." },
            { t: 120_000, d: 3000, sp: "", text: "Will this service be available tomorrow?" },
          ],
        }),
      );
      await put("tape/take", "take", {
        event,
        start,
        end: start + 150_000,
        title: "Recording",
        text: { file: file.cid, size: file.size },
        turns: [{ deck: `${RESIDENT}~slides`, flips: [{ t: 500, page: 1 }], end: 90_000 }],
      });
      const pic = writeRawBlob(dir, new Uint8Array([255, 216, 255, 224, 0, 8, 74, 70, 73, 70, 0, 0, 255, 217]));
      const deck = { title: "Library", event, take: `${RESIDENT}~take`, pages: 1, files: [{ ...pic, type: "image/jpeg" }] };
      await put("arc/deck", "slides", { ...deck, private: true });
      expect(await routines.tick()).toEqual([]);
      advance(2_000_000);
      expect(await select()).toBeUndefined();
      expect(await routines.tick()).toEqual([]);
      expect(calls).toBe(0);
      await put("arc/deck", "slides", deck);
      await put("arc/flip", `${RESIDENT}~slides`, { flips: [{ t: 0, page: 1 }], end: 150_000, src: "auto" });
      expect(await routines.tick()).toEqual([]);
      const launched = startPersonalRecap(runner, RESIDENT, await select(), prefs.prompt);
      await runner.drain();
      const { job, events } = runner.get(RESIDENT, launched.job);
      expect(job.owner).toBe(RESIDENT);
      expect(legacyPrompts.length).toBeGreaterThan(0);
      expect(legacyPrompts.join("")).not.toContain("Preferred opening");
      if (withdrawn) {
        expect(job.state).toBe("stopped");
        expect(job.stopReason).toMatch(/source/i);
        expect((await provider.call("get", { job: job.id }, { asker: RESIDENT, to: CITY })).deliverables).toBeUndefined();
        expect(await routines.tick()).toEqual([]);
        expect(await select()).toBeUndefined();
        return;
      }
      expect(job.state, JSON.stringify([job.error, job.stopReason, events.filter((e) => e.kind === "tool_result")])).toBe("done");
      expect(store.getBotHead(CITY, RESIDENT, "pol")?.homeJobId).toBeUndefined();
      expect(store.getBotHead(CITY, RESIDENT, "pol")?.latestCkptJobId).toBeUndefined();
      expect(JSON.stringify(events)).not.toContain("Private editorial note");
      expect(job.deliverables.map((d) => JSON.parse(d.body).lang)).toEqual(["en", "zh-Hans"]);
      expect(job.deliverables[0]?.blobs?.[0]?.cid).toBe(pic.cid);
      expect(job.deliverables[1]?.blobs?.[0]?.cid).toBe(pic.cid);
      const article = JSON.parse(job.deliverables[0]?.body ?? "{}");
      expect(article.blocks.at(-1)?.text).toMatch(/^https:\/\/city\.example\.org\/archive\/e\/library-[a-z0-9]+$/);
      expect(article.blocks.filter((b: { text?: string }) => b.text?.includes("/archive/e/"))).toHaveLength(1);
      const zhArticle = JSON.parse(job.deliverables[1]?.body ?? "{}");
      expect(zhArticle.blocks.at(-1)?.text).toMatch(/^https:\/\/city\.example\.org\/archive\/e\/library-[a-z0-9]+$/);
      expect(JSON.parse(events.find((e) => e.kind === "routine")?.data ?? "{}").recap).toMatchObject({
        event,
        from: expect.arrayContaining([`${RESIDENT}~take`, `${RESIDENT}~slides`]),
      });
      expect(await routines.tick()).toEqual([]);
      await expect(routines.runNow(RESIDENT, routine.id, CITY)).rejects.toMatchObject({ word: "deny" });
      expect(await select()).toBeUndefined();
      expect(calls).toBe(2);
      const workspace = vm.vmDirs.values().next().value?.workspace;
      if (!workspace) throw new Error("No Pi workspace");
      expect(readFileSync(join(workspace, ".pol", "MEMORY.md"), "utf8")).not.toContain("Private editorial note");
      const packet = JSON.parse(readFileSync(join(workspace, "inputs", "session.json"), "utf8"));
      expect(packet.transcript).toEqual(["[0:01](#1) Today we opened the library.", "[2:00] Will this service be available tomorrow?"]);
      expect(packet.pictures[0].path).toBe("/workspace/inputs/visual-1.jpg");
      expect(readFileSync(join(workspace, "inputs", "visual-1.jpg")).length).toBe(pic.size);
      for (const name of ["event-recap", "editorial-review", "post-distribution"]) {
        const skill = readFileSync(join(workspace, ".pol", "bot-skills", name, "SKILL.md"), "utf8");
        expect(skill).toContain(`name: ${name}\n`);
        expect(skill).toContain("description: ");
      }
      const fetchDrafts = () => provider.call("get", { job: job.id }, { asker: RESIDENT, to: CITY });
      const result = await fetchDrafts();
      expect(result.tainted).toBe(false);
      expect(result.deliverables).toHaveLength(2);
      await put("arc/deck", "slides", { ...deck, private: true });
      expect((await fetchDrafts()).deliverables).toBeUndefined();
    },
    30_000,
  );

  test.each(["queued", "manual"])(
    "Pi rechecks the same public event and replaces only its unverified drafts on changes (%s)",
    async (when) => {
      const resumed = false;
      const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
      const vm = createPiVm(join(dir, "vm"));
      const sandbox = vm.sandbox();
      const store = openStore();
      const config = Config({});
      const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
      const tools = new ToolRegistry(
        createBuiltinTools({ storage, store, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      );
      const start = now();
      const end = start + 60_000;
      const event = `${RESIDENT}~opening`;
      const writeSpeech = async (text: string) => {
        const file = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "", text }] }));
        await put("tape/take", "speech", { event, start, end, title: "Reading", text: { file: file.cid, size: file.size } });
        return file.cid;
      };
      const deck = writeRawBlob(dir, SAMPLE_PNG);
      const scene = writeRawBlob(dir, new Uint8Array([255, 216, 255, 224, 0, 8, 74, 70, 73, 70, 0, 0, 255, 217]));
      await put("ev/event", "opening", { title: "Opening", start, end, place: "Hall", about: "Reading" });
      await writeSpeech("The library opens on Monday.");
      await put("arc/deck", "slides", { event, title: "Library", pages: 1, files: [{ ...deck, type: "image/png" }] });
      advance(70_000);
      const changed = async () => {
        await put("arc/file", "scene", { event, kind: "image", title: "Reading room", file: { ...scene, type: "image/jpeg" } });
        return writeSpeech("The library opens on Tuesday.");
      };
      let calls = 0;
      let latest = "";
      const packets: string[] = [];
      const prompts: string[] = [];
      const { runner, routines, provider, gate } = agentProvider({
        config,
        city: CITY,
        store,
        storage,
        meter,
        tools,
        keys: new KeyState("mock"),
        completer: {
          provider: "Mock",
          model: "editor",
          async chat(req) {
            if (isArticleReview(req.messages[0]?.content)) return acceptedReview;
            const answer = { text: "Prepared for review.", tokens: 100, model: "editor", cut: false };
            if (++calls % 2 === 0) {
              if (calls === 2 && !resumed && when !== "queued") latest = await changed();
              if (calls === 4 && when === "unstable") await writeSpeech("The library opens on Friday.");
              return answer;
            }
            const workspace = vm.vmDirs.values().next().value?.workspace;
            if (!workspace) throw new Error("No Pi workspace");
            const packet = readFileSync(join(workspace, "inputs", "session.json"), "utf8");
            packets.push(packet);
            prompts.push(JSON.stringify(req.messages));
            const day = packet.includes("Tuesday") ? "Tuesday" : "Monday";
            const draft = (lang: "en" | "zh-Hans", blocks: object[]) => ({
              type: "function",
              id: `${lang}-${calls}`,
              function: {
                name: "deliver_draft",
                arguments: JSON.stringify({ kind: "post_article", title: day, body: { lang, blocks } }),
              },
            });
            return {
              ...answer,
              calls: [
                draft("en", [
                  { kind: "paragraph", text: `A new library opens on ${day}.` },
                  { kind: "image", asset: 1, caption: "Library" },
                ]),
                ...(resumed && calls === 1
                  ? []
                  : [
                      draft("zh-Hans", [
                        { kind: "paragraph", text: `新图书馆将在 ${day} 开放。` },
                        { kind: "image", asset: 1, caption: "图书馆" },
                      ]),
                    ]),
              ],
            };
          },
        },
        getSandbox: () => sandbox,
        getPublicGateUrl: vm.getPublicGateUrl,
        is: (who) => who === RESIDENT,
        now,
      });
      vm.attach(gate);
      onTestFinished(async () => {
        routines.dispose();
        runner.dispose();
        await sandbox.dispose?.();
      });
      const ctx = { asker: RESIDENT, to: CITY };
      const ask = `Write both drafts /archive/e/opening-${shortCodeOfId(createHash("sha256").update(event).digest("hex"))}`;
      const manual = when === "manual";
      const startQueued = async () => {
        const before = await nextRecap({
          storage,
          city: CITY,
          now: now(),
          review: !manual,
          manual: true,
          delay: 0,
          since: 0,
          history: [],
          is: (who) => who === RESIDENT,
        });
        if (!before) throw new Error("No event source");
        if (manual) return startPersonalRecap(runner, RESIDENT, before, "Keep the original preference.");
        latest = await changed();
        return runner.start(
          RESIDENT,
          {
            bot: "editor",
            role: "editor",
            profile: "writing",
            ask,
            attachments: [{ name: "session.json", mime: "application/json", text: before.material }, ...before.attachments],
          },
          { kind: "routine", eventPayload: { direct: true, manual: true, recap: before.source } },
        );
      };
      const { job } = await startQueued();
      await runner.drain();
      if (resumed) {
        expect(store.getJob(job)?.state).toBe("stopped");
        expect(store.getJob(job)?.deliverables).toHaveLength(1);
        latest = await changed();
        const text = when === "resume" ? "Continue" : "继续刚刚被中断的两篇稿件。保留时间码。";
        await provider.call("say", { job, text }, ctx);
        await runner.drain();
      }
      const result = await provider.call("get", { job }, ctx);
      expect(packets).toHaveLength(when === "queued" ? 1 : 2);
      expect(packets.at(-1)).toContain("Tuesday");
      expect(packets.at(-1)).toContain("Reading room");
      expect(prompts.at(-1)).not.toContain("Monday");
      if (when === "resume-edit") {
        expect(prompts.at(-1)).toContain("保留时间码");
        expect(prompts.at(-1)).not.toContain("last confirmed progress");
      }
      expect(prompts.at(-1)).toMatch(/changed/i);
      expect(calls).toBe(when === "queued" ? 2 : 4);
      if (when === "unstable") {
        expect(result.state).toBe("stopped");
        expect(result.stopReason).toMatch(/changed/);
        expect(result.deliverables).toBeUndefined();
        return;
      }
      expect(result.state, JSON.stringify([result.error, result.stopReason])).toBe("done");
      expect(result.deliverables).toHaveLength(2);
      const { job: done, events } = runner.get(RESIDENT, job);
      expect(done.deliverables.map((d) => d.title)).toEqual(["Tuesday", "Tuesday"]);
      expect(done.deliverables[0]?.blobs?.[0]?.cid).toBe(scene.cid);
      const source = store.recap(job);
      expect(source).toMatchObject({ event, transcript: latest });
      const triggers = events.filter((e) => e.kind === "routine");
      expect(triggers).toHaveLength(2);
      expect(JSON.parse(triggers.at(-1)?.data ?? "{}").recap).toEqual(source);
      expect(runner.get(RESIDENT, job, triggers[0]?.seq).events.filter((e) => e.kind === "routine")).toEqual(triggers.slice(1));
      if (when !== "queued") await expect(runner.restore(RESIDENT, { job, seq: 1 })).rejects.toThrow(/earlier event materials/);
      if (manual) {
        expect(source?.reviewOnly).toBeUndefined();
        expect(done.ask).toContain(`[Event recap ${source?.id}]`);
        expect(prompts[1]).toContain("Keep the original preference.");
        expect(
          await nextRecap({
            storage,
            city: CITY,
            now: now(),
            manual: true,
            delay: 0,
            since: 0,
            history: store.recapHistory(CITY, RESIDENT),
            is: (who) => who === RESIDENT,
          }),
        ).toBeUndefined();
      } else {
        expect(source?.reviewOnly).toBe(true);
        expect(done.ask).toBe(ask);
        expect(prompts.at(-1)).toContain(ask);
      }
    },
    30_000,
  );

  test.each(["mine", "hide", "drop", "private"])("a %s recording card is excluded from event discovery, drafts and history", async (to) => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 60_000;
    const event = `${RESIDENT}~talk`;
    const title = "A morning session";
    const text = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 1200, text: "Welcome.", sp: "1" }] }));
    const image = writeRawBlob(dir, SAMPLE_PNG);
    await put("ev/event", "talk", { title, start, end, place: "Hall", about: "A talk" });
    await put("tape/take", "first", { event, title, start, end, text: { file: text.cid, size: text.size } });
    await put("arc/deck", "slides", { event, title, files: [{ ...image, type: "image/png" }], pages: 1 });
    advance(121_000);
    const options = {
      city: CITY,
      storage,
      now: now(),
      delay: 0,
      since: 0,
      manual: false,
      history: [],
      is: (who?: string) => who === RESIDENT,
    };
    const previous = await nextRecap(options);
    if (!previous) throw new Error("Expected a public session");
    if (to === "private") await put("arc/item", "tape-first", { kind: "note", title, text: "", private: true });
    else await put("arc/mark", `${RESIDENT}~tape-first`, { to });
    expect(await nextRecap(options)).toBeUndefined();
    expect(await nextRecap({ ...options, manual: true, review: true })).toBeUndefined();
    expect((await eventMaterials(options, {})).items.some((item) => item.ready)).toBe(false);
    expect(await recapStillPublic(options, previous.source)).toBe(false);
    expect(await recapStillPublic(options, previous.source, "delivery")).toBe(false);
    if (to !== "private") {
      await put("arc/mark", `${RESIDENT}~tape-first`, { to: "open" });
      expect(await recapStillPublic(options, previous.source)).toBe(true);
    }
  });

  test("inspects only the matching completed public session and revisits it on changes, without historical charges", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const event = `${RESIDENT}~talk`;
    const title = "A morning session";
    const publicEvent = { title, start, end: start + 60_000, place: "Hall", about: "A talk" };
    const upload = (text: string) => writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 1200, text, sp: "1" }] }));
    const tx = upload("Welcome to the library!");
    const first = { event, start, end: start + 60_000, title, text: { file: tx.cid, size: tx.size } };
    const file = writeRawBlob(dir, SAMPLE_PNG);
    const deck = { title, event, pages: 1, files: [{ ...file, type: "image/png" }] };
    const input = (manual = false, since = start, history: { id: string; state: string }[] = []) =>
      nextRecap({ storage, city: CITY, now: now(), delay: 1, since, manual, history, is: (who) => who === RESIDENT });
    await put("ev/event", "talk", { ...publicEvent, scope: "polis" });
    await put("tape/take", "first", first);
    await put("arc/deck", "slides", deck);
    advance(121_000);
    expect(await input()).toBeUndefined();
    await put("ev/event", "talk", publicEvent);
    expect(await input(false, now() + 60_000)).toBeUndefined();
    const initial = await input();
    if (!initial) throw new Error("Expected a public session");
    const id = initial.source.id;
    expect(await input(false, start, [{ id, state: "failed" }])).toBeUndefined();
    expect((await input(true, start, [{ id, state: "failed" }]))?.attempt).toBe(2);
    expect(await input(true, start, [{ id, state: "done" }])).toBeUndefined();
    await put("tape/take", "other", { ...first, title: "Another recording" });
    expect(await input()).toBeUndefined();
    await put("arc/deck", "slides", { ...deck, take: `${RESIDENT}~first` });
    expect((await input())?.source.id).toBe(id);
    const updated = upload("Welcome to the reading room!");
    await put("tape/take", "first", { ...first, event: "", text: { file: updated.cid, size: updated.size } });
    const changed = await input(false, start, [{ id, state: "done" }]);
    expect(changed?.source.transcript).toBe(updated.cid);
    expect(changed?.source.id).not.toBe(id);
    await put("tape/take", "first", { ...first, event: `${RESIDENT}~unrelated` });
    expect(await input()).toBeUndefined();
    await put("tape/take", "first", first);
    await put("arc/mark", `${RESIDENT}~first`, { to: "hide" });
    expect(await input()).toBeUndefined();
    await put("arc/deck", "other-slides", { ...deck, take: `${RESIDENT}~other` });
    expect((await input())?.source.from[0]).toBe(`${RESIDENT}~other`);
    expect(
      await nextRecap(
        { storage, city: CITY, now: now(), delay: 0, since: 0, manual: true, history: [], is: (who) => who === RESIDENT },
        initial.source,
      ),
    ).toBeUndefined();
  });

  test("new photos reach explicit and active drafts without restarting scheduled recaps or invalidating public history", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 60_000;
    const event = `${RESIDENT}~gallery`;
    const file = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "", text: "An exhibition." }] }));
    const deck = writeRawBlob(dir, SAMPLE_PNG);
    await put("ev/event", "gallery", { title: "Gallery", start, end, place: "Hall", about: "Art" });
    await put("tape/take", "speech", { event, title: "Tour", start, end, text: { file: file.cid, size: file.size } });
    await put("arc/deck", "slides", { event, title: "Works", pages: 1, files: [{ ...deck, type: "image/png" }] });
    const add = async (n: number, hidden = false) => {
      const picture = writeRawBlob(dir, new Uint8Array([...SAMPLE_PNG, n]));
      await put("arc/file", `picture-${n}`, {
        event,
        title: `Work ${n}`,
        kind: "image",
        private: hidden,
        file: { ...picture, type: "image/png" },
      });
    };
    await add(1);
    advance(70_000);
    const opts = () => ({
      storage,
      city: CITY,
      now: now(),
      is: (who: string | undefined) => who === RESIDENT,
      manual: false,
      delay: 0,
      since: start,
      history: [],
    });
    const first = await nextRecap(opts());
    if (!first) throw new Error("Missing first session");
    advance(1_000);
    await add(2);
    const firstHistory = [{ id: first.source.id, state: "done", from: first.source.from }];
    expect(await recapStillPublic(opts(), first.source, "history")).toBe(true);
    expect(await recapStillPublic(opts(), first.source, "delivery")).toBe(false);
    expect(await nextRecap({ ...opts(), history: firstHistory })).toBeUndefined();
    expect((await nextRecap({ ...opts(), history: firstHistory, manual: true, review: true }))?.source.from).toContain(
      `${RESIDENT}~picture-2`,
    );
    for (let n = 3; n <= 36; n++) await add(n);
    const old = await nextRecap(opts());
    if (!old) throw new Error("No gallery session");
    await add(37);
    await add(99, true);
    const history = [{ id: old.source.id, state: "done" }];
    expect(await nextRecap({ ...opts(), history })).toBeUndefined();
    const selection = (await eventMaterials(opts(), { missingOnly: true })).items[0]?.session;
    const explicit = await nextRecap({ ...opts(), manual: true, review: true, selection });
    const live = await nextRecap(opts(), old.source);
    if (!explicit || !live) throw new Error("No refreshed session");
    expect(explicit.source.id).not.toBe(old.source.id);
    expect(explicit.source.id).toBe(live.source.id);
    expect(live.source.from).toContain(`${RESIDENT}~picture-37`);
    expect(live.source.from).not.toContain(`${RESIDENT}~picture-1`);
    expect(live.source.from).not.toContain(`${RESIDENT}~picture-99`);
    expect(live.source.pictures).toHaveLength(37);
    expect(await recapStillPublic(opts(), old.source, "delivery")).toBe(false);
    expect(await recapStillPublic(opts(), live.source, "delivery")).toBe(true);
    await add(38);
    expect(await recapStillPublic(opts(), old.source)).toBe(true);
    expect(await recapStillPublic(opts(), live.source)).toBe(true);
    expect(await recapStillPublic(opts(), explicit.source)).toBe(true);
    expect(await recapStillPublic(opts(), live.source, "delivery")).toBe(false);
    await put("arc/mark", `${RESIDENT}~picture-37`, { to: "hide" });
    expect(await recapStillPublic(opts(), live.source)).toBe(false);
    expect(await recapStillPublic(opts(), old.source)).toBe(true);
  });

  test("removed paused city routines cannot be resumed and do not change public deck scope", async () => {
    const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
    const store = openStore();
    const config = Config({});
    const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
    const is = (who: string | undefined) => who === RESIDENT;
    const getSandbox = () => undefined;
    const tools = new ToolRegistry(createBuiltinTools({ storage, store, getSandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }));
    const settings = { owner: CITY, bot: "pol", prompt: "Write in English.", name: "Talks", schedule: "after-event:30" };
    const initial = store.saveRoutine({
      ...settings,
      city: CITY,
      asker: RESIDENT,
      role: "editor",
      triggerKind: "schedule",
      enabled: false,
      now: now(),
    });
    const { runner, routines } = agentProvider({
      city: CITY,
      config,
      store,
      storage,
      meter,
      tools,
      keys: new KeyState("mock"),
      is,
      now,
      getSandbox,
      getPublicGateUrl: () => undefined,
      completer: {
        provider: "Mock",
        model: "editor",
        chat: async () => {
          throw new Error("No backfill requested");
        },
      },
    });
    onTestFinished(() => runner.dispose());
    const id = initial.id;
    const start = now();
    const event = `${RESIDENT}~break`;
    const title = "A talk";
    const end = start + 60_000;
    const tx = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 1200, text: "The doors open.", sp: "1" }] }));
    const slide = writeRawBlob(dir, SAMPLE_PNG);
    await put("ev/event", "break", { title, start, end, place: "Hall", about: title });
    await put("tape/take", "talk", { event, title, start, end, text: { file: tx.cid, size: tx.size } });
    await put("arc/deck", "slides", { event, title, pages: 1, files: [{ ...slide, type: "image/png" }] });
    advance(45 * 60_000);
    const input = await nextRecap({ storage, city: CITY, now: now(), delay: 30, since: initial.createdAt, manual: false, history: [], is });
    expect(input?.source.event).toBe(event);
    const pausedAt = now();
    expect(() => routines.save(RESIDENT, { ...settings, id, enabled: true })).toThrow();
    expect(await routines.tick()).toEqual([]);
    advance(10_000);
    expect(() => routines.save(RESIDENT, { ...settings, id, schedule: "after-event:60" })).toThrow();
    advance(20 * 60_000);
    expect(await routines.tick()).toEqual([]);
    expect(store.getRoutine(CITY, id)).toBeUndefined();
    expect(store.excludesEventDecks(CITY)).toBe(false);
    expect(store.recapHistory(CITY)).toEqual([]);
    const current = { storage, city: CITY, delay: 60, since: pausedAt, history: [], is };
    expect((await nextRecap({ ...current, now: now(), manual: true }))?.source.event).toBe(event);
    const update = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 1400, text: "The doors open at noon.", sp: "1" }] }));
    await put("tape/take", "talk", { event, title, start, end, text: { file: update.cid, size: update.size } });
    expect((await nextRecap({ ...current, now: now(), manual: false }))?.source.transcript).toBe(update.cid);
  });

  test("finds the remaining session across event files, checks existing prose and reads only uncovered audio", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance, citySigner } = await signedCity();
    const start = now();
    const speech = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 60_000, sp: "", text: "First section" }] }));
    const audio = writeRawBlob(dir, SAMPLE_M4A),
      tail = writeRawBlob(dir, new Uint8Array([...SAMPLE_M4A, 1]));
    const pic = writeRawBlob(dir, SAMPLE_PNG);
    const event = (key: string) => `${RESIDENT}~${key}`;
    for (const key of ["missing", "covered"]) {
      await put("ev/event", key, { title: key, start, end: start + 180_000, place: "Hall", about: key });
      await put("tape/take", `t${key}`, {
        event: event(key),
        title: key,
        start,
        end: start + 180_000,
        text: { file: speech.cid, size: speech.size },
        parts: [audio, tail].map((part, n) => ({
          n,
          t0: n * 60_000,
          dur: n ? 120_000 : 60_000,
          file: part.cid,
          size: part.size,
          mime: "audio/mp4",
          lv: "12",
        })),
      });
      const deck = { event: event(key), title: key, pages: 1, files: [{ ...pic, type: "image/png" }] };
      if (key === "covered") await citySigner.putRecord("arc/deck", "dcovered", deck);
      else await put("arc/deck", "dmissing", deck);
    }
    const existing = writeRawBlob(
      dir,
      utf8(
        JSON.stringify({
          lang: "en",
          sections: [{ t: 0, slide: 1, title: "Welcome", paragraphs: [{ t: 0, text: "A published account." }] }],
        }),
      ),
    );
    await put("arc/article", "existing", { deck: `${CITY}~dcovered`, lang: "", file: existing.cid, size: existing.size });
    advance(200_000);
    const opts = {
      city: CITY,
      storage,
      now: now(),
      manual: true,
      since: 0,
      delay: 0,
      history: [],
      is: (who: string | undefined) => who === RESIDENT,
    };
    const page = await eventMaterials(opts, { missingOnly: true });
    expect(page.items.map((row) => row.title)).toEqual(["missing"]);
    const channel = createHash("sha256").update(event("missing")).digest("hex").slice(0, 10);
    expect(page.items[0]?.path).toBe(`/archive/e/missing-${channel}`);
    expect((await eventMaterials(opts, { slug: `different-title-${channel}` })).items).toEqual(page.items);
    expect((await eventMaterials(opts, { slug: "unknown-0000000000" })).total).toBe(0);
    const chosen = await nextRecap({ ...opts, selection: page.items[0]?.session });
    expect(chosen?.source.event).toBe(event("missing"));
    expect(chosen?.source.parts?.map((part) => part.offset)).toEqual([60_000]);
    expect(chosen?.source.transcript).toBe(speech.cid);
    expect(chosen?.source.audio).toBe(tail.cid);
    expect(JSON.parse(chosen?.material ?? "{}").transcript).toBeUndefined();
    if (!chosen) throw Error("Missing selected pair");
    for (const cid of [pic.cid, tail.cid]) {
      const file = join(dir, "blobs", toHex(Cid.parse(cid).digest.subarray(0, 1)), cid);
      renameSync(file, `${file}.paused`);
      try {
        expect((await eventMaterials(opts, { missingOnly: true })).items).toHaveLength(0);
        expect((await eventMaterials(opts, { slug: channel })).items[0]?.ready).toBe(false);
      } finally {
        renameSync(`${file}.paused`, file);
      }
    }
    expect(await recapStillPublic(opts, chosen.source, "delivery")).toBe(true);
    await put("arc/article", "published", { deck: event("dmissing"), lang: "", file: existing.cid, size: existing.size });
    expect(await recapStillPublic({ ...opts, now: now() }, chosen.source, "delivery")).toBe(false);
    expect(await recapStillPublic({ ...opts, now: now() }, chosen.source)).toBe(true);
    await put("arc/mark", event("tmissing"), { to: "hide" });
    expect(await recapStillPublic({ ...opts, now: now() }, chosen.source)).toBe(false);
    expect((await eventMaterials({ ...opts, now: now() }, { missingOnly: true })).items).toHaveLength(0);
  });

  test("a damaged cue selects only its recording part and never supplies the broken text to the writer", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 90_000;
    const event = `${RESIDENT}~talk`;
    const text = writeRawBlob(
      dir,
      transcriptBytes({
        segs: ["Opening", "Broken cue", "Ending"].map((text, n) => ({ t: n * 30_000, d: n === 1 ? 0 : 30_000, sp: "", text })),
      }),
    );
    const parts = [0, 1, 2].map((n) => {
      const audio = writeRawBlob(dir, new Uint8Array([...SAMPLE_M4A, n]));
      return { n, t0: n * 30_000, dur: 30_000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" };
    });
    await put("ev/event", "talk", { title: "Talk", start, end, place: "Hall", about: "Reading" });
    await put("tape/take", "speech", { event, start, end, title: "Talk", text: { file: text.cid, size: text.size }, parts });
    await put("arc/deck", "slides", { event, title: "Slides", pages: 1, files: [{ ...writeRawBlob(dir, SAMPLE_PNG), type: "image/png" }] });
    advance(120_000);
    const opts = {
      city: CITY,
      storage,
      now: now(),
      delay: 0,
      since: 0,
      manual: true,
      history: [],
      is: (who: string | undefined) => who === RESIDENT,
    };
    const input = await nextRecap(opts);
    expect(input?.source.parts).toEqual([{ cid: parts[1]?.file, offset: 30_000, mime: "audio/mp4" }]);
    expect(input?.source.audio).toBe(parts[1]?.file);
    expect(input?.source.transcript).toBe(text.cid);
    expect(input?.material).not.toContain("Broken cue");
    expect(JSON.parse(input?.material ?? "{}")).toMatchObject({ repair: true });
  });

  test.each([60_000, 180_000])("recap freshness includes audio already transcribed through %i ms", async (covered) => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 180_000;
    const event = `${RESIDENT}~talk`;
    const audio = (n: number) => writeRawBlob(dir, new Uint8Array([...SAMPLE_M4A, n]));
    const first = audio(1);
    const middle = audio(2);
    const tail = audio(3);
    const tx = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: covered, sp: "", text: "Opening remarks." }] }));
    const slide = writeRawBlob(dir, SAMPLE_PNG);
    const record = (opening: typeof first, split = 30_000) => {
      const part = (file: typeof first, n: number, t0: number, dur: number) => ({
        n,
        t0,
        dur,
        file: file.cid,
        size: file.size,
        mime: "audio/mp4",
        lv: "12",
      });
      return put("tape/take", "speech", {
        event,
        start,
        end,
        title: "Talk",
        text: { file: tx.cid, size: tx.size },
        parts: [part(tail, 2, 60_000, 120_000), part(opening, 0, 0, split), part(middle, 1, split, 60_000 - split)],
      });
    };
    await put("ev/event", "talk", { title: "Talk", start, end, place: "Hall", about: "Reading" });
    await put("arc/deck", "slides", { event, title: "Slides", pages: 1, files: [{ ...slide, type: "image/png" }] });
    await record(first);
    advance(200_000);
    const opts = () => ({
      city: CITY,
      storage,
      now: now(),
      delay: 0,
      since: 0,
      manual: false,
      history: [],
      is: (who: string | undefined) => who === RESIDENT,
    });
    const input = await nextRecap(opts());
    if (!input) throw new Error("Missing initial recording");
    const { source } = input;
    expect(await recapStillPublic(opts(), source, "delivery")).toBe(true);
    expect(await recapStillPublic(opts(), { ...source, recordingParts: [] }, "delivery")).toBe(false);
    const legacyId = createHash("sha256")
      .update(
        JSON.stringify([
          CITY,
          event,
          source.from[0],
          tx.cid,
          ...(source.parts ? [source.parts, 180_000] : []),
          source.from[1],
          [slide.cid],
          [],
        ]),
      )
      .digest("hex")
      .slice(0, 32);
    const legacy = { id: legacyId, event, from: source.from, pictures: source.pictures, transcript: tx.cid };
    expect(await recapStillPublic(opts(), legacy)).toBe(true);
    expect(await recapStillPublic(opts(), legacy, "delivery")).toBe(false);
    expect(await nextRecap({ ...opts(), history: [{ id: legacyId, from: source.from, state: "done" }] })).toBeUndefined();
    const history = [{ id: source.id, state: "done", from: source.from }];
    expect(await nextRecap({ ...opts(), history })).toBeUndefined();
    await record(audio(4));
    expect(await recapStillPublic(opts(), source, "delivery")).toBe(false);
    expect(await recapStillPublic(opts(), source)).toBe(false);
    const changed = await nextRecap({ ...opts(), history });
    expect(changed?.source.id).toBeDefined();
    expect(changed?.source.id).not.toBe(source.id);
    expect((await eventMaterials(opts())).items[0]?.session).toBe(changed?.source.id);
    await record(first, 29_000);
    expect(await recapStillPublic(opts(), source, "delivery")).toBe(false);
    await record(first);
    expect(await recapStillPublic(opts(), source)).toBe(true);
    expect(recapSource(JSON.stringify({ recap: source }))?.recordingParts).toEqual([
      { cid: first.cid, offset: 0 },
      { cid: middle.cid, offset: 30_000 },
      { cid: tail.cid, offset: 60_000 },
    ]);
    expect(source.parts?.map((p) => p.cid) ?? []).toEqual(covered === 60_000 ? [tail.cid] : []);
    expect(input.material).not.toContain(first.cid);
    expect(input.material).not.toContain(middle.cid);
    expect(input.attachments.some((a) => a.cid === first.cid || a.cid === middle.cid)).toBe(false);
  });

  test("recognizes a presentation link without fetching it during discovery", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now(),
      event = `${RESIDENT}~public-talk`;
    const text = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 60_000, sp: "", text: "An open discussion." }] }));
    await put("ev/event", "public-talk", { title: "Talk", start, end: start + 60_000, place: "Hall", about: "Public slides" });
    await put("tape/take", "recording", {
      event,
      title: "Main talk",
      start,
      end: start + 60_000,
      text: { file: text.cid, size: text.size },
    });
    const item = { event, title: "Public slides", kind: "link", url: "https://docs.google.com/presentation/d/fixture/edit?utm=test" };
    await put("arc/item", "slides", item);
    advance(80_000);
    const opts = {
      city: CITY,
      storage,
      now: now(),
      manual: true,
      review: true,
      since: 0,
      delay: 0,
      history: [],
      is: (did: string | undefined) => did === RESIDENT,
      keepBlob: (b: Uint8Array) => writeRawBlob(dir, b),
    };
    const page = await eventMaterials(opts);
    const session = page.items[0]?.session;
    expect(page.items[0]).toMatchObject({ ready: false, status: "check_access", links: ["google-slides"] });
    expect(session).toBeTruthy();
    const unconfirmed = await eventMaterials(opts, { missingOnly: true });
    expect(unconfirmed.total).toBe(0);
    expect(unconfirmed.items).toHaveLength(0);
    expect(unconfirmed.accessChecks).toMatchObject([{ status: "check_access", ready: false, session }]);
    expect(await nextRecap({ ...opts, selection: session })).toBeUndefined();
    await put("arc/item", "slides", { ...item, private: true });
    expect((await eventMaterials({ ...opts, now: now() })).items[0]?.session).toBeUndefined();
  });

  test("all unconfirmed decks are reachable without counting them as ready or fetching them", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 60_000;
    const text = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 60_000, sp: "", text: "A public talk." }] }));
    for (let n = 0; n < 13; n++) {
      const id = `talk-${n}`;
      const event = `${RESIDENT}~${id}`;
      await put("ev/event", id, { title: id, start, end, place: "Hall", about: "Public slides" });
      await put("tape/take", id, { event, title: id, start, end, text: { file: text.cid, size: text.size } });
      await put("arc/item", id, { event, title: id, kind: "link", url: `https://docs.google.com/presentation/d/${id}/edit` });
    }
    advance(80_000);
    const opts = { city: CITY, storage, now: now(), is: (did: string | undefined) => did === RESIDENT };
    const first = await eventMaterials(opts, { missingOnly: true });
    expect(first).toMatchObject({ items: [], total: 0, accessCheckCount: 13 });
    expect(first.accessChecks).toHaveLength(12);
    if (!first.nextCursor) throw new Error("Expected a second page of unconfirmed presentations.");
    const last = await eventMaterials(opts, { missingOnly: true, cursor: first.nextCursor });
    expect(last).toMatchObject({ items: [], total: 0, accessCheckCount: 13 });
    expect(last.accessChecks).toHaveLength(1);
    expect(last.nextCursor).toBeUndefined();
    const rows = [...(first.accessChecks ?? []), ...(last.accessChecks ?? [])];
    expect(new Set(rows.map((item) => item.path)).size).toBe(13);
    expect(rows.every((item) => item.status === "check_access" && !item.ready)).toBe(true);
    await expect(eventMaterials(opts, { missingOnly: false, cursor: first.nextCursor })).rejects.toThrow(/changed/);
  });

  test("a damaged deck cannot starve a valid session or spend a model turn", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const transcript = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 1000, sp: "", text: "A public talk." }] }));
    const photo = writeRawBlob(dir, SAMPLE_PNG);
    for (const [key, end] of [
      ["good", start + 30_000],
      ["broken", start + 60_000],
    ] as const) {
      const event = `${RESIDENT}~${key}`;
      await put("ev/event", key, { title: key, start, end, place: "Hall", about: "A public talk" });
      await put("tape/take", `take-${key}`, { event, start, end, title: key, text: { file: transcript.cid, size: transcript.size } });
      await put("arc/deck", `slides-${key}`, {
        title: key,
        event,
        pages: 1,
        files: [{ ...photo, type: key === "good" ? "image/png" : "application/pdf" }],
      });
    }
    advance(120_000);
    const next = await nextRecap({
      storage,
      city: CITY,
      now: now(),
      delay: 0,
      since: start,
      manual: false,
      history: [],
      is: (who) => who === RESIDENT,
      keepBlob: (bytes) => writeRawBlob(dir, bytes),
    });
    expect(next?.source.event).toBe(`${RESIDENT}~good`);
  });

  test.each(["tape", "replacement audio"])(
    "a personal writer processes a raw recording with a real %s attachment, caches speech once and registers both drafts",
    async (format) => {
      const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
      const vm = createPiVm(join(dir, "pi-vm"));
      const sandbox = vm.sandbox();
      const store = openStore();
      const config = Config({});
      const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
      const audio = writeRawBlob(dir, SAMPLE_M4A);
      const split = format === "tape";
      const replacing = format === "replacement audio";
      const tail = writeRawBlob(dir, new Uint8Array([...SAMPLE_M4A, 1]));
      const slide1 = writeRawBlob(dir, SAMPLE_PNG);
      const slide2 = writeRawBlob(dir, new Uint8Array([255, 216, 255, 224, 0, 8, 74, 70, 73, 70, 0, 0, 255, 217]));
      const photo = writeRawBlob(dir, SAMPLE_PNG);
      const keepBlob = (bytes: Uint8Array) => writeRawBlob(dir, bytes);
      let speechCalls = 0;
      let reviews = 0;
      let calls = 0;
      const transcribeAudio = async () => {
        speechCalls++;
        if (split)
          return {
            model: "offline",
            segments: [
              {
                index: 0,
                startMs: speechCalls === 1 ? 1000 : 0,
                endMs: 3000,
                timeLabel: "0:01",
                text: speechCalls === 1 ? "The proposal starts with a new approach." : "How does it scale?",
              },
            ],
          };
        return {
          model: "offline",
          segments: [
            { index: 0, startMs: 1000, endMs: 3900, timeLabel: "0:01", text: "The proposal starts with a new approach." },
            {
              index: 1,
              startMs: 60000,
              endMs: 63000,
              timeLabel: "1:00",
              text: speechCalls === 1 ? "How does it scale?" : "What about latency?",
            },
          ],
        };
      };
      const tools = new ToolRegistry(
        createBuiltinTools({
          storage,
          store,
          keepBlob,
          transcribeAudio,
          getSandbox: () => sandbox,
          sandboxTimeoutMs: config.sandboxTimeoutMs,
        }),
      );
      const { runner, routines, gate } = agentProvider({
        config,
        city: CITY,
        store,
        storage,
        meter,
        tools,
        keepBlob,
        transcribeAudio,
        keys: new KeyState("mock"),
        completer: {
          provider: "Mock",
          model: "editor",
          async chat(req) {
            if (isArticleReview(req.messages[0]?.content)) {
              reviews++;
              expect(JSON.stringify(req.messages)).toContain("The proposal starts with a new approach.");
              return acceptedReview;
            }
            if (!calls) expect(speechCalls).toBe(split ? 2 : 1);
            expect(req.slot).toBe("writing");
            calls++;
            const answer = { text: "Prepared for review.", tokens: 100, model: "editor", cut: false };
            const run = (name: string, id: string, input: object) => ({
              type: "function",
              id,
              function: { name, arguments: JSON.stringify(input) },
            });
            if (replacing && calls === 4)
              await put("arc/file", "talk", {
                kind: "audio",
                title: "Talk",
                event,
                file: { ...tail, type: "audio/mp4", name: "talk.m4a" },
              });
            if (calls <= 2 || calls === 5)
              return {
                ...answer,
                calls: [run("transcribe_audio", `audio-${calls}`, { cid: calls === 5 ? tail.cid : audio.cid, mime: "audio/mp4" })],
              };
            if (calls !== 3 && calls !== 6) return answer;
            const draft = (lang: "en" | "zh-Hans", title: string, blocks: object[]) =>
              run("deliver_draft", lang, { kind: "post_article", title, body: { lang, title, lead: "A new approach.", blocks } });
            return {
              ...answer,
              calls: [
                draft("en", "The approach", [
                  { kind: "paragraph", text: "The speaker introduced an approach to scaling.", timeLabel: "0:01" },
                  { kind: "image", asset: 1, caption: "The venue" },
                  { kind: "image", asset: 2, caption: "The opening slide" },
                ]),
                draft("zh-Hans", "扩展方案详解", [
                  { kind: "paragraph", text: "讲者介绍了一种面向扩展的新方法。", timeLabel: "0:01" },
                  { kind: "image", asset: 1, caption: "活动现场" },
                  { kind: "image", asset: 2, caption: "开场幻灯片" },
                ]),
              ],
            };
          },
        },
        getSandbox: () => sandbox,
        getPublicGateUrl: vm.getPublicGateUrl,
        is: (who) => who === RESIDENT,
        now,
      });
      vm.attach(gate);
      onTestFinished(async () => {
        routines.dispose();
        runner.dispose();
        await sandbox.dispose?.();
      });
      const select = () =>
        nextRecap({
          storage,
          city: CITY,
          now: now(),
          keepBlob,
          manual: true,
          delay: 0,
          since: 0,
          history: store.recapHistory(CITY, RESIDENT),
          is: (who) => who === RESIDENT,
        });
      const event = `${RESIDENT}~example`;
      const start = now();
      await put("ev/event", "example", { title: "A presentation", start, end: start + 90_000, place: "Hall", about: "Talk" });
      if (split) {
        await put("tape/take", "talk", {
          event,
          title: "Talk",
          start,
          end: start + 90_000,
          parts: [tail, audio].map((part, i) => ({
            n: 1 - i,
            t0: i === 1 ? 0 : 60_000,
            dur: i === 1 ? 60_000 : 30_000,
            file: part.cid,
            size: part.size,
            mime: "audio/mp4",
            lv: "12",
          })),
        });
      } else
        await put("arc/file", "talk", { kind: "audio", title: "Talk", event, file: { ...audio, type: "audio/mp4", name: "talk.m4a" } });
      await put("arc/file", "photo", {
        kind: "image",
        title: "The venue",
        event,
        file: { ...photo, type: "image/png", name: "venue.png" },
      });
      await put("arc/deck", "deck", {
        title: "Slides",
        event,
        pages: 2,
        files: [
          { ...slide1, type: "image/png" },
          { ...slide2, type: "image/jpeg" },
        ],
      });
      expect(await select()).toBeUndefined();
      advance(91_000);
      const started = startPersonalRecap(runner, RESIDENT, await select(), "Summarize.");
      await runner.drain();
      const { job, events } = runner.get(RESIDENT, started.job);
      expect(job.state, JSON.stringify([job.error, job.stopReason, events.filter((e) => e.kind === "tool_result")]).slice(0, 1100)).toBe(
        "done",
      );
      expect(speechCalls).toBe(split || replacing ? 2 : 1);
      expect(store.recap(job.id)?.recordingParts).toEqual(
        split
          ? [
              { cid: audio.cid, offset: 0 },
              { cid: tail.cid, offset: 60_000 },
            ]
          : [{ cid: replacing ? tail.cid : audio.cid, offset: 0 }],
      );
      expect(job.deliverables).toHaveLength(2);
      expect(job.deliverables[0]?.blobs?.map((b) => b.mime)).toEqual(["image/png", "image/jpeg"]);
      const enBody = JSON.parse(job.deliverables[0]?.body ?? "{}");
      expect(enBody.lang).toBe("en");
      expect(enBody.captions?.map((c: { text: string }) => c.text)).toEqual([
        "The proposal starts with a new approach.",
        replacing ? "What about latency?" : "How does it scale?",
      ]);
      const zhDraft = job.deliverables[1];
      expect(zhDraft?.blobs?.map((b) => b.mime)).toEqual(["image/png", "image/jpeg"]);
      expect(JSON.parse(zhDraft?.body ?? "{}").lang).toBe("zh-Hans");
      const workspace = vm.vmDirs.values().next().value?.workspace;
      if (!workspace) throw new Error("No workspace");
      const packet = JSON.parse(readFileSync(join(workspace, "inputs", "session.json"), "utf8"));
      expect(packet.pictures).toHaveLength(2);
      expect(readFileSync(join(workspace, "inputs", "recording.txt"), "utf8")).toContain(
        replacing ? "What about latency?" : "How does it scale?",
      );
      expect(await select()).toBeUndefined();
      expect(calls).toBe(replacing ? 7 : 4);
      expect(reviews).toBe(replacing ? 4 : 2);
      expect(job.tokensUsed).toBeGreaterThanOrEqual(100 * calls + 17 * reviews);
    },
    30_000,
  );

  test("repairs structural bounds, verifies against transcript, translates bilingually, signs arc/article as city, and skips private or completed decks", async () => {
    const { dir, CITY, RESIDENT, storage, openStore, citySigner, now, put } = await signedCity();
    const nowMs = now();
    const txBytes = transcriptBytes({
      segs: [
        { t: 5_000, d: 4_000, sp: "0", text: "Testing one two, can everyone in the back hear the microphone?" },
        { t: 60_000, d: 15_000, sp: "0", text: "Chronic stress quietly erodes sleep and exercise benefits over years." },
        { t: 180_000, d: 20_000, sp: "0", text: "Heart-focused slow breathing calms the vagus nerve in two minutes." },
      ],
    });
    const txBlob = writeRawBlob(dir, txBytes);
    const slide1Blob = writeRawBlob(dir, utf8("slide-1-jpeg"));
    const slide2Blob = writeRawBlob(dir, utf8("slide-2-jpeg"));

    await put("tape/take", "take-1", {
      event: "",
      title: "Calm Nervous System",
      start: nowMs,
      end: nowMs + 600_000,
      parts: [],
      text: {
        file: txBlob.cid,
        size: txBlob.size,
        blob: { $type: "blob", ref: Cid.parse(txBlob.cid), mime: "application/json", size: txBlob.size },
      },
    });

    await put("arc/deck", "deck-public", {
      title: "Calm Nervous System",
      pages: 2,
      files: [
        { cid: slide1Blob.cid, type: "image/jpeg", size: slide1Blob.size, name: "s1.jpg" },
        { cid: slide2Blob.cid, type: "image/jpeg", size: slide2Blob.size, name: "s2.jpg" },
      ],
      take: `${RESIDENT}~take-1`,
    });

    await put("arc/flip", `${RESIDENT}~deck-public`, {
      flips: [
        { t: 60_000, page: 1 },
        { t: 180_000, page: 2 },
      ],
      end: 600_000,
      src: "auto",
    });

    await put("arc/deck", "deck-private", {
      title: "Private Notes Deck",
      pages: 2,
      files: [{ cid: slide1Blob.cid, type: "image/jpeg", size: slide1Blob.size, name: "s1.jpg" }],
      take: `${RESIDENT}~take-1`,
      private: true,
    });

    const legacyBlob = writeRawBlob(
      dir,
      utf8(JSON.stringify({ lang: "", sections: [{ slide: 1, t: 60_000, paragraphs: [{ t: 60_000, text: "Old verbatim dump." }] }] })),
    );
    await put("arc/article", "legacy-orig", {
      deck: `${RESIDENT}~deck-public`,
      lang: "",
      file: legacyBlob.cid,
      size: legacyBlob.size,
    });

    const calls: ManuscriptModelMessage[][] = [];
    const writer = new ManuscriptWriterScheduler({
      city: CITY,
      store: openStore(),
      storage,
      citySigner,
      keepBlob: (bytes) => writeRawBlob(dir, bytes),
      hasModelBackend: () => true,
      is: (asker, who) => who === "anyone" || asker === RESIDENT,
      now,
      callModel: async (messages) => {
        calls.push([...messages]);
        const sys = messages[0]?.content ?? "";
        const lastUser = messages.at(-1)?.content ?? "";

        if (lastUser.includes("Fix every validation issue below")) {
          return {
            cut: false,
            tokens: 120,
            text: [
              "# Calm the Nervous System Before Stacking Habits",
              "",
              "Chronic stress undermines sleep and exercise unless the nervous system settles first.",
              "",
              "## How Stress Erodes Habits @01:00 #1",
              "",
              "[01:00] **Unchecked daily stress acts like a stuck accelerator.** Years of elevated stress blunt recovery.",
              "",
              "![How chronic stress blunts recovery](slide:1)",
              "",
              "## Two-Minute Vagus Reset @03:00 #2",
              "",
              "1. [03:00] Focus attention on the chest and slow breathing.",
              "",
              "*For general wellness discussion only, not medical advice.*",
            ].join("\n"),
          };
        }

        if (sys.includes("Translate the approved manuscript Markdown")) {
          return {
            cut: false,
            tokens: 140,
            text: [
              "# 先稳住神经系统，好习惯才起作用",
              "",
              "如果不先让神经系统平静下来，长期压力会在背后抵消睡眠与运动的效果。",
              "",
              "## 压力如何消耗恢复力 @01:00 #1",
              "",
              "[01:00] **长期不处理的日常压力就像踩死油门。** 多年的紧绷会削弱身体恢复。",
              "",
              "![长期压力如何削弱身体恢复](slide:1)",
              "",
              "## 两分钟迷走神经放松 @03:00 #2",
              "",
              "1. [03:00] 把注意力放在胸口并放慢呼吸。",
              "",
              "*仅供健康交流参考，不构成医疗建议。*",
            ].join("\n"),
          };
        }

        if (sys.includes("fact-checking copy editor")) {
          return {
            cut: false,
            tokens: 110,
            text: [
              "# Calm the Nervous System Before Stacking Habits",
              "",
              "Chronic stress undermines sleep and exercise unless the nervous system settles first.",
              "",
              "## How Stress Erodes Habits @01:00 #1",
              "",
              "[01:00] **Unchecked daily stress acts like a stuck accelerator.** According to the speaker, persistent stress blunts recovery.",
              "",
              "![How chronic stress blunts recovery](slide:1)",
              "",
              "## Two-Minute Vagus Reset @03:00 #2",
              "",
              "1. [03:00] Focus attention on the chest and slow breathing for two minutes.",
              "",
              "*For general wellness discussion only, not medical advice.*",
            ].join("\n"),
          };
        }

        return {
          cut: false,
          tokens: 100,
          text: [
            "# Out of Bounds First Draft",
            "",
            "Lead paragraph.",
            "",
            "## Bad Slide Number @01:00 #99",
            "",
            "[01:00] Draft pointing to slide 99 on a 2-slide deck.",
          ].join("\n"),
        };
      },
    });

    const firstCount = await writer.runOnce();
    expect(firstCount).toBe(1);
    expect(calls).toHaveLength(4);
    for (const messages of calls) {
      const prompt = messages[0]?.content;
      expect(prompt).not.toMatch(/first-person voice|core question and speaker|audience Q&A at the end/i);
    }
    expect(calls[0]?.[0]?.content).toContain("reasoning");
    expect(calls[0]?.[0]?.content).toContain("Never name audience members");

    const cityStore = storage.existing(CITY);
    const cityArticles = cityStore?.select({ type: "arc/article", to: CITY }) ?? [];
    expect(cityArticles).toHaveLength(2);

    const byLang = new Map<string, ValueMap>();
    for (const row of cityArticles) {
      if (!row.header.body) continue;
      const rawBody = cityStore?.getBody(row.header.body);
      if (!rawBody) continue;
      const body = decode(rawBody) as ValueMap;
      expect(body.deck).toBe(`${RESIDENT}~deck-public`);
      byLang.set(String(body.lang), body);
    }

    expect([...byLang.keys()].sort()).toEqual(["en", "zh-Hans"]);

    const origCid = Cid.parse(String(byLang.get("en")?.file));
    const zhCid = Cid.parse(String(byLang.get("zh-Hans")?.file));
    const origJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(origCid.digest.subarray(0, 1)), origCid.toString()))),
      ),
    );
    const zhJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(zhCid.digest.subarray(0, 1)), zhCid.toString()))),
      ),
    );
    const parsedOrig = cleanManuscript(JSON.parse(origJson ?? "{}"), 2);
    const parsedZh = cleanManuscript(JSON.parse(zhJson ?? "{}"), 2);
    expect(parsedOrig && isManuscript(parsedOrig)).toBe(true);
    expect(parsedZh && isManuscript(parsedZh)).toBe(true);
    expect(parsedOrig?.title).toBe("Calm the Nervous System Before Stacking Habits");
    expect(parsedZh?.title).toBe("先稳住神经系统，好习惯才起作用");

    const secondCount = await writer.runOnce();
    expect(secondCount).toBe(0);
    expect(calls).toHaveLength(4);

    writer.dispose();
  });

  async function lectureFixture() {
    const city = await signedCity();
    const { dir, CITY, RESIDENT, storage, citySigner, now, put } = city;
    const nowMs = now();
    const initialTranscript = {
      segs: [
        {
          t: 30_000,
          d: 10_000,
          sp: "0",
          text: "In the first part I want to walk through how chronic stress raises cortisol and inflammation.",
        },
        {
          t: 180_000,
          d: 10_000,
          sp: "0",
          text: "In the second part let us practice heart-focused rhythmic breathing and measure vagal recovery.",
        },
        { t: 360_000, d: 10_000, sp: "0", text: "In the third part we pair morning anchors with evening gratitude before sleep." },
      ],
    };

    const s1 = writeRawBlob(dir, utf8("s1"));
    const s2 = writeRawBlob(dir, utf8("s2"));
    const s3 = writeRawBlob(dir, utf8("s3"));

    const setTranscript = async (segs: typeof initialTranscript.segs) => {
      const txBlob = writeRawBlob(dir, transcriptBytes({ segs }));
      return put("tape/take", "take-long", {
        event: "",
        title: "Long Lecture",
        start: nowMs,
        end: nowMs + 600_000,
        parts: [],
        text: {
          file: txBlob.cid,
          size: txBlob.size,
          blob: { $type: "blob", ref: Cid.parse(txBlob.cid), mime: "application/json", size: txBlob.size },
        },
      });
    };
    await setTranscript(initialTranscript.segs);

    await put("arc/deck", "deck-long", {
      title: "Long Lecture",
      pages: 3,
      files: [
        { cid: s1.cid, type: "image/jpeg", size: s1.size, name: "s1.jpg" },
        { cid: s2.cid, type: "image/jpeg", size: s2.size, name: "s2.jpg" },
        { cid: s3.cid, type: "image/jpeg", size: s3.size, name: "s3.jpg" },
      ],
      take: `${RESIDENT}~take-long`,
    });

    await put("arc/flip", `${RESIDENT}~deck-long`, {
      flips: [
        { t: 30_000, page: 1 },
        { t: 180_000, page: 2 },
        { t: 360_000, page: 3 },
      ],
      end: 600_000,
      src: "hand",
    });

    const reply = async (messages: readonly { content: string }[]) => {
      const sys = messages[0]?.content ?? "";
      const user = messages.at(-1)?.content ?? "";
      if (sys.includes("Translate the approved manuscript Markdown")) {
        return {
          cut: false,
          tokens: 200,
          text: [
            "# 神经系统调节完整讲稿",
            "",
            "这是一份保留讲者完整逻辑与全部关键幻灯片的整理稿。",
            "",
            "## 第一部分：压力如何转化为炎症 @00:30 #1",
            "",
            "[00:30] 我先带大家看慢性压力如何持续推高皮质醇与低度炎症。",
            "",
            "![慢性压力与炎症机制](slide:1)",
            "",
            "## 第二部分：心脏节律呼吸练习 @03:00 #2",
            "",
            "[03:00] 接下来我们一起练习以心脏为中心的慢呼吸。",
            "",
            "![心脏相干节律对比](slide:2)",
            "",
            "## 第三部分：晨间锚点与睡前收尾 @06:00 #3",
            "",
            "[06:00] 最后把晨间练习与睡前感恩结合到日常节奏里。",
            "",
            "![每日三项练习卡片](slide:3)",
          ].join("\n"),
        };
      }
      if (user.includes("part 1 of")) {
        return {
          cut: false,
          tokens: 150,
          text: [
            "# Full Nervous System Regulation Lecture",
            "",
            "A complete first-person edited lecture preserving every argument and slide.",
            "",
            "## Part One: How Stress Becomes Inflammation @00:30 #1",
            "",
            "[00:30] I want to start by walking through how chronic stress keeps cortisol and low-grade inflammation elevated.",
            "",
            "![Chronic stress and inflammation pathway](slide:1)",
          ].join("\n"),
        };
      }
      if (user.includes("part 2 of")) {
        return {
          cut: false,
          tokens: 150,
          text: [
            "## Part Two: Heart-Focused Breathing Practice @03:00 #2",
            "",
            "[03:00] Next let us practice heart-focused rhythmic breathing and observe vagal recovery.",
            "",
            "![Duplicate slide one should be filtered](slide:1)",
            "",
            "![Stressed versus coherent heart rhythm](slide:2)",
          ].join("\n"),
        };
      }
      return {
        cut: false,
        tokens: 150,
        text: [
          "## Part Three: Morning Anchor and Evening Close @06:00 #3",
          "",
          "[06:00] Finally we pair morning anchors with evening gratitude before sleep.",
          "",
          "![Three simple daily practices](slide:3)",
        ].join("\n"),
      };
    };
    const options = {
      city: CITY,
      storage,
      citySigner,
      keepBlob: (bytes: Uint8Array) => writeRawBlob(dir, bytes),
      hasModelBackend: () => true,
      is: (asker: string | undefined, who: string) => who === "anyone" || asker === RESIDENT,
      now,
      chunkChars: 110,
      callModel: reply,
    };
    const start = (overrides: Partial<ConstructorParameters<typeof ManuscriptWriterScheduler>[0]> = {}) => {
      const store = city.openStore();
      const writer = new ManuscriptWriterScheduler({ ...options, store, ...overrides });
      const dispose = () => {
        writer.dispose();
        store.close();
      };
      onTestFinished(dispose);
      return { writer, dispose };
    };
    const articles = () => storage.existing(CITY)?.select({ type: "arc/article", to: CITY }) ?? [];
    return {
      ...city,
      reply,
      start,
      options,
      articles,
      setTranscript,
      segs: initialTranscript.segs,
      deck: `${RESIDENT}~deck-long`,
      slide: Cid.parse(s2.cid),
    };
  }

  test("authors long talks across multiple transcript chunks with full slide figures and deduplicates repeated slides", async () => {
    const { start, storage, CITY, dir } = await lectureFixture();
    const { writer } = start();
    const count = await writer.runOnce();
    expect(count).toBe(1);

    const cityStore = storage.existing(CITY);
    const cityArticles = cityStore?.select({ type: "arc/article", to: CITY }) ?? [];
    const origRec = cityArticles
      .map((r) => (r.header.body ? decode(cityStore?.getBody(r.header.body) ?? new Uint8Array()) : {}) as ValueMap)
      .find((b) => b.lang === "en");
    const origCid = Cid.parse(String(origRec?.file));
    const origJson = fromUtf8(
      new Uint8Array(
        await import("node:fs").then((fs) => fs.readFileSync(join(dir, "blobs", toHex(origCid.digest.subarray(0, 1)), origCid.toString()))),
      ),
    );
    const parsedOrig = cleanManuscript(JSON.parse(origJson ?? "{}"), 3);
    expect(parsedOrig?.sections).toHaveLength(3);
    const figures = parsedOrig?.sections.flatMap((s) => s.paragraphs.filter((p) => p.kind === "figure").map((p) => p.slide));
    expect(figures).toEqual([1, 2, 3]);

    writer.dispose();
  });

  function stageOf(messages: readonly { content: string }[]): string {
    return /part (\d+) of/.exec(messages[0]?.content ?? "")?.[1] ?? "translation";
  }

  test("publishes exactly two named editions of a mixed-language talk and leaves raw speech on the take", async () => {
    const fixture = await lectureFixture();
    await fixture.setTranscript([{ t: 30_000, d: 10_000, sp: "0", text: "嗯，我们今天谈谈 how to breathe." }]);
    const article = "# 呼吸\n\n导言。\n\n## 练习 @00:30 #1\n\n[00:30] 我们今天谈谈如何呼吸。";
    const english = "# Breathing\n\nIntroduction.\n\n## Practice @00:30 #1\n\n[00:30] Today we will talk about how to breathe.";
    const calls: string[] = [];
    const { writer } = fixture.start({
      callModel: async (messages, _max, purpose) => {
        calls.push(purpose);
        if (purpose === "writing") expect(messages[0]?.content).toContain("Simplified Chinese");
        if (purpose === "translation") expect(messages[0]?.content).toContain("English");
        return { text: purpose === "translation" ? english : article, cut: false, tokens: 50 };
      },
    });
    expect(await writer.runOnce()).toBe(1);
    expect(calls).toEqual(["writing", "verification", "translation"]);
    const files = fixture.articles().map((record) => {
      const data = record.header.body && fixture.storage.existing(fixture.CITY)?.getBody(record.header.body);
      if (!data) throw new Error("Missing article");
      const body = decode(data);
      if (!body || typeof body !== "object" || !("file" in body)) throw new Error("Missing article file");
      const cid = Cid.parse(String(body.file));
      return JSON.parse(readFileSync(join(fixture.dir, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString()), "utf8"));
    });
    expect(files).toHaveLength(2);
    expect(files).toContainEqual(expect.objectContaining({ lang: "en", title: "Breathing" }));
    expect(files).toContainEqual(expect.objectContaining({ lang: "zh-Hans", title: "呼吸" }));
    expect(await writer.runOnce()).toBe(0);
    expect(calls).toHaveLength(3);
  });

  test.each(["mine", "hide", "drop"])("skips a synthetic recording with a %s mark until its owner reopens it", async (to) => {
    const fixture = await lectureFixture();
    const ref = `${fixture.RESIDENT}~tape-take-long`;
    await fixture.put("arc/mark", ref, { to });
    let calls = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        calls++;
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(calls).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
    await fixture.put("arc/mark", ref, { to: "open" });
    expect(await writer.runOnce()).toBe(1);
    expect(calls).toBe(4);
  });

  test.each(["private recording", "resident editions"])("skips a deck with %s before requesting a draft", async (scenario) => {
    const fixture = await lectureFixture();
    if (scenario === "private recording") {
      await fixture.put("arc/item", "tape-take-long", { kind: "note", title: "Private", text: "", private: true });
    } else {
      for (const lang of ["en", "zh-Hans"]) {
        const blob = writeRawBlob(
          fixture.dir,
          utf8(
            JSON.stringify({
              lang,
              title: "Manual",
              lead: "Introduction",
              sections: [{ title: "Chapter", slide: 1, t: 30_000, paragraphs: [{ t: 30_000, text: "Human edit." }] }],
            }),
          ),
        );
        await fixture.put("arc/article", lang, { deck: fixture.deck, lang, file: blob.cid, size: blob.size });
      }
    }
    let calls = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        calls++;
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(calls).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("leaves legacy completed city manuscripts alone without billing a backfill", async () => {
    const fixture = await lectureFixture();
    for (const lang of ["", "zh-Hans"]) {
      const blob = writeRawBlob(
        fixture.dir,
        utf8(
          JSON.stringify({
            lang,
            title: "Lecture",
            sections: [{ title: "Chapter", slide: 1, t: 30_000, paragraphs: [{ t: 30_000, text: "Edited text." }] }],
          }),
        ),
      );
      await fixture.citySigner.putRecord("arc/article", lang || "original", { deck: fixture.deck, lang, file: blob.cid, size: blob.size });
    }
    let calls = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        calls++;
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(calls).toBe(0);
    expect(fixture.articles()).toHaveLength(2);
  });

  test.each([0, 2])("recovers from %i failures on part three without replaying accepted sections", async (failures) => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    let remaining = failures;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      const stage = stageOf(messages);
      calls.push(stage);
      if (stage === "3" && remaining-- > 0) throw new Error("service unavailable");
      return fixture.reply(messages);
    };
    let active = fixture.start({ callModel });
    if (failures) {
      expect(await active.writer.runOnce()).toBe(0);
      expect(await active.writer.runOnce()).toBe(0);
      expect(fixture.articles()).toHaveLength(0);
      active.dispose();
      active = fixture.start({ callModel });
      fixture.advance(600_001);
    }
    expect(await active.writer.runOnce()).toBe(1);
    active.dispose();
    expect(await fixture.start({ callModel }).writer.runOnce()).toBe(0);
    expect(calls).toEqual(failures ? ["1", "2", "3", "3", "3", "translation"] : ["1", "2", "3", "translation"]);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("preserves retry cooldown on restart and invalidates changed source while retaining unaffected parts", async () => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      calls.push(stageOf(messages));
      if (stageOf(messages) === "3" && !messages[1]?.content.includes("corrected")) throw new Error("offline");
      return fixture.reply(messages);
    };
    const first = fixture.start({ callModel });
    await first.writer.runOnce();
    await first.writer.runOnce();
    first.dispose();
    const next = fixture.start({ callModel });
    const before = calls.length;
    expect(await next.writer.runOnce()).toBe(0);
    expect(calls).toHaveLength(before);
    await fixture.setTranscript(fixture.segs.map((seg, i) => (i === 2 ? { ...seg, text: "The corrected last paragraph." } : seg)));
    expect(await next.writer.runOnce()).toBe(1);
    expect(calls).toEqual(["1", "2", "3", "3", "3", "translation"]);
  });

  test.each(["1", "translation"])("never signs a parseable but truncated reply at %s", async (stage) => {
    const fixture = await lectureFixture();
    const { writer } = fixture.start({
      callModel: async (messages) => ({
        ...(await fixture.reply(messages)),
        cut: stageOf(messages) === stage,
      }),
    });
    expect(await writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("rejects missing translated figures and retries only the translation on restart", async () => {
    const fixture = await lectureFixture();
    const calls: string[] = [];
    let translated = false;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      const stage = stageOf(messages);
      calls.push(stage);
      const answer = await fixture.reply(messages);
      return stage !== "translation" || translated ? answer : { ...answer, text: answer.text.replace(/!\[.*?\]\(slide:2\)/, "") };
    };
    const first = fixture.start({ callModel });
    expect(await first.writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
    first.dispose();
    translated = true;
    expect(await fixture.start({ callModel }).writer.runOnce()).toBe(1);
    expect(calls.slice(0, 3)).toEqual(["1", "2", "3"]);
    expect(calls.slice(3).every((stage) => stage === "translation")).toBe(true);
  });

  test("checks slide blobs before sending any request", async () => {
    const fixture = await lectureFixture();
    const slidePath = join(fixture.dir, "blobs", toHex(fixture.slide.digest.subarray(0, 1)), fixture.slide.toString());
    renameSync(slidePath, `${slidePath}.unavailable`);
    let requests = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        requests++;
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(requests).toBe(0);
    renameSync(`${slidePath}.unavailable`, slidePath);
    expect(await writer.runOnce()).toBe(1);
    expect(requests).toBe(4);
  });

  test.each(["dispose", "disable", "hide"])("ignores late model callbacks after %s", async (change) => {
    const fixture = await lectureFixture();
    let requests = 0;
    let enabled = true;
    const active = fixture.start({
      hasModelBackend: () => enabled,
      callModel: async (messages) => {
        requests++;
        if (change === "dispose") active.dispose();
        if (change === "disable") enabled = false;
        if (change === "hide") await fixture.put("arc/mark", fixture.deck, { to: "hide" });
        return fixture.reply(messages);
      },
    });
    expect(await active.writer.runOnce()).toBe(0);
    expect(requests).toBe(1);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("uses one claim across concurrent schedulers and recovers an applied write after a lost response", async () => {
    const fixture = await lectureFixture();
    let requests = 0;
    let writes = 0;
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      requests++;
      return fixture.reply(messages);
    };
    const citySigner: CityRecordSigner = {
      ...fixture.citySigner,
      putRecord: async (type, key, body) => {
        const receipt = await fixture.citySigner.putRecord(type, key, body);
        if (++writes === 1) throw new Error("response lost");
        return receipt;
      },
    };
    const { writer } = fixture.start({ callModel, citySigner });
    const second = fixture.start({ callModel, citySigner });
    await Promise.all([writer.runOnce(), second.writer.runOnce()]);
    expect(requests).toBe(4);
    expect(fixture.articles()).toHaveLength(1);
    second.dispose();
    expect(await fixture.start({ callModel, citySigner }).writer.runOnce()).toBe(1);
    expect(requests).toBe(4);
    expect(writes).toBe(2);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("carries every character through a very long line, including its final partial chunk", async () => {
    const fixture = await lectureFixture();
    const input = `${"A".repeat(11_985)}🤝${"B".repeat(348_015)}LAST-WORD`;
    await fixture.setTranscript([{ t: 30_000, d: 10_000, sp: "0", text: input }]);
    const parts: string[] = [];
    const { writer } = fixture.start({
      chunkChars: 12_000,
      callModel: async (messages) => {
        const prompt = messages[1]?.content ?? "";
        const chunk = /Timestamped transcript.*:\n<<<\n([\s\S]*?)\n>>>/.exec(prompt)?.[1];
        if (chunk === undefined) {
          const md = /<<<\n([\s\S]*?)\n>>>/.exec(prompt)?.[1] ?? "";
          return {
            cut: false,
            tokens: 10,
            text: md
              .replace("Full talk", "完整讲稿")
              .replace("An introduction.", "前言。")
              .replaceAll("Chapter", "章节")
              .replaceAll("Paragraph", "段落"),
          };
        }
        parts.push(chunk);
        const first = parts.length === 1 ? "# Full talk\n\nAn introduction.\n\n" : "";
        return {
          cut: false,
          tokens: 10,
          text: `${first}## Chapter ${parts.length} @00:30 #1\n\n[00:30] Paragraph ${parts.length}.`,
        };
      },
    });
    expect(await writer.runOnce()).toBe(1);
    expect(parts.length).toBeGreaterThan(30);
    expect(parts.every((part) => part.length <= 12_000 && Buffer.from(part).toString() === part)).toBe(true);
    expect(parts.join("").endsWith(input)).toBe(true);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("persists successful translation batches and retries only the missing batch", async () => {
    const fixture = await lectureFixture();
    const purposes: string[] = [];
    let fail = true;
    const options = {
      chunkChars: 12_000,
      callModel: async (messages: readonly ManuscriptModelMessage[], _max: number, purpose: string) => {
        purposes.push(purpose);
        const translated = purpose === "translation";
        const second = translated && !messages[1]?.content.includes("# Article");
        if (second && fail) throw new Error("offline");
        const header = second ? "" : translated ? "# 文章\n\n前言。\n\n" : "# Article\n\nLead.\n\n";
        const sections = Array.from({ length: 5 }, (_, i) =>
          translated ? `## 第${i}节 @0${i}:00 #1\n\n[0${i}:00] 内容。` : `## Part ${i} @0${i}:00 #1\n\n[0${i}:00] Body.`,
        );
        const selected = !translated ? sections : second ? sections.slice(4) : sections.slice(0, 4);
        return { cut: false, tokens: 100, text: header + selected.join("\n\n") };
      },
    };
    const first = fixture.start(options);
    expect(await first.writer.runOnce()).toBe(0);
    first.dispose();
    expect(fixture.articles()).toHaveLength(0);
    fail = false;
    expect(await fixture.start(options).writer.runOnce()).toBe(1);
    expect(purposes).toEqual(["writing", "verification", "translation", "translation", "translation"]);
    expect(fixture.articles()).toHaveLength(2);
  });

  test("coalesces simultaneous triggers even when a request fails", async () => {
    const fixture = await lectureFixture();
    let requests = 0;
    const { writer } = fixture.start({
      callModel: async () => {
        requests++;
        throw new Error("offline");
      },
    });
    await Promise.all([writer.runOnce(), writer.runOnce(), writer.runOnce()]);
    expect(requests).toBe(1);
    expect(fixture.articles()).toHaveLength(0);
  });

  test("ignores a superseded worker after its lease expires", async () => {
    const fixture = await lectureFixture();
    const replacement = fixture.start();
    let lateRequests = 0;
    let completed = 0;
    const { writer } = fixture.start({
      callModel: async (messages) => {
        lateRequests++;
        fixture.advance(600_001);
        completed = await replacement.writer.runOnce();
        return fixture.reply(messages);
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(completed).toBe(1);
    expect(lateRequests).toBe(1);
    expect(fixture.articles()).toHaveLength(2);
  });

  test.each(["busy", "unknown"])("reconciles %s publication without paying for the same text again", async (failure) => {
    const fixture = await lectureFixture();
    let requests = 0;
    let writes = 0;
    const options = {
      callModel: async (messages: readonly ManuscriptModelMessage[]) => {
        requests++;
        return fixture.reply(messages);
      },
      citySigner: {
        ...fixture.citySigner,
        putRecord: async (type: string, key: string, body: ValueMap) => {
          if (++writes === 1) {
            if (failure === "busy") return { stat: "busy" };
            throw new Error("No receipt");
          }
          return fixture.citySigner.putRecord(type, key, body);
        },
      },
    };
    const first = fixture.start(options);
    expect(await first.writer.runOnce()).toBe(0);
    first.dispose();
    const retried = await fixture.start(options).writer.runOnce();
    expect(retried).toBe(failure === "busy" ? 1 : 0);
    expect(writes).toBe(failure === "busy" ? 3 : 1);
    expect(requests).toBe(4);
    expect(fixture.articles()).toHaveLength(failure === "busy" ? 2 : 0);
  });

  test.each(["length", "tool", "parser limit", "chapter order"])("rejects incomplete output on %s", async (failure) => {
    const fixture = await lectureFixture();
    const { writer } = fixture.start({
      callModel: async (messages) => {
        const answer = await fixture.reply(messages);
        if (failure === "length") return { ...answer, stopReason: "length" };
        if (failure === "tool") return { ...answer, calls: [{}] };
        if (failure === "parser limit") return { ...answer, text: answer.text.replace("I want to start", "A".repeat(4200)) };
        return { ...answer, text: answer.text.replaceAll("03:00", "00:01") };
      },
    });
    expect(await writer.runOnce()).toBe(0);
    expect(fixture.articles()).toHaveLength(0);
    expect(await fixture.start().writer.runOnce()).toBe(1);
  });

  test.each(["city account", "city total", "after first section", "truncated", "AI account"])(
    "agent provider gates and accounts for automated work with %s",
    async (scenario) => {
      const fixture = await lectureFixture();
      await fixture.setTranscript(fixture.segs.map((seg) => ({ ...seg, text: seg.text.repeat(90) })));
      const cfg = Config({ tokensPerDay: 1_000_000, cityTokensPerDay: scenario === "city account" ? 2_000_000 : 1_000_000 });
      const quota =
        scenario === "AI account"
          ? new Quota({
              ledger: new QuotaLedger(":memory:"),
              limits: memoryLimits(),
              now: fixture.now,
              ai: { city: fixture.CITY, roles: () => [], aliases: () => new Map() },
            })
          : memoryQuota(fixture.now);
      quota.ai?.configure({ key: fixture.CITY, amount: 0, by: fixture.RESIDENT, revision: 0 });
      onTestFinished(() => quota.ledger.close());
      const { meter } = quota.register(agentMeter(cfg));
      if (scenario === "city account") meter.add(fixture.CITY, 1_000_000);
      if (scenario === "city total") meter.add(fixture.RESIDENT, 1_000_000);
      if (scenario === "after first section") meter.add(fixture.RESIDENT, 1_000_000 - 150);
      const calls: string[] = [];
      const callers: string[] = [];
      const { runner, manuscripts } = agentProvider({
        ...fixture.options,
        config: cfg,
        store: fixture.openStore(),
        tools: new ToolRegistry(),
        keys: new KeyState("scripted"),
        getSandbox: () => undefined,
        getPublicGateUrl: () => undefined,
        meter,
        ...(quota.ai ? { ledger: quota.ai } : {}),
        completer: {
          model: "fixture",
          provider: "fixture",
          chat: async (req) => {
            calls.push(stageOf(req.messages));
            callers.push(req.user);
            return { ...(await fixture.reply(req.messages)), model: "fixture", cut: scenario === "truncated" && calls.length === 1 };
          },
        },
      });
      onTestFinished(() => runner.dispose());
      expect(await manuscripts.runOnce()).toBe(0);
      expect(fixture.articles()).toHaveLength(0);
      expect(calls).toEqual(scenario === "after first section" || scenario === "truncated" ? ["1"] : []);
      if (scenario !== "truncated") {
        expect(await manuscripts.runOnce()).toBe(0);
        quota.reset(fixture.RESIDENT);
        quota.reset(fixture.CITY);
        quota.ai?.configure({ key: fixture.CITY, amount: 10_000_000, by: fixture.RESIDENT, revision: 1 });
      }
      expect(await manuscripts.runOnce()).toBe(1);
      expect(calls).toEqual(scenario === "truncated" ? ["1", "1", "2", "3", "translation"] : ["1", "2", "3", "translation"]);
      expect(callers.every((did) => did === fixture.CITY)).toBe(true);
      if (quota.ai) {
        const rows = quota.ai.history(fixture.CITY).items;
        expect(rows.map((x) => x.purpose)).toEqual(["translation", "writing", "writing", "writing"]);
        expect(new Set(rows.map((x) => x.task)).size).toBe(1);
        expect(rows[0]?.task).toBeTruthy();
        expect(quota.ai.totals(fixture.RESIDENT).used).toBe(0);
        expect(quota.ai.totals(fixture.CITY).spent).toBeGreaterThan(0);
        expect(quota.overview().monthMicros).toBe(quota.ai.totals().spent);
      }
      expect(meter.used(fixture.CITY)).toBe(scenario === "after first section" ? 500 : scenario === "truncated" ? 800 : 650);
      expect(fixture.articles()).toHaveLength(2);
    },
  );

  test("ManuscriptWriterScheduler keeps the same deck scope after removing an enabled city recap routine", async () => {
    const fixture = await lectureFixture();
    const { dir, CITY, RESIDENT, put, now } = fixture;
    const store = fixture.openStore();
    const event = `${RESIDENT}~posture`;
    await put("ev/event", "posture", { title: "Posture Workshop", start: now() - 600_000, end: now() - 60_000 });
    const slide = writeRawBlob(dir, SAMPLE_PNG);
    const tx = writeRawBlob(dir, transcriptBytes({ segs: fixture.segs }));
    await put("tape/take", "take-ev", {
      event,
      title: "Posture",
      start: now() - 600_000,
      end: now() - 60_000,
      parts: [],
      text: { file: tx.cid, size: tx.size },
    });
    await put("arc/deck", "deck-ev", {
      event,
      title: "Posture Slides",
      pages: 1,
      files: [{ ...slide, type: "image/png" }],
      take: `${RESIDENT}~take-ev`,
    });
    store.saveRoutine({
      id: "recap-after-event",
      city: CITY,
      owner: CITY,
      bot: "pol",
      role: "editor",
      asker: RESIDENT,
      name: "After-event recap",
      prompt: "Write illustrated article",
      triggerKind: "schedule",
      schedule: "after-event:30",
      enabled: true,
      now: now(),
    });
    store.resetAgentHistory(CITY, () => {
      throw new Error("Unexpected job");
    });
    expect(store.listRoutines(CITY, CITY)).toEqual([]);
    expect(store.excludesEventDecks(RESIDENT)).toBe(false);
    const called: number[] = [];
    const callModel = async (messages: readonly ManuscriptModelMessage[]) => {
      called.push(messages.length);
      return fixture.reply(messages);
    };
    const first = fixture.start({ callModel });
    expect(await first.writer.runOnce()).toBe(1);
    first.dispose();
    expect(called).toHaveLength(4);
    const ids = fixture.articles().map((row) => row.cid.toString());
    expect(ids).toHaveLength(2);
    for (let reboot = 0; reboot < 2; reboot++) {
      const again = fixture.start({ callModel });
      expect(await again.writer.runOnce()).toBe(0);
      again.dispose();
      expect(called).toHaveLength(4);
      expect(fixture.articles().map((row) => row.cid.toString())).toEqual(ids);
    }
    const decksWritten = fixture.articles().map((record) => {
      const data = record.header.body && fixture.storage.existing(CITY)?.getBody(record.header.body);
      return data ? asObject(decode(data))?.deck : undefined;
    });
    expect(decksWritten).toEqual([fixture.deck, fixture.deck]);
    expect(decksWritten).not.toContain(`${RESIDENT}~deck-ev`);
  });

  test("a personal recording without slides keeps its transcript and never requires an invented illustration", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now(),
      end = start + 60000;
    const event = `${RESIDENT}~discussion`;
    const text = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 0, d: 3000, sp: "1", text: "Our public library is open." }] }));
    await put("ev/event", "discussion", { title: "Discussion", start, end, place: "Hall", about: "Questions" });
    await put("tape/take", "voice", { event, title: "Discussion", start, end, text: { file: text.cid, size: text.size } });
    advance(120000);
    const opts = {
      city: CITY,
      storage,
      is: (who: string | undefined) => who === RESIDENT,
      now: now(),
      manual: true,
      delay: 0,
      since: 0,
      history: [],
    };
    expect((await eventMaterials(opts)).items[0]).toMatchObject({ ready: false, status: "transcript_only" });
    expect((await eventMaterials(opts, { allowTranscriptOnly: true })).items[0]?.ready).toBe(true);
    const found = await nextRecap({ ...opts, review: true });
    expect(found?.source).toMatchObject({ event, pictures: [], transcript: text.cid, from: [`${RESIDENT}~voice`] });
    expect(recapSource(JSON.stringify({ recap: found?.source }))).toEqual(found?.source);
    expect(await nextRecap(opts)).toBeUndefined();
  });

  test("a broken take waits for an aligned backup and preserves the original reference", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now(),
      end = start + 90000;
    const event = RESIDENT + "~workshop",
      original = RESIDENT + "~cut";
    await put("ev/event", "workshop", { title: "Workshop", start, end, place: "Hall", about: "Test" });
    const image = writeRawBlob(dir, SAMPLE_PNG);
    await put("arc/deck", "visuals", { event, take: original, title: "Slides", pages: 1, files: [{ ...image, type: "image/png" }] });
    const lines = [
      { t: 1200, d: 4000, sp: "1", text: "How do we get started?" },
      { t: 50000, d: 3000, sp: "1", text: "Here is the second example." },
    ];
    const putTake = async (key: string, cut: boolean, offset: number) => {
      const audio = writeRawBlob(dir, new Uint8Array([2, 3, offset / 1000]));
      const transcript = writeRawBlob(dir, transcriptBytes({ segs: lines.map((line) => ({ ...line, t: line.t + offset })) }));
      const part = (n: number, t0: number, dur: number) => ({ n, t0, dur, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" });
      await put("tape/take", key, {
        event,
        title: key,
        start,
        end: end + offset,
        text: { file: transcript.cid, size: transcript.size },
        parts: cut ? [part(0, 0, 10000), part(1, 32000, 58000)] : [part(0, 0, 90000 + offset)],
      });
    };
    await putTake("cut", true, 0);
    advance(150000);
    const opts = {
      city: CITY,
      storage,
      is: (who: string | undefined) => who === RESIDENT,
      now: now(),
      review: true,
      manual: true,
      delay: 0,
      since: 0,
      history: [],
    };
    expect((await eventMaterials(opts)).items[0]).toMatchObject({ status: "incomplete_audio", breaks: [{ startMs: 10000, endMs: 32000 }] });
    expect(await nextRecap(opts)).toBeUndefined();
    await putTake("backup", false, 3000);
    expect((await nextRecap({ ...opts, now: now() }))?.source).toMatchObject({
      recording: RESIDENT + "~tape-backup",
      replacement: { original, offsetMs: 3000 },
    });
  });

  test("nextRecap stages a valid .pptx presentation deck with presentationFile and deckPath", async () => {
    const { dir, CITY, RESIDENT, storage, now, put, advance } = await signedCity();
    const start = now();
    const end = start + 60_000;
    const event = `${RESIDENT}~pptx-talk`;
    const tx = writeRawBlob(dir, transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "0", text: "Posture changes matter." }] }));
    const pptx = writeRawBlob(dir, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]));
    await put("ev/event", "pptx-talk", { title: "CMU Posture", start, end, place: "Hall", about: "Ergonomics" });
    await put("tape/take", "pptx-rec", { event, title: "CMU Posture", start, end, text: { file: tx.cid, size: tx.size } });
    await put("arc/deck", "pptx-deck", {
      event,
      title: "Day 1 Posture & Ergonomics",
      pages: 27,
      files: [
        {
          cid: pptx.cid,
          size: pptx.size,
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          name: "Day1.pptx",
        },
      ],
    });
    advance(120_000);
    const prepared = await nextRecap({
      storage,
      city: CITY,
      now: now(),
      delay: 0,
      since: start,
      manual: false,
      history: [],
      is: (who) => who === RESIDENT,
    });
    expect(prepared).toBeDefined();
    expect(prepared?.source.presentationFile).toMatchObject({
      cid: pptx.cid,
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      name: "Day1.pptx",
    });
    expect(JSON.parse(prepared?.material ?? "{}").deckPath).toBe("/workspace/inputs/deck.pptx");
    expect(prepared?.attachments.some((a) => a.name === "deck.pptx" && a.cid === pptx.cid)).toBe(true);
  });

  test.each([
    "stage",
    "wait-empty",
    "wait-restart",
    "wait-recording",
    "wait-files",
    "wait-repeat",
    "wait-gap",
    "wait-ambiguous",
    "wait-stop",
    "wait-reissue",
    "wait-revoke",
    "private",
    "editions",
    "published",
    "published-resume",
    "published-delegated",
    "revoked",
    "pass",
    "say-pass",
    "say-private",
    "say-styles",
    "project-styles",
    "styles",
    "approve-pass",
    "steer-pass",
    "start-pass",
    "child-pass",
    "restore-pass",
  ])(
    "event_materials stages deck, photos and transcript, applying only the current owner's approved article opening (%s)",
    async (mode) => {
      const personal = mode !== "stage";
      const { dir, CITY, RESIDENT, storage, openStore, now, put, advance } = await signedCity();
      const start = now();
      const end = start + 60_000;
      const event = `${RESIDENT}~stage-talk`;
      const tx = writeRawBlob(
        dir,
        transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "0", text: "The best posture is the next posture." }] }),
      );
      const deckBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
      const pptx = writeRawBlob(dir, deckBytes);
      const photo = writeRawBlob(dir, SAMPLE_PNG);
      await put("ev/event", "stage-talk", { title: "CMU Posture Workshop", start, end, place: "Hall", about: "Ergonomics" });
      const audio = writeRawBlob(dir, new Uint8Array([1, 2, 3, 4]));
      const waiting = mode.startsWith("wait-");
      let authorized = true;
      const recording = (key = "stage-rec", cut = false) =>
        put("tape/take", key, {
          event,
          title: "CMU Recording",
          start,
          end,
          text: { file: tx.cid, size: tx.size },
          parts: cut
            ? [
                { n: 0, t0: 0, dur: 10000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" },
                { n: 1, t0: 32000, dur: 28000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" },
              ]
            : [{ n: 0, t0: 0, dur: end - start, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
        });
      if (!waiting || mode === "wait-files") await recording();
      if (mode === "wait-gap") await recording("stage-rec", true);
      const deck = () =>
        put("arc/deck", "stage-deck", {
          event,
          title: "Day 1 Posture & Ergonomics",
          pages: 27,
          files: [
            {
              cid: pptx.cid,
              size: pptx.size,
              type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              name: "Day1.pptx",
            },
          ],
        });
      const empty = mode === "wait-empty" || mode === "wait-reissue";
      if (!empty) await deck();
      if (mode === "wait-files") {
        const digest = Cid.of(RAW, deckBytes).digest;
        renameSync(join(dir, "blobs", toHex(digest.subarray(0, 1)), pptx.cid), join(dir, "pending"));
      }
      const scene = () =>
        put("arc/file", "stage-photo", {
          event,
          kind: "image",
          title: "Workshop photo",
          file: { cid: photo.cid, size: photo.size, type: "image/png" },
        });
      if (!empty) await scene();
      const second = `${RESIDENT}~second-talk`;
      if (mode === "editions" || mode === "wait-recording") {
        await put("ev/event", "second-talk", { title: "Movement", start, end, place: "Hall", about: "Movement" });
        await put("tape/take", "second-rec", {
          event: second,
          title: "Movement",
          start,
          end,
          text: { file: tx.cid, size: tx.size },
          parts: [{ n: 0, t0: 0, dur: end - start, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
        });
        await put("arc/deck", "second-deck", {
          event: second,
          title: "Movement",
          pages: 1,
          files: [
            {
              cid: pptx.cid,
              size: pptx.size,
              type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              name: "Movement.pptx",
            },
          ],
        });
        await put("arc/file", "second-photo", {
          event: second,
          kind: "image",
          title: "Movement",
          file: { cid: photo.cid, size: photo.size, type: "image/png" },
        });
      }
      const resume = mode === "published-resume" || mode === "published-delegated";
      if (mode === "published" || resume) {
        const existing = writeRawBlob(
          dir,
          utf8(
            JSON.stringify({ lang: "en", sections: [{ t: 0, slide: 1, title: "Welcome", paragraphs: [{ t: 0, text: "Prior text." }] }] }),
          ),
        );
        await put("arc/article", "original", { deck: `${RESIDENT}~stage-deck`, lang: "en", file: existing.cid, size: existing.size });
      }
      advance(120_000);
      const channel = createHash("sha256").update(event).digest("hex").slice(0, 10);
      const vm = createPiVm(join(dir, "vm-stage"));
      const newSandbox = () => {
        const sandbox = vm.sandbox();
        const exec = sandbox.exec.bind(sandbox);
        sandbox.exec = async (request) => {
          if (request.language !== "py" || !request.code.includes("pol-media-prep")) return exec(request);
          expect(request.allowNet).toBe(false);
          expect(sandbox.hasSession?.(request.sessionId ?? "", false)).toBe(true);
          expect(request.code).toContain("inputs/deck.pptx");
          return {
            exitCode: 0,
            stderr: "",
            stdout: JSON.stringify({
              source: createHash("sha256").update(deckBytes).digest("hex"),
              pages: [{ digest: "a".repeat(64), text: "Movement and posture on the slide" }],
            }),
          };
        };
        return sandbox;
      };
      let sandbox = newSandbox();
      let reviewAttempts = 0;
      const store = openStore();
      const config = Config(mode === "editions" ? { running: 1 } : {});
      const { meter } = memoryQuota(() => 800_000).register(agentMeter(config));
      const tools = new ToolRegistry(
        createBuiltinTools({ storage, store, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
      );
      const articlePrompts: string[] = [];
      let translations = 0;
      const brief = "Explain the idea. For this draft, begin with a question.";
      if (personal) {
        const scope = { city: CITY, owner: RESIDENT, bot: "pol" };
        const opening = store.saveMemory({
          ...scope,
          origin: "owner",
          kind: "article",
          text: "Open with a speaker example.",
          topic: "Private title",
          now: now(),
        });
        advance(1);
        store.saveMemory({ ...scope, origin: "owner", kind: "profile", text: "Private user fact", now: now() });
        store.setMemoryMarkdown({
          ...scope,
          markdown: store.getMemoryMarkdown(CITY, RESIDENT, "pol") + "\n## Article\n- Open with a question.\n",
          now: now(),
        });
        store.saveMemory({
          ...scope,
          text: "Private skill",
          skill: { name: "secret", summary: "Private skill", steps: ["Do not share"] },
          now: now(),
        });
        store.saveMemory({ ...scope, origin: "owner", kind: "article", bot: "second", text: "Open with a question.", now: now() });
        store.saveMemory({ ...scope, origin: "owner", kind: "article", owner: CITY, text: "Open with the main idea.", now: now() });
        if (mode === "revoked") expect(store.deleteMemory(CITY, RESIDENT, "pol", opening.id)).toBe(true);
      }
      const owner = { asker: RESIDENT, to: CITY };
      const pass = { ...owner, holder: "guest", cap: "guest-pass" };
      const followUp = mode.startsWith("say-") || mode === "restore-pass";
      const confirm = mode === "approve-pass" || mode === "steer-pass" || mode === "start-pass";
      let step = 0;
      const settings: Parameters<typeof agentProvider>[0] = {
        config,
        city: CITY,
        store,
        storage,
        meter,
        tools,
        keys: new KeyState("mock"),
        completer: {
          provider: "Mock",
          model: "editor",
          async chat(req) {
            if (isArticleReview(req.messages[0]?.content)) {
              const review = JSON.stringify(req.messages);
              expect(review).toContain("Movement and posture on the slide");
              expect(review).not.toMatch(/Private user fact|Private title|Private skill|Private project/);
              reviewAttempts++;
              if (mode === "private" && reviewAttempts === 1) {
                expect(review).toContain("99%");
                expect(translations).toBe(0);
                return { ...acceptedReview, text: '{"verdict":"revise","issues":[{"block":1,"reason":"number"}]}' };
              }
              return acceptedReview;
            }
            const answer = { text: "Queued.", tokens: 20, model: "editor", cut: false };
            if (req.slot === "fast") {
              translations++;
              expect(JSON.stringify(req.messages)).not.toMatch(
                /Preferred opening|Private user fact|Private title|section headings|Prefer short paragraphs|exact, attributable|Private project/,
              );
              const thai = JSON.stringify(req.messages).includes("目标语言：th");
              return {
                ...answer,
                text: JSON.stringify({ segs: [{ t: 1000, text: thai ? "เปลี่ยนท่านั่ง" : "The best posture is the next posture." }] }),
              };
            }
            if (personal && req.messages.some((m) => m.role === "system" && String(m.content).includes("exactly one illustrated"))) {
              articlePrompts.push(JSON.stringify(req.messages));
              if (mode === "child-pass" && articlePrompts.length === 1) {
                await provider.call("say", { job: req.user, text: "Finish the article" }, pass);
              }
              if (store.getJob(req.user)?.deliverables.length) return answer;
              const lang = JSON.parse(store.recapTrigger(req.user) ?? "{}").article.language;
              const blocks = [
                {
                  kind: "paragraph",
                  text: mode === "private" && !reviewAttempts ? "99% 的人坐姿不正确。" : "比起固定的坐姿，定时换个姿势更重要。",
                },
                { kind: "quote", timeLabel: "0:01", text: "The best posture is the next posture." },
                { kind: "image", asset: 1, caption: "现场示范" },
              ];
              return {
                ...answer,
                calls: [
                  {
                    id: "article-" + reviewAttempts,
                    type: "function",
                    function: {
                      name: "deliver_draft",
                      arguments: JSON.stringify({
                        kind: "post_article",
                        title: "下一种坐姿",
                        body: { lang, lead: "为什么要换坐姿？", blocks },
                      }),
                    },
                  },
                ],
              };
            }
            if (followUp && !req.messages.some((m) => String(m.content).includes("New private Post"))) return answer;
            step += 1;
            if (resume && step === 1) throw new Error("Interrupted");
            if (confirm && step === 1) {
              return {
                ...answer,
                calls: [{ id: "ready", type: "function", function: { name: "ask_owner", arguments: '{"prompt":"Continue?"}' } }],
              };
            }
            if (mode === "editions" && step === 2) {
              const scene = writeRawBlob(dir, new Uint8Array([255, 216, 255, 224, 0, 8, 74, 70, 73, 70, 0, 0, 255, 217]));
              await put("arc/file", "late-photo", { event, kind: "image", title: "Late photo", file: { ...scene, type: "image/jpeg" } });
            }
            if (mode === "editions" && step === 1) {
              const other = createHash("sha256").update(second).digest("hex").slice(0, 10);
              const selections = [
                [channel, "zh-Hans"],
                [channel, "en"],
                [other, "zh-Hans"],
                [other, "en"],
                [channel, "en"],
              ];
              return {
                ...answer,
                calls: selections.map(([id, language], index) => ({
                  type: "function",
                  id: `edition_${index}`,
                  function: {
                    name: "event_materials",
                    arguments: JSON.stringify({ event: `/archive/e/workshop-${id}`, draft: { brief, language } }),
                  },
                })),
              };
            }
            const repeat = mode === "wait-repeat" && step === 2;
            if (repeat) await recording();
            const reissue = mode === "wait-reissue" && step === 3;
            if (step === (confirm || resume ? 2 : 1) || repeat || reissue) {
              return {
                text: "Staging materials",
                tokens: 50,
                model: "editor",
                cut: false,
                calls: [
                  {
                    id: reissue ? "reissue" : repeat ? "repeat" : "c_stage",
                    type: "function",
                    function: {
                      name: "event_materials",
                      arguments: JSON.stringify({
                        event: `/archive/e/cmu-posture-workshop-${channel}`,
                        ...(personal
                          ? {
                              draft: {
                                language: "zh-Hans",
                                subtitleLanguages: ["en", "th"],
                                brief,
                                ...(mode === "pass" && { useOpening: true }),
                              },
                            }
                          : { stage: true }),
                      }),
                    },
                  },
                ],
              };
            }
            return { text: "Staged.", tokens: 20, model: "editor", cut: false };
          },
        },
        getSandbox: () => sandbox,
        getPublicGateUrl: vm.getPublicGateUrl,
        is: (who) => authorized && who === RESIDENT,
        now,
      };
      const initial = agentProvider(settings);
      let runner = initial.runner;
      const { provider, gate } = initial;
      vm.attach(gate);
      onTestFinished(async () => {
        runner.dispose();
        await sandbox.dispose?.();
      });
      const { job } = await provider.call(
        "start",
        {
          ask:
            mode === "editions"
              ? "Prepare private English and Chinese articles for both workshops."
              : personal
                ? "写一篇中文稿，配上英文和泰文字幕，放进我的 Post，先别发。"
                : "Stage materials",
          role: personal ? "general" : "editor",
          profile: personal ? "assistant" : "writing",
          plugins: ["archive", "post", "events"],
          uses: ["blobs", "vision", "records"],
          ...(personal ? { bot: "pol", owner: RESIDENT } : {}),
          ...(mode === "project-styles"
            ? {
                id: "dmp_" + "1".repeat(24) + "_" + "a".repeat(64),
                continueBot: false,
                projectContext: JSON.stringify({ id: "1".repeat(24), title: "Private project", tasks: [] }),
                articleStyles: ["example", "quotes", "short-paragraphs"],
              }
            : {}),
          ...(["editions", "styles", "pass", "steer-pass", "start-pass", "approve-pass"].includes(mode)
            ? { articleStyles: ["question", "headings", "quotes"] }
            : {}),
        },
        mode === "pass" ? pass : owner,
      );
      if (typeof job !== "string") throw new Error("Missing job");
      await runner.drain();
      if (resume) {
        const last = store.eventsAfter(job, 0).at(-1);
        expect(last?.kind).toBe("error");
        await provider.call("say", { job, text: `/resume ${last?.seq}` }, mode === "published-delegated" ? pass : owner);
        await runner.drain();
      }
      if (mode === "editions") {
        const history = [...new Map(store.recapHistory(CITY, RESIDENT).map((h) => [h.job, h])).values()];
        const results = store
          .eventsAfter(job, 0)
          .filter((e) => e.kind === "tool_result")
          .map((e) => JSON.parse(e.data).result);
        expect(history, JSON.stringify(results).slice(0, 800)).toHaveLength(4);
        const triggers = history.map((h) => JSON.parse(store.recapTrigger(h.job) ?? "{}"));
        expect(triggers.filter((t) => t.article.articleStyles)).toHaveLength(1);
        expect(
          history.map((h) => {
            const child = store.getJob(h.job);
            expect(child?.state, child?.stopReason).toBe("done");
            if (store.recap(h.job)?.event === event) expect(store.recap(h.job)?.pictures).toHaveLength(2);
            expect(child?.deliverables).toHaveLength(1);
            return [store.recap(h.job)?.event, JSON.parse(child?.deliverables[0]?.body ?? "{}").lang];
          }),
        ).toEqual(
          expect.arrayContaining([
            [event, "zh-Hans"],
            [event, "en"],
            [second, "zh-Hans"],
            [second, "en"],
          ]),
        );
        expect(results.filter((r) => r?.draft?.job)).toHaveLength(5);
        return;
      }
      if (mode === "say-private") {
        await provider.call("say", { job, text: "Summarize the event" }, pass);
        await runner.drain();
      }
      if (mode === "restore-pass") {
        const snapshot = runner.checkpointsList(RESIDENT, job).checkpoints.at(-1);
        if (!snapshot) throw new Error("Missing checkpoint");
        await provider.call("restore", { job, seq: snapshot.seq, ask: "New private Post" }, pass);
        await runner.drain();
      } else if (followUp) {
        await provider.call(
          "say",
          { job, text: "New private Post", ...(mode !== "say-private" ? { articleStyles: ["idea", "short-paragraphs"] } : {}) },
          mode === "say-pass" ? pass : owner,
        );
        await runner.drain();
      }
      if (confirm) {
        if (mode === "steer-pass") await provider.call("say", { job, text: "Use the slides" }, pass);
        if (mode === "start-pass") {
          const home = { bot: "pol", owner: RESIDENT, continueBot: true };
          expect(await provider.call("start", { ...home, ask: "Use the slides" }, pass)).toMatchObject({ job });
          expect(await provider.call("start", { ...home, ask: "Check the facts" }, owner)).toMatchObject({ job });
        }
        await provider.call("approve", { job, callId: "ready", allow: true, input: "Yes" }, mode === "approve-pass" ? pass : owner);
        await runner.drain();
      }
      const res = store
        .eventsAfter(String(job), 0)
        .filter((e) => e.kind === "tool_result")
        .map((e) => JSON.parse(e.data))
        .find((entry) => entry.tool === "event_materials");
      if (mode === "published-delegated") {
        expect(res?.isError).toBe(true);
        expect(store.recapHistory(CITY, RESIDENT)).toHaveLength(0);
        return;
      }
      if (personal) {
        expect(res?.result?.draft?.job, JSON.stringify(res)).toBeTruthy();
        if (waiting) {
          const childId = res.result.draft.job;
          expect(res.result.draft).toMatchObject({
            state: "queued",
            waitingFor: mode === "wait-files" ? "missing_files" : mode === "wait-gap" ? "incomplete_audio" : "missing_recording",
          });
          expect(store.getJob(childId)).toMatchObject({ state: "queued", queuedRoutine: true, tokensUsed: 0 });
          expect((await provider.call("get", { job: childId }, owner)).pollMs).toBe(15000);
          if (mode === "wait-repeat") {
            const receipts = store
              .eventsAfter(job, 0)
              .filter((entry) => entry.kind === "tool_result")
              .map((entry) => JSON.parse(entry.data))
              .filter((entry) => entry.tool === "event_materials");
            expect(receipts.map((entry) => entry.result.draft.job)).toEqual([childId, childId]);
          }
          expect(articlePrompts).toHaveLength(0);
          if (mode !== "wait-repeat") advance(90_000);
          await runner.drain();
          expect(store.getJob(childId)?.state).toBe("queued");
          expect(articlePrompts).toHaveLength(0);
          if (mode === "wait-restart") {
            runner.dispose();
            sandbox = newSandbox();
            const reopened = openStore();
            const restarted = agentProvider({
              ...settings,
              store: reopened,
              tools: new ToolRegistry(
                createBuiltinTools({ storage, store: reopened, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs }),
              ),
            });
            runner = restarted.runner;
            vm.attach(restarted.gate);
            await runner.drain();
            expect(store.getJob(childId)?.state).toBe("queued");
          }
          let reissued: string | undefined;
          if (mode === "wait-stop" || mode === "wait-reissue") runner.stop(RESIDENT, childId);
          if (mode === "wait-reissue") {
            await provider.call("say", { job, text: store.getJob(job)?.ask ?? "" }, owner);
            await runner.drain();
            const receipt = store
              .eventsAfter(job, 0)
              .filter((entry) => entry.kind === "tool_result")
              .map((entry) => JSON.parse(entry.data))
              .find((entry) => entry.callId === "reissue");
            reissued = receipt?.result?.draft?.job;
            expect(reissued).toBeTruthy();
            expect(reissued).not.toBe(childId);
            expect(store.getJob(reissued ?? "")?.state).toBe("queued");
          }
          if (mode === "wait-revoke") authorized = false;
          if (empty) {
            await deck();
            await scene();
          }
          if (mode === "wait-files") writeRawBlob(dir, deckBytes);
          else if (mode !== "wait-repeat") await recording();
          if (mode === "wait-ambiguous") await recording("another");
          advance(90_000);
          await runner.drain();
          advance(90_000);
          await runner.drain();
          if (mode === "wait-stop" || mode === "wait-revoke" || mode === "wait-ambiguous") {
            expect(["failed", "stopped"]).toContain(store.getJob(childId)?.state);
            expect(articlePrompts).toHaveLength(0);
            return;
          }
          expect(store.recapHistory(CITY, RESIDENT)).toHaveLength(1);
          expect(translations, store.getJob(childId)?.error).toBe(2);
          if (reissued) {
            expect(store.getJob(childId)).toMatchObject({ state: "stopped", tokensUsed: 0, deliverables: [] });
            expect(store.getJob(reissued)?.state).toBe("done");
            expect(store.getJob(reissued)?.deliverables).toHaveLength(1);
            return;
          }
        }
        const child = store.getJob(res.result.draft.job);
        expect(
          child,
          JSON.stringify(
            store
              .eventsAfter(res.result.draft.job, 0)
              .filter((e) => e.kind === "tool_result")
              .slice(-2),
          ).slice(-800),
        ).toMatchObject({ owner: RESIDENT, bot: "pol", profile: "writing", state: "done" });
        expect(child?.deliverables).toHaveLength(1);
        const articleVm = [...vm.vmDirs.values()].find(({ workspace }) => existsSync(join(workspace, "inputs", "session.json")));
        if (!articleVm) throw new Error("No article workspace");
        expect(readFileSync(join(articleVm.workspace, "MEMORY.md"), "utf8")).toBe("# MEMORY.md\n");
        expect(readFileSync(join(articleVm.workspace, ".pol", "MEMORY.md"), "utf8")).toBe("# MEMORY.md\n");
        expect(existsSync(join(articleVm.workspace, ".pol", "bot-skills", "secret", "SKILL.md"))).toBe(false);
        expect(articlePrompts.length).toBeGreaterThan(0);
        expect(articlePrompts[0]).toContain(brief);
        if (mode === "child-pass") expect(articlePrompts.length).toBeGreaterThan(1);
        for (const [index, prompt] of articlePrompts.entries()) {
          expect(prompt).not.toMatch(/Private user fact|Private title|Private skill|Open with a speaker example/);
          expect(prompt).not.toContain("Private project");
          if (mode === "project-styles") {
            expect(prompt).toContain("an example from the speaker");
            expect(prompt).toContain("exact, attributable");
            expect(prompt).toContain("short paragraphs");
            expect(prompt).toContain("current brief takes precedence");
          } else if (mode === "styles" || mode === "say-styles") {
            expect(prompt).toContain(mode === "styles" ? "a question" : "the main idea");
            expect(prompt).toContain(mode === "styles" ? "section headings" : "short paragraphs");
            expect(prompt).not.toContain("an example from the speaker");
          } else if (
            waiting ||
            mode === "private" ||
            mode === "published" ||
            mode === "say-private" ||
            (mode === "child-pass" && index === 0)
          ) {
            expect(prompt).toContain("Preferred opening");
            expect(prompt).toContain("an example from the speaker");
            expect(prompt).toContain("current brief takes precedence");
          } else {
            expect(prompt).not.toMatch(/Preferred opening|section headings|Prefer short paragraphs/);
          }
        }
        expect(JSON.parse(child?.deliverables[0]?.body ?? "{}")).toMatchObject({
          lang: "zh-Hans",
          captions: [{ t: 1000 }],
          captionTracks: [{ lang: "en" }, { lang: "th" }],
        });
        expect(JSON.parse(store.recapTrigger(res.result.draft.job) ?? "{}")).toMatchObject({
          parentJob: job,
          manual: true,
          article: { language: "zh-Hans", subtitleLanguages: ["en", "th"] },
          recap: { event, reviewOnly: true },
        });
        if (["styles", "project-styles", "private", "revoked", "published"].includes(mode)) {
          expect(articlePrompts).toHaveLength(mode === "private" ? 3 : 2);
          if (mode === "private") {
            expect(reviewAttempts).toBe(2);
            expect(articlePrompts[1]).toContain("Revise and resubmit");
            expect(child?.deliverables[0]?.body).not.toContain("99%");
          }
          expect(translations).toBe(2);
          expect(store.recapHistory(CITY, RESIDENT)).toHaveLength(1);
        }
        if (mode === "published") {
          const opts = { city: CITY, storage, now: now(), is: (who: string | undefined) => who === RESIDENT };
          expect((await eventMaterials(opts)).items[0]).toMatchObject({ ready: false, status: "published" });
          expect((await eventMaterials(opts, { missingOnly: true })).items).toHaveLength(0);
          expect(await runner.findDraftSource({ owner: RESIDENT, id: "rule", prompt: "*" }, 0, 0, now(), true)).toBeUndefined();
          const source = store.recap(res.result.draft.job);
          if (!source) throw new Error("Missing private draft source");
          expect(await recapStillPublic(opts, source, "delivery")).toBe(false);
          await put("arc/mark", `${RESIDENT}~stage-rec`, { to: "hide" });
          expect(await recapStillPublic({ ...opts, now: now() }, source, "privateDraft")).toBe(false);
        }
        expect(store.getBotHead(CITY, RESIDENT, "pol")?.homeJobId).toEqual(mode === "project-styles" ? undefined : job);
        return;
      }
      expect(res?.result?.staged?.deckPath).toBe("/workspace/inputs/deck.pptx");
      expect(res?.result?.staged?.photoCount).toBe(1);
      expect(res?.result?.staged?.transcriptPath).toBe("/workspace/inputs/transcript.txt");
    },
  );
});
