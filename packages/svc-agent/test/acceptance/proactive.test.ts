import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { transcriptBytes } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { deliver, Storage as HostStorage, type Stat, staticKeys } from "@pol/host";
import { KeyState, memoryQuota, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  Cid,
  createGenesis,
  nextAt,
  RAW,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  type ServiceClient,
  secretKeySigner,
  signRecord,
  sortPrev,
  toHex,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { type CityRecordSigner, createBuiltinTools, ToolRegistry } from "../../src/index.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { ToolsPolicy } from "../../src/tools-policy.ts";
import { SAMPLE_M4A, SAMPLE_PNG } from "../fixtures/event-media.ts";

const ANNA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const SITE = "https://garden.example";
const HOOK = "https://hooks.example/notify/abc";
const SECRET_LINE = "The door code is 4471 and Ming's diagnosis stays private.";
const HOUR = 3_600_000;
const DAY_ZERO = Date.UTC(2026, 11, 14, 10, 0);

type Turn = (req: AgentChatRequest) => AgentChatAnswer | Promise<AgentChatAnswer>;

const usage = { inputTokens: 6, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 10, usage, cut: false });
const call = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 12,
  usage,
  cut: false,
});

async function signedCity(root: string, now: () => number) {
  const storage = new HostStorage(root, { now });
  const citySigner_ = secretKeySigner(randomSecretKey());
  const residentSigner = secretKeySigner(randomSecretKey());
  const { did: city } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [citySigner_.pub] });
  const { did: resident } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [residentSigner.pub],
  });
  const keys = staticKeys({ [city]: [citySigner_.pub], [resident]: [residentSigner.pub] });
  const signerOf = (by: string) => (by === city ? citySigner_ : residentSigner);
  const writeAs = async (by: string, type: string, key: string, body: ValueMap | null): Promise<{ stat: Stat; cid?: Cid }> => {
    const held = storage.existing(by)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const ref = body === null ? null : bodyCid(body);
    const signed = await signRecord(
      {
        by,
        to: city,
        type,
        key,
        at: nextAt(
          now(),
          current.map((r) => r.header.at),
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: ref,
      },
      signerOf(by),
    );
    const cid = recordCid(signed);
    const res = await deliver({ storage, keys }, { recs: [signed], blocks: ref && body ? { [ref.toString()]: body } : {} });
    const stat = res[cid.toString()] ?? "bad";
    return stat === "ok" ? { stat, cid } : { stat };
  };
  const blob = (bytes: Uint8Array) => {
    const cid = Cid.of(RAW, bytes);
    const target = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(`${target}.tmp`, bytes);
    renameSync(`${target}.tmp`, target);
    return { cid: cid.toString(), size: bytes.byteLength };
  };
  const citySigner: CityRecordSigner = {
    putRecord: (type, key, body) => writeAs(city, type, key, body),
    remove: (type, key) => writeAs(city, type, key, null),
  };
  await writeAs(city, "city/role", "res-1", { who: resident, kind: "resident", ok: true });
  const write = (type: string, key: string, body: ValueMap) => writeAs(resident, type, key, body);
  return { storage, city, resident, write, blob, citySigner };
}

interface MountOptions {
  readonly turns?: Turn[];
  readonly config?: Record<string, unknown>;
  readonly at?: number;
}

