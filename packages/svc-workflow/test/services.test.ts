import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CityWorkReceipt, CityWorkService } from "@pol/svc-city-mcp";
import { memoryLimits, Quota, QuotaLedger, SvcFailure } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { CityBoard } from "../src/board.ts";
import { workflowProvider } from "../src/index.ts";
import { openKernel } from "../src/kernel/index.ts";
import { hash } from "../src/rules.ts";
import type { ServiceDriver } from "../src/services.ts";
import { RegistryStore } from "../src/store.ts";
import { AgentStore, createCityWork } from "./work-fixture.ts";

async function setup(batchSpend = 400) {
  const dir = mkdtempSync(join(tmpdir(), "city-commission-"));
  const store = await AgentStore.open(":memory:");
  const roster = store.rosters.forCity("city");
  const saved = new Map<string, CityWorkReceipt>();
  const seen: string[] = [];
  const learned: string[] = [];
  let authorized: (() => boolean) | undefined;
  const agents: CityWorkService = {
    persist: async () => {},
    primary: () => undefined,
    primaryBinding: () => undefined,
    get: (id) => saved.get(id),
    stop: (id) => saved.get(id),
    acceptPractice: (id) => {
      learned.push(id);
    },
    submit(input) {
      authorized = input.authorized;
      expect(input.practice).toBe("record");
      expect(input.authorized?.()).toBe(true);
      expect(input.budgetMicros).toBe(500 - seen.length * batchSpend);
      expect(input.prompt).toContain("chunk");
      const { requestId: id, agentId } = input;
      expect(saved.has(id)).toBe(false);
      const r: CityWorkReceipt = {
        requestId: id,
        agentId,
        owner: "city",
        payer: "city",
        city: "city",
        task: id,
        job: id,
        state: "running",
        text: "",
        spent: 0,
        held: 50,
        pending: 1,
        unresolved: 0,
        attempts: 1,
        tokens: 0,
      };
      seen.push(id);
      saved.set(id, r);
      return r;
    },
  };
  let installed = false,
    publicData = true,
    complete = false;
  const item = { href: "/archive/b/demo", lang: "th", title: "Talk", version: "v1", complete: false };
  let offer = (_: typeof item) => false;
  const driver: ServiceDriver = {
    id: "translation",
    name: "Replay subtitles",
    manage(fn) {
      offer = fn;
      return () => {};
    },
    enable() {
      installed = true;
    },
    async request(href, language) {
      return publicData && href === item.href && language === "th" ? { ...item, complete } : undefined;
    },
    async step(_, answers, allowed) {
      if (!publicData || !allowed()) return { kind: "blocked" };
      if (!answers.length) return { kind: "next", prompt: "Translate one chunk" };
      if (answers[0] !== "translated") return { kind: "blocked" };
      complete = true;
      return { kind: "done" };
    },
  };
  const people = ["lead"];
  const open = () =>
    new CityBoard({
      city: "city",
      store: new RegistryStore(join(dir, "board.db"), "city"),
      kernel: openKernel(join(dir, "workflow.db"), "city"),
      agents,
      roster,
      services: [driver],
      replay: {
        manage: () => () => {},
        scan: async () => [],
        attach: async () => {
          throw Error();
        },
      },
      coordinators: () => people,
      now: () => 500000000,
    });
  let board = open();
  onTestFinished(async () => {
    board.close();
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const request = { href: item.href, service: "translation", language: item.lang, requestId: "my-request" };
  const config = {
    action: "saveService",
    id: "translation",
    revision: 0,
    service: { agentId: "replay", budgetMicros: 500, monthlyMicros: 500 },
  };
  const enable = { action: "enableService", id: "translation", revision: 1, confirmed: true };
  function activate() {
    for (const forbidden of ["recap", "feed"]) {
      expect(() => board.act("lead", `reject-${forbidden}`, { ...config, service: { ...config.service, agentId: forbidden } })).toThrow(
        /Choose an active Bot/,
      );
    }
    board.act("lead", "save", config);
    expect(board.services.directory()).toEqual([]);
    expect(() => board.act("lead", "invalid", { ...enable, confirmed: false })).toThrow();
    board.act("lead", "enable", enable);
    expect(installed).toBe(true);
  }
  function finish() {
    const r = saved.get(seen.at(-1) ?? "");
    if (!r) throw Error("Missing job");
    Object.assign(r, { text: "translated", state: "done", pending: 0, held: 0, spent: batchSpend });
  }
  return {
    get board() {
      return board;
    },
    driver,
    agents,
    allowed: () => authorized?.(),
    remove: () => {
      complete = false;
    },
    config,
    enable,
    activate,
    finish,
    saved,
    seen,
    learned,
    request,
    people,
    offer: () => offer(item),
    hide: () => {
      publicData = false;
    },
    restart() {
      board.close();
      board = open();
    },
  };
}
test("two residents and the public sweep share work across a restart; receipts stay private", async () => {
  const s = await setup();
  s.activate();
  const a = await s.board.services.commission("a", s.request, "first");
  const b = await s.board.services.commission("b", s.request, "second");
  expect(a.id).not.toBe(b.id);
  expect(s.offer()).toBe(true);
  expect(s.board.services.progress("a", { id: b.id })).toEqual([]);
  expect(() => s.board.services.withdraw("a", b.id)).toThrow();
  expect(s.board.services.withdraw("a", a.id).status).toBe("withdrawn");
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
  s.restart();
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
  s.finish();
  await s.board.tick();
  await s.board.tick();
  expect(s.board.services.progress("b", { job: "second" })).toMatchObject([{ status: "completed", href: s.request.href }]);
  expect(s.board.services.progress("a", {})).toMatchObject([{ status: "withdrawn" }]);
  expect(s.board.snapshot("lead").services).toMatchObject([{ spent: 400, held: 0 }]);
  expect(s.learned).toEqual(s.seen);
  await s.board.services.commission("c", s.request);
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
});
test("authorizations, mismatched request IDs and hidden materials fail closed", async () => {
  const s = await setup();
  await expect(s.board.services.commission("a", s.request)).rejects.toThrow();
  s.activate();
  await s.board.services.commission("a", s.request);
  await expect(s.board.services.commission("a", { ...s.request, language: "de" })).rejects.toThrow();
  s.hide();
  await s.board.tick();
  expect(s.seen).toEqual([]);
  expect(s.board.snapshot("lead").tasks[0]?.status).toBe("needs_attention");
});
test("a lost receipt cannot start a second paid attempt or teach a Bot", async () => {
  const s = await setup();
  s.activate();
  s.offer();
  await s.board.tick();
  s.saved.clear();
  s.restart();
  await s.board.tick();
  s.offer();
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
  expect(s.learned).toEqual([]);
  expect(s.board.snapshot("lead").tasks[0]?.status).toBe("needs_attention");
});
test("personal service access does not allow reading the Board or acting through a pass", async () => {
  const s = await setup();
  s.activate();
  const api = workflowProvider(
    "city",
    (who) => who === "lead",
    () => s.board.snapshot("lead"),
    s.board.services,
    (who) => who === "resident",
  );
  const user = { asker: "resident", to: "city" };
  await expect(api.call("snapshot", {}, user)).rejects.toThrow();
  await expect(api.call("directory", {}, user)).resolves.toMatchObject({ services: [{ id: "translation" }] });
  await expect(api.call("commission", s.request, { ...user, holder: "third" })).rejects.toThrow();
  await expect(api.call("commission", s.request, user)).resolves.toMatchObject({ receipt: { status: "queued" } });
});

test("busy before admission leaves the same batch queued and unsettled amounts stay reserved", async () => {
  const s = await setup();
  s.activate();
  s.offer();
  const submit = s.agents.submit;
  s.agents.submit = () => {
    throw new SvcFailure("busy");
  };
  await s.board.tick();
  expect(s.board.snapshot("lead").tasks[0]?.status).toBe("queued");
  s.agents.submit = submit;
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
  expect(s.board.snapshot("lead").services?.[0]?.held).toBe(51);
  s.finish();
  await s.board.tick();
  expect(s.board.snapshot("lead").tasks[0]?.status).toBe("completed");
  s.remove();
  await expect(s.board.services.commission("b", s.request)).resolves.toMatchObject({ status: "needs_attention", href: "" });
  await s.board.tick();
  expect(s.seen).toHaveLength(1);
});
test("pause settles approved work without publishing or learning until resumed", async () => {
  const s = await setup();
  s.activate();
  s.offer();
  await s.board.tick();
  s.board.act("lead", "pause", { action: "pauseService", id: "translation", revision: 2 });
  expect(s.allowed()).toBe(true);
  expect(s.board.services.directory()).toEqual([]);
  s.finish();
  await s.board.tick();
  expect(s.learned).toEqual([]);
  expect(s.board.snapshot("lead").services?.[0]?.spent).toBe(400);
  s.board.act("lead", "resume", { action: "resumeService", id: "translation", revision: 3, confirmed: true });
  await s.board.tick();
  expect(s.learned).toEqual(s.seen);
  expect(s.seen).toHaveLength(1);
});
test("revoked work stays terminated, a fresh mandate can take unstarted work and late receipts only settle", async () => {
  const s = await setup();
  s.activate();
  const old = await s.board.services.commission("a", s.request);
  const revoke = { action: "revokeService", id: "translation", revision: 2, confirmed: true };
  s.board.act("lead", "revoke", revoke);
  s.board.act("lead", "new", { ...s.config, revision: 3 });
  s.board.act("lead", "again", { ...s.enable, revision: 4 });
  const next = await s.board.services.commission("b", s.request);
  expect(next.status).toBe("queued");
  expect(s.board.services.progress("a", { id: old.id })[0]?.status).toBe("terminated");
  await s.board.tick();
  s.board.act("lead", "end", { ...revoke, revision: 5 });
  expect(s.allowed()).toBe(false);
  s.finish();
  await s.board.tick();
  expect(s.learned).toEqual([]);
  expect(s.board.services.progress("b", { id: next.id })[0]?.status).toBe("terminated");
  expect(s.board.snapshot("lead").services?.[0]?.spent).toBe(400);
});

test("two verified batches share one remaining review budget and a failed review never reopens delivery", async () => {
  const s = await setup(100);
  s.driver.step = async (_, answers) => (answers.length < 2 ? { kind: "next", prompt: "Translate chunk" } : { kind: "done" });
  const reviews: Parameters<NonNullable<CityWorkService["reviewPractice"]>>[0][] = [];
  s.agents.reviewPractice = (input) => {
    reviews.push(input);
    const { requestId } = input;
    const first = s.saved.get(s.seen[0] ?? "");
    if (!first) throw Error("Missing batch");
    const pending = {
      ...first,
      requestId,
      job: requestId,
      task: requestId,
      spent: 0,
      held: 80,
      text: "",
      state: "running" as const,
    };
    s.saved.set(requestId, pending);
    return pending;
  };
  s.activate();
  const ticket = await s.board.services.commission("a", s.request);
  await s.board.tick();
  s.finish();
  await s.board.tick();
  expect(s.seen).toHaveLength(2);
  expect(reviews).toEqual([]);
  s.finish();
  await s.board.tick();
  expect(reviews).toMatchObject([{ sourceIds: s.seen, agentId: "replay", budgetMicros: 300 }]);
  const review = reviews[0];
  if (!review) throw Error("Missing review");
  expect(review.authorized()).toBe(true);
  expect(s.board.services.progress("a", { id: ticket.id })).toMatchObject([{ status: "completed", href: s.request.href }]);
  s.restart();
  await s.board.tick();
  expect(s.board.snapshot("lead").services).toMatchObject([{ spent: 200, held: 80 }]);
  const receipt = s.saved.get(review.requestId);
  if (!receipt) throw Error("Missing review receipt");
  Object.assign(receipt, { state: "failed", held: 0, spent: 55 });
  await s.board.tick();
  await s.board.tick();
  expect(s.board.snapshot("lead").tasks).toMatchObject([{ status: "completed", spent: 255, held: 0, summary: "Verified delivery" }]);
  expect(s.board.snapshot("lead").services).toMatchObject([{ spent: 255, held: 0 }]);
  expect(reviews).toHaveLength(1);
  expect(s.seen).toHaveLength(2);
});

test("direct chunked drivers report incremental progress and spend without submitting agent jobs or practice reviews", async () => {
  const s = await setup();
  let calls = 0;
  s.driver.step = async (_, _answers, allowed, budgetMicros) => {
    if (!allowed()) return { kind: "blocked" };
    calls += 1;
    if (calls === 1) {
      expect(budgetMicros).toBe(500);
      return { kind: "progress", summary: "Transcribed part 1 of 2", spentMicros: 150 };
    }
    expect(budgetMicros).toBe(350);
    return { kind: "done", spentMicros: 120 };
  };
  s.agents.reviewPractice = () => {
    throw new Error("Should not review direct steps");
  };
  s.activate();
  const ticket = await s.board.services.commission("a", s.request);
  await s.board.tick();
  expect(s.seen).toEqual([]);
  expect(s.board.snapshot("lead").tasks[0]).toMatchObject({
    status: "running",
    summary: "Transcribed part 1 of 2",
    spent: 150,
  });
  expect(s.board.snapshot("lead").services?.[0]).toMatchObject({ spent: 150, held: 0 });
  await s.board.tick();
  expect(s.board.snapshot("lead").tasks[0]).toMatchObject({
    status: "completed",
    summary: "Verified delivery",
    spent: 270,
  });
  expect(s.board.snapshot("lead").services?.[0]).toMatchObject({ spent: 270, held: 0 });
  expect(s.board.services.progress("a", { id: ticket.id })).toMatchObject([{ status: "completed", href: s.request.href }]);
});

test("in-flight v0.3.221 serviceWork and resident commission submitted under materials settle seamlessly after v2 upgrade", async () => {
  const dir = mkdtempSync(join(tmpdir(), "city-service-v2-upgrade-"));
  const agentStore = await AgentStore.open(":memory:");
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: "city", roles: () => [], aliases: () => new Map() },
  });
  onTestFinished(async () => {
    await agentStore.close();
    quota.ledger.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const roster = agentStore.rosters.forCity("city");
  roster.initialize([
    { id: "assigning-editor", name: "Assigning editor", duty: "Legacy editor", status: "active", revision: 1 },
    { id: "pairing", name: "Slides", duty: "Legacy slides", status: "active", revision: 1 },
    { id: "materials", name: "Materials", duty: "Legacy materials", status: "active", revision: 1 },
  ]);

  const realWork = createCityWork({
    store: agentStore,
    city: "city",
    ledger: quota.ai,
    now: () => 500_000_000,
    isCoordinator: (who) => who === "lead",
    maxChars: () => 32_000,
    check: () => {},
    submit: (job) => {
      agentStore.updateJob(job.id, { state: "done", text: "translated", tokensUsed: 42, updatedAt: 500_000_010 });
    },
    stop: () => {},
  });

  const item = { href: "/archive/b/demo", lang: "th", title: "Talk", version: "v1", complete: false };
  const taskId = hash("service", "city", "translation", item.version, item.lang);
  const attempt0 = hash(taskId, 0);
  realWork.submit({
    requestId: attempt0,
    agentId: "materials",
    prompt: "Translate one chunk",
    budgetMicros: 500,
    practice: "record",
  });

  const legacyDb = new RegistryStore(join(dir, "board.db"), "city");
  legacyDb.put("receipt", "agent-roster", "city");
  legacyDb.put("service", "translation", {
    owner: "lead",
    managed: true,
    service: {
      id: "translation",
      name: "Replay subtitles",
      revision: 2,
      status: "active",
      agentId: "materials",
      budgetMicros: 500,
      monthlyMicros: 5000,
      spent: 0,
      held: 0,
    },
  });
  legacyDb.put("serviceWork", taskId, {
    item,
    attempt: attempt0,
    accepted: 0,
    chargedMonth: Date.UTC(1985, 10, 1),
    task: {
      id: taskId,
      ruleId: "translation",
      version: 2,
      revision: 2,
      title: "Talk",
      status: "running",
      stage: "th",
      agentId: "materials",
      owner: "lead",
      materialId: "v1",
      summary: "Working on batch 1",
      href: item.href,
      roomId: "",
      createdAt: 500_000_000,
      updatedAt: 500_000_000,
      spent: 0,
      held: 0,
      pending: 0,
      charges: [],
      history: ["Working on batch 1"],
      canReturn: false,
      canRetry: false,
    },
  });
  const ticket = hash("receipt", "city", "resident-1", "comm-legacy");
  legacyDb.put("subscription", ticket, {
    owner: "resident-1",
    job: "job-a2a",
    ticket,
    task: taskId,
    fingerprint: hash("translation", item.href, item.lang, "job-a2a"),
    language: "th",
    withdrawn: false,
  });
  legacyDb.close();

  let complete = false;
  const driver: ServiceDriver = {
    id: "translation",
    name: "Replay subtitles",
    manage: () => () => {},
    enable: () => {},
    async request(href, language) {
      return href === item.href && language === "th" ? { ...item, complete } : undefined;
    },
    async step(_, answers, allowed) {
      if (!allowed()) return { kind: "blocked" };
      if (!answers.length) return { kind: "next", prompt: "Translate one chunk" };
      if (answers[0] !== "translated") return { kind: "blocked" };
      complete = true;
      return { kind: "done" };
    },
  };

  const board = new CityBoard({
    city: "city",
    store: new RegistryStore(join(dir, "board.db"), "city"),
    kernel: openKernel(join(dir, "workflow.db"), "city"),
    agents: realWork,
    roster,
    services: [driver],
    replay: {
      manage: () => () => {},
      scan: async () => [],
      attach: async () => {
        throw new Error("unused");
      },
    },
    coordinators: () => ["lead"],
    now: () => 500_000_100,
  });
  onTestFinished(() => board.close());

  await board.tick();
  await board.tick();

  expect(board.snapshot("lead").tasks[0]).toMatchObject({
    id: taskId,
    agentId: "replay",
    status: "completed",
    summary: "Verified delivery",
  });
  expect(board.services.progress("resident-1", { id: ticket })).toEqual([
    {
      id: ticket,
      service: "translation",
      language: "th",
      job: "job-a2a",
      status: "completed",
      href: item.href,
      updatedAt: 500_000_100,
    },
  ]);
});

test.each(["paused", "revoked"] as const)(
  "upgrading from v0.3.221 pauses an active City Service when legacy materials was %s even if pairing remained active",
  async (materialsStatus) => {
    const dir = mkdtempSync(join(tmpdir(), `city-service-halted-${materialsStatus}-`));
    const agentStore = await AgentStore.open(":memory:");
    const quota = new Quota({
      ledger: new QuotaLedger(":memory:"),
      limits: memoryLimits(),
      ai: { city: "city", roles: () => [], aliases: () => new Map() },
    });
    onTestFinished(async () => {
      await agentStore.close();
      quota.ledger.close();
      rmSync(dir, { recursive: true, force: true });
    });

    const roster = agentStore.rosters.forCity("city");
    roster.initialize([
      { id: "assigning-editor", name: "Assigning editor", duty: "Legacy editor", status: "active", revision: 1 },
      { id: "pairing", name: "Slides", duty: "Legacy slides", status: "active", revision: 1 },
      { id: "materials", name: "Materials", duty: "Legacy materials", status: materialsStatus, revision: 2 },
    ]);

    const submitted: string[] = [];
    const realWork = createCityWork({
      store: agentStore,
      city: "city",
      ledger: quota.ai,
      now: () => 500_000_000,
      isCoordinator: (who) => who === "lead",
      maxChars: () => 32_000,
      check: () => {},
      submit: (job) => {
        submitted.push(job.id);
      },
      stop: () => {},
    });

    const legacyDb = new RegistryStore(join(dir, "board.db"), "city");
    legacyDb.put("receipt", "agent-roster", "city");
    legacyDb.put("service", "translation", {
      owner: "lead",
      managed: true,
      service: {
        id: "translation",
        name: "Replay subtitles",
        revision: 3,
        status: "active",
        agentId: "materials",
        budgetMicros: 500,
        monthlyMicros: 5000,
        spent: 0,
        held: 0,
      },
    });
    legacyDb.close();

    const item = { href: "/archive/b/halted", lang: "th", title: "Halted Talk", version: "v1", complete: false };
    let offerItem: ((m: typeof item) => boolean) | undefined;
    const stepCalls = vi.fn(async () => ({ kind: "next" as const, prompt: "Translate one chunk" }));
    const driver: ServiceDriver = {
      id: "translation",
      name: "Replay subtitles",
      manage: (offer) => {
        offerItem = offer;
        return () => {};
      },
      enable: () => {},
      request: async (href, language) => (href === item.href && language === "th" ? item : undefined),
      step: stepCalls,
    };

    const board = new CityBoard({
      city: "city",
      store: new RegistryStore(join(dir, "board.db"), "city"),
      kernel: openKernel(join(dir, "workflow.db"), "city"),
      agents: realWork,
      roster,
      services: [driver],
      replay: {
        manage: () => () => {},
        scan: async () => [],
        attach: async () => {
          throw new Error("unused");
        },
      },
      coordinators: () => ["lead"],
      now: () => 500_000_100,
    });
    onTestFinished(() => board.close());

    expect(roster.get("replay")?.status).toBe("active");
    const migratedService = board.snapshot("lead").services?.[0];
    expect(migratedService).toMatchObject({ id: "translation", agentId: "replay", status: "paused" });

    offerItem?.(item);
    await board.tick();
    expect(board.snapshot("lead").tasks).toEqual([]);
    expect(stepCalls).not.toHaveBeenCalled();
    expect(submitted).toEqual([]);

    const resumed = board.act("lead", "resume-after-upgrade", {
      action: "resumeService",
      id: "translation",
      revision: migratedService?.revision ?? 0,
      confirmed: true,
    });
    expect(resumed.services?.[0]).toMatchObject({ id: "translation", agentId: "replay", status: "active" });
  },
);
