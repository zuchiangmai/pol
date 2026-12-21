import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentStore, type CityWorkReceipt, type CityWorkService } from "@pol/svc-agent";
import { expect, onTestFinished, test } from "vitest";
import { CityBoard } from "../src/board.ts";
import { workflowProvider } from "../src/index.ts";
import { openKernel } from "../src/kernel/index.ts";
import type { ServiceDriver } from "../src/services.ts";
import { RegistryStore } from "../src/store.ts";

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "city-commission-"));
  const store = await AgentStore.open(":memory:");
  const roster = store.rosters.forCity("city");
  const saved = new Map<string, CityWorkReceipt>();
  const seen: string[] = [];
  const learned: string[] = [];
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
      expect(input.practice).toBe("record");
      expect(input.authorized?.()).toBe(true);
      expect(input.budgetMicros).toBe(500);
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
    service: { agentId: "materials", budgetMicros: 500, monthlyMicros: 500 },
  };
  const enable = { action: "enableService", id: "translation", revision: 1, confirmed: true };
  function activate() {
    board.act("lead", "save", config);
    expect(board.services.directory()).toEqual([]);
    expect(() => board.act("lead", "invalid", { ...enable, confirmed: false })).toThrow();
    board.act("lead", "enable", enable);
    expect(installed).toBe(true);
  }
  function finish() {
    const r = saved.get(seen[0] ?? "");
    if (!r) throw Error("Missing job");
    Object.assign(r, { text: "translated", state: "done", pending: 0, held: 0, spent: 400 });
  }
  return {
    get board() {
      return board;
    },
    driver,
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