async function mount(o: MountOptions = {}) {
  const root = mkdtempSync(join(tmpdir(), "pol-proactive-"));
  let clock = o.at ?? DAY_ZERO;
  const now = () => clock;
  const { storage, city, resident, write, blob, citySigner } = await signedCity(root, now);
  const coordinators = new Set([ANNA, BEN]);
  const is = (did: string | undefined, who: Who) => did !== undefined && (who === "coordinator" ? coordinators.has(did) : true);
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), now);
  const registry = new ToolRegistry(
    createBuiltinTools({ storage, store, citySigner, is, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }),
  );
  const policy = new ToolsPolicy({
    registry,
    is,
    currentCid: (owner, type, key) => storage.existing(owner)?.current(type, key)?.cid.toString() ?? null,
    now,
  });
  const seen: AgentChatRequest[] = [];
  const turns = o.turns ?? [];
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(req) {
      seen.push(req);
      const turn = turns[seen.length - 1];
      if (!turn) throw new Error(`unexpected model call ${seen.length}`);
      return turn(req);
    },
  };
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  const config = Config({ ...o.config });
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const { provider, runner, engine, proactive } = agentProvider({
    city,
    store,
    agentDb,
    agentTools: policy,
    storage,
    citySigner,
    config,
    meter,
    tools: registry,
    keys: new KeyState("mock-proactive"),
    is,
    getSandbox: () => undefined,
    getCitySite: () => SITE,
    postNotice: async (url, body) => {
      posts.push({ url, body: { ...body } });
      return true;
    },
    completer,
    now,
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = (asker: string) =>
    ({ call: (name: string, input: ValueMap) => provider.call(name, input, { asker, to: city }) }) as unknown as ServiceClient<
      typeof description
    >;
  const audio = blob(SAMPLE_M4A);
  const picture = blob(SAMPLE_PNG);
  const talk = async (key: string, title: string, transcript = "Pipelined quorum certificates cut commit latency.") => {
    const start = clock - 3 * HOUR;
    const end = clock - 2 * HOUR;
    const tx = blob(transcriptBytes({ segs: [{ t: 1000, d: 3000, sp: "0", text: transcript }] }));
    await write("ev/event", key, { title, start, end, place: "Hall", about: "A talk." });
    await write("tape/take", key, {
      event: `${resident}~${key}`,
      title: "Recording",
      start,
      end,
      text: { file: tx.cid, size: tx.size },
      parts: [{ n: 0, t0: 0, dur: 60_000, file: audio.cid, size: audio.size, mime: "audio/mp4", lv: "12" }],
    });
    await write("arc/deck", key, { title: "Slides", event: `${resident}~${key}`, pages: 1, files: [{ ...picture, type: "image/png" }] });
  };
  const items = async (asker = ANNA) => (await client(asker).call("item-list", { scope: "city" })).items;
  return {
    city,
    resident,
    coordinators,
    agentDb,
    engine,
    proactive,
    client,
    seen,
    posts,
    write,
    blob,
    talk,
    items,
    advance: (ms: number) => {
      clock += ms;
    },
    setClock: (at: number) => {
      clock = at;
    },
  };
}

const events = (got: { events: readonly { kind: string; data: string }[] }, kind: string) =>
  got.events.filter((ev) => ev.kind === kind).map((ev) => JSON.parse(ev.data) as Record<string, unknown>);

test("a finished talk becomes one shared recap item; A claims and drafts, B edits and confirms the publish, and the item closes", async () => {
  const h = await mount({
    turns: [
      () =>
        call("d1", "propose_draft", {
          type: "arc/item",
          key: "bft-recap",
          summary: "Recap of the BFT talk",
          body: { title: "Sub-second BFT finality, explained", text: "Pipelined quorum certificates cut commit latency." },
        }),
      () => call("p1", "publish_city_archive", { title: "Sub-second BFT finality, explained", text: "Draft text", key: "bft-recap" }),
      () => say("Published the recap."),
    ],
  });
  await h.talk("bft", "Sub-Second BFT Finality");
  await h.proactive.sweep();
  await h.proactive.sweep();
  expect(h.seen).toHaveLength(0);
  const [card] = await h.items(ANNA);
  expect(await h.items(ANNA)).toHaveLength(1);
  expect(card).toMatchObject({ scope: "city", kind: "event_recap", state: "new", title: "Write up “Sub-Second BFT Finality”" });
  expect(JSON.parse(String(card?.about))).toMatchObject({ event: `${h.resident}~bft`, recordings: 1, decks: 1 });
  expect(await h.items(BEN)).toEqual(await h.items(ANNA));
  if (!card) throw new Error("missing card");

  const claimed = await h.client(ANNA).call("item-action", { id: card.id, action: "claim", expectedVersion: card.version });
  expect(claimed.item).toMatchObject({ state: "doing", assignee: ANNA });
  expect((await h.items(BEN))[0]).toMatchObject({ state: "doing", assignee: ANNA });
  await expect(h.client(BEN).call("start", { scope: "city", itemId: card.id, ask: "Write it up" })).rejects.toMatchObject({
    word: "conflict",
  });

  const started = await h.client(ANNA).call("start", { scope: "city", itemId: card.id, ask: "Draft the recap and publish it" });
  expect(started).toMatchObject({ scope: "city", itemId: card.id });
  await vi.waitFor(async () => expect((await h.client(BEN).call("get", { job: started.job })).state).toBe("waiting_approval"));
  const again = await h.client(BEN).call("start", { scope: "city", itemId: card.id, ask: "Write it up" });
  expect(again.job).toBe(started.job);
  expect(h.agentDb.listJobs(h.city, h.city, 10)).toHaveLength(1);
  expect(String(h.seen[0]?.messages.find((m) => m.role === "user" && String(m.content).includes("[City item"))?.content)).toContain(
    card.id,
  );

  const inReview = (await h.items(BEN))[0];
  expect(inReview).toMatchObject({ state: "review", assignee: ANNA, job: started.job });
  const drafts = JSON.parse(String(inReview?.outputs)) as Record<string, unknown>[];
  expect(drafts).toEqual([expect.objectContaining({ kind: "draft", tool: "propose_draft", job: started.job, by: ANNA })]);

  const waiting = await h.client(BEN).call("get", { job: started.job });
  expect(waiting.pending).toMatchObject({ callId: "p1", tool: "publish_city_archive" });
  const edited = JSON.stringify({ title: "BFT finality in one page", text: "Edited by Ben.", key: "bft-recap" });
  await h.client(BEN).call("approve", { job: started.job, callId: "p1", allow: true, input: edited });
  await h.engine.idle();
  const done = await h.client(ANNA).call("get", { job: started.job });
  expect(done.state).toBe("done");
  expect(events(done, "approval_res")).toEqual([expect.objectContaining({ callId: "p1", allow: true, by: BEN })]);
  expect(events(done, "tool_result").at(-1)).toMatchObject({ tool: "publish_city_archive", status: "ok" });

  const closed = (await h.items(ANNA))[0];
  expect(closed).toMatchObject({ state: "done" });
  expect(JSON.parse(String(closed?.outputs)).at(-1)).toMatchObject({ kind: "published", tool: "publish_city_archive", approvedBy: BEN });
  await h.proactive.sweep();
  expect(await h.items(ANNA)).toEqual([closed]);
});

test("a dismissed item stays silent through repeated sweeps and wakes once when the material changes", async () => {
  const h = await mount();
  await h.talk("garden", "Garden Day");
  await h.proactive.sweep();
  const [item] = await h.items();
  if (!item) throw new Error("missing item");
  const dismissed = await h.client(BEN).call("item-action", { id: item.id, action: "dismiss", expectedVersion: item.version });
  expect(dismissed.item.state).toBe("dismissed");

  for (let i = 0; i < 3; i++) await h.proactive.sweep();
  expect(await h.items()).toEqual([dismissed.item]);

  await h.write("arc/file", "garden-photo", {
    title: "Group photo",
    kind: "image",
    event: `${h.resident}~garden`,
    file: { ...h.blob(new Uint8Array([...SAMPLE_PNG, 0])), type: "image/png" },
  });
  const woken = await h.proactive.sweep();
  expect(woken.map((row) => row.id)).toEqual([item.id]);
  const [back] = await h.items();
  expect(back).toMatchObject({ id: item.id, state: "new", kind: "event_recap" });
  expect(back?.assignee).toBeUndefined();
  expect(await h.items()).toHaveLength(1);
  await h.proactive.sweep();
  expect((await h.items())[0]?.version).toBe(back?.version);
});

test("a daily check stays silent on an empty day, raises one notice when there is news, and stops when its creator steps down", async () => {
  let upcoming = false;
  const h = await mount({
    config: { notifyWebhook: HOOK },
    turns: [
      () => say("Nothing needs attention today."),
      () =>
        upcoming
          ? call("r1", "raise_city_item", {
              title: "Book the hall for Friday's talk",
              summary: "The talk on Friday has no room yet.",
              key: "fri",
            })
          : say("Nothing."),
      () => say("Raised one item."),
    ],
  });
  const { routine } = await h.client(ANNA).call("routine-save", {
    bot: "city-default",
    name: "Morning check",
    prompt: "Check upcoming events for anything coordinators must fix.",
    schedule: "daily:09:00",
    timezone: "UTC",
    notifyChannel: "webhook",
  });
  expect(routine).toMatchObject({ owner: h.city, creatorDid: ANNA, notifyChannel: "webhook", enabled: true });
  await expect(
    h
      .client("did:zu:dddddddddddddddddddddddd")
      .call("routine-save", { bot: "city-default", name: "x", prompt: "y", schedule: "daily:09:00" }),
  ).rejects.toMatchObject({ word: "deny" });

  const [quiet] = await h.proactive.fireDueRoutines();
  expect(quiet).toMatchObject({ check: "silent", state: "done" });
  expect(await h.proactive.fireDueRoutines()).toEqual([]);
  expect(await h.items()).toEqual([]);
  expect(h.posts).toEqual([]);
  const offered = h.seen[0]?.tools?.map((tool) => tool.function.name) ?? [];
  expect(offered).toContain("raise_city_item");
  expect(offered).toContain("search_records");
  expect(offered).not.toContain("publish_city_notice");
  expect(offered).not.toContain("propose_draft");
  expect(offered).not.toContain("sandbox_run");
  const silentJob = h.agentDb.getJob(String(quiet?.job));
  expect(silentJob).toMatchObject({ askerDid: ANNA, payerDid: h.city, vmUsedMs: 0 });

  h.advance(24 * HOUR);
  upcoming = true;
  const [acted] = await h.proactive.fireDueRoutines();
  expect(acted).toMatchObject({ check: "acted", state: "done" });
  const notices = await h.items();
  expect(notices).toEqual([expect.objectContaining({ kind: "scheduled_notice", state: "new", title: "Book the hall for Friday's talk" })]);
  expect(h.posts).toHaveLength(1);
  const listed = (await h.client(BEN).call("routine-list", { bot: "city-default" })).routines;
  expect(listed[0]).toMatchObject({ lastCheckStatus: "acted", lastStatus: "done", enabled: true });

  h.coordinators.delete(ANNA);
  h.advance(24 * HOUR);
  const calls = h.seen.length;
  const [denied] = await h.proactive.fireDueRoutines();
  expect(denied).toMatchObject({ state: "denied" });
  expect(h.seen).toHaveLength(calls);
  expect((await h.client(BEN).call("routine-list", { bot: "city-default" })).routines[0]).toMatchObject({
    enabled: false,
    lastStatus: "denied",
  });
  h.advance(24 * HOUR);
  expect(await h.proactive.fireDueRoutines()).toEqual([]);
});

test("the webhook waits out quiet hours and then sends only a title, a short summary and a Pol link", async () => {
  const h = await mount({
    config: { notifyWebhook: HOOK, notifyQuietHours: "22:00-08:00", notifyTimezone: "UTC" },
    at: Date.UTC(2026, 11, 14, 23, 0),
  });
  await h.talk("night", "Night Talk", SECRET_LINE);
  await h.proactive.sweep();
  expect(await h.items()).toHaveLength(1);
  expect(h.posts).toEqual([]);

  h.setClock(Date.UTC(2026, 11, 15, 7, 59));
  await h.proactive.sweep();
  expect(h.posts).toEqual([]);
  h.setClock(Date.UTC(2026, 11, 15, 8, 0));
  await h.proactive.sweep();
  const [item] = await h.items();
  expect(h.posts).toEqual([
    {
      url: HOOK,
      body: {
        title: "Write up “Night Talk”",
        summary: "1 recording, 1 slide deck, 0 photos in the archive, and no article yet.",
        link: `${SITE}/demos?item=${item?.id}`,
      },
    },
  ]);

  h.setClock(Date.UTC(2026, 11, 15, 14, 0));
  await h.talk("day", "Day Talk", SECRET_LINE);
  await h.proactive.sweep();
  expect(h.posts).toHaveLength(2);
  expect(Object.keys(h.posts[1]?.body ?? {}).sort()).toEqual(["link", "summary", "title"]);
  const wire = JSON.stringify(h.posts);
  expect(wire).not.toContain("4471");
  expect(wire).not.toContain("diagnosis");
  expect(wire).not.toContain(h.city);
  await h.proactive.sweep();
  expect(h.posts).toHaveLength(2);
});

test("two coordinators claiming the same version: one wins, the other gets conflict and sees the winner", async () => {
  const h = await mount();
  await h.talk("clash", "Clash Talk");
  await h.proactive.sweep();
  const [item] = await h.items();
  if (!item) throw new Error("missing item");
  const results = await Promise.allSettled(
    [ANNA, BEN].map((who) => h.client(who).call("item-action", { id: item.id, action: "claim", expectedVersion: item.version })),
  );
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
  expect(won).toHaveLength(1);
  expect(lost).toHaveLength(1);
  expect(lost[0]?.reason).toMatchObject({ word: "conflict" });
  const winner = won[0]?.status === "fulfilled" ? won[0].value.item.assignee : undefined;
  expect([ANNA, BEN]).toContain(winner);
  expect((await h.items(winner === ANNA ? BEN : ANNA))[0]).toMatchObject({
    state: "doing",
    assignee: winner,
    version: Number(item.version) + 1,
  });
});

test("an event within 24 hours missing details and a city job waiting for approval each raise one item, and settle when fixed", async () => {
  const h = await mount({
    turns: [() => call("n1", "publish_city_notice", { title: "Garden day", text: "Sunday 10am at the plaza." }), () => say("Posted.")],
  });
  const start = DAY_ZERO + 5 * HOUR;
  await h.write("ev/event", "soon", { title: "Soon Meetup", start, end: start + HOUR, place: "", about: "" });
  await h.write("ev/event", "later", {
    title: "Later Meetup",
    start: start + 3 * 24 * HOUR,
    end: start + 3 * 24 * HOUR + HOUR,
    place: "",
    about: "",
  });
  const { job } = await h.client(ANNA).call("start", { scope: "city", ask: "Announce garden day" });
  await vi.waitFor(async () => expect((await h.client(ANNA).call("get", { job })).state).toBe("waiting_approval"));
  await h.proactive.sweep();
  const byKind = Object.fromEntries((await h.items()).map((item) => [item.kind, item]));
  expect(Object.keys(byKind).sort()).toEqual(["event_preflight", "pending_review"]);
  expect(JSON.parse(String(byKind.event_preflight?.about))).toMatchObject({
    event: `${h.resident}~soon`,
    missing: ["place", "about", "cover"],
  });
  expect(byKind.pending_review).toMatchObject({ title: "Approve: Approve publish_city_notice" });
  expect(JSON.parse(String(byKind.pending_review?.about))).toMatchObject({ job, state: "waiting_approval" });

  await h.write("ev/event", "soon", {
    title: "Soon Meetup",
    start,
    end: start + HOUR,
    place: "Hall",
    about: "Bring snacks.",
    cover: "leaf",
  });
  await h.client(BEN).call("approve", { job, callId: "n1", allow: true });
  await h.engine.idle();
  await h.proactive.sweep();
  expect((await h.items()).map((item) => [item.kind, item.state]).sort()).toEqual([
    ["event_preflight", "done"],
    ["pending_review", "done"],
  ]);
});
