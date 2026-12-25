import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DemosServer } from "../src/index.ts";
import { closeServer, makeDataDir, obey, openServer, tell } from "./support.ts";

const { cloud, client } = vi.hoisted(() => {
  const cloud = {
    status: new Map<string, string>(),
    made: [] as string[],
    ran: [] as { name: string; command: string }[],
    uploads: [] as string[],
    pauseFails: false,
    reset() {
      cloud.status.clear();
      for (const list of [cloud.made, cloud.ran, cloud.uploads]) list.length = 0;
      cloud.pauseFails = false;
    },
  };
  const missing = async () => {
    const { ExeAPIError } = await vi.importActual<typeof import("@exedev/sdk")>("@exedev/sdk");
    return new ExeAPIError("ls", 404, "VM not found");
  };
  const running = async (name: string) => {
    if (cloud.status.get(name) !== "running") throw await missing();
  };
  const machine = (name: string) => ({
    name,
    get info() {
      return { name, tags: [], status: cloud.status.get(name) };
    },
    async refresh() {
      if (!cloud.status.has(name)) throw await missing();
      return this;
    },
    async resume() {
      if (cloud.status.get(name) !== "paused") throw new Error("not paused");
      cloud.status.set(name, "running");
    },
    async pause() {
      if (cloud.pauseFails) throw new Error("exe.dev is not answering");
      cloud.status.set(name, "paused");
    },
    async waitUntilReady() {
      return this;
    },
    async rm() {
      cloud.status.delete(name);
    },
    async cp({ name: copy, ...rest }: { name: string }) {
      return make(copy, `copy of ${name} ${JSON.stringify(rest)}`);
    },
    async ssh(command: string, options?: { signal?: AbortSignal }) {
      await running(name);
      if (!command.includes("/workspace/bots")) return { exitCode: 0 };
      cloud.ran.push({ name, command });
      if (!command.includes("sleep forever")) return { exitCode: 0 };
      return await new Promise<never>((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason));
      });
    },
    async upload(_local: string, remote: string) {
      await running(name);
      cloud.uploads.push(`${name} ${remote}`);
    },
    download: async () => undefined,
  });
  const make = (name: string, how: string) => {
    if (cloud.status.has(name)) throw new Error("name taken");
    cloud.status.set(name, "running");
    cloud.made.push(how);
    return machine(name);
  };
  const client = {
    vm: machine,
    new: async ({ name, ...rest }: { name: string }) => make(name, `new ${JSON.stringify(rest)}`),
    exec: async (command: string) => {
      const [verb, name = ""] = command.split(" ");
      if (verb === "start" && cloud.status.get(name) === "stopped") cloud.status.set(name, "running");
    },
  };
  return { cloud, client };
});

vi.mock("@exedev/sdk", async (original) => ({ ...(await original<typeof import("@exedev/sdk")>()), exedev: () => client }));

const FIVE_MINUTES = 5 * 60_000;

const open = (options: object = {}) => openServer(obey, { dataDir: makeDataDir(), exeToken: "test", exePool: "pool", ...options });

const run = (server: DemosServer, ownerId: string, botId: string, command = "true", context = BACKGROUND_CONTEXT, options = {}) =>
  server.engine.vmPool.resolveEnv({ ownerId, botId }).exec(command, options, context);

beforeEach(() => cloud.reset());
afterEach(() => vi.useRealTimers());

describe("an owner's cloud computer", () => {
  it("is copied from the site's base when there is one", async () => {
    await run(await open({ exeBaseVm: "base-preview" }), "alice", "demos");
    await run(await open(), "alice", "demos");
    expect(cloud.made).toEqual([
      'copy of base-preview {"pool":"pool","egress":"all"}',
      'new {"pool":"pool","egress":"all","no-email":true}',
    ]);
  });

  it("is one for all of the owner's Bots, each in a folder of its own", async () => {
    const server = await open();
    const bots = ["demos", "writer", "写作", "编辑"];
    const results = await Promise.all(bots.map((botId) => run(server, "alice", botId)));
    expect(results.every((result) => result.ok)).toBe(true);
    expect(cloud.made).toHaveLength(1);
    expect(new Set(cloud.uploads).size).toBe(bots.length);
    expect(cloud.uploads.join("\n")).toContain("/workspace/bots/writer");

    await run(server, "bob", "demos");
    expect(cloud.made).toHaveLength(2);
    expect(new Set(cloud.ran.map((each) => each.name)).size).toBe(2);
  });

  it("is the same one after the host restarts", async () => {
    const dataDir = makeDataDir();
    const before = await open({ dataDir });
    await run(before, "alice", "demos");
    await closeServer(before);
    expect([...cloud.status.values()]).toEqual(["paused"]);

    const after = await open({ dataDir });
    expect(await run(after, "alice", "writer")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);
    expect([...cloud.status.values()]).toEqual(["running"]);
  });

  it("starts again when it was stopped, and is replaced when it is gone", async () => {
    const server = await open();
    await run(server, "alice", "demos");
    const [name = ""] = cloud.status.keys();

    cloud.status.set(name, "stopped");
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: false });
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);

    cloud.status.delete(name);
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: false });
    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(2);
  });

  it("pauses after five idle minutes, but not under a running command", async () => {
    const server = await open();
    await run(server, "alice", "demos");
    const status = () => [...cloud.status.values()];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    const stop = new AbortController();
    const long = run(server, "alice", "writer", "sleep forever", withAbortSignal(stop.signal, BACKGROUND_CONTEXT));
    await vi.waitFor(() => expect(cloud.ran).toHaveLength(2));
    await run(server, "alice", "demos");
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES * 2);
    expect(status()).toEqual(["running"]);

    stop.abort();
    expect(await long).toMatchObject({ ok: false, error: { code: "aborted" } });
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES - 1000);
    expect(status()).toEqual(["running"]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(status()).toEqual(["paused"]);

    expect(await run(server, "alice", "demos")).toMatchObject({ ok: true });
    expect(cloud.made).toHaveLength(1);
  });

  it("is kept when it cannot be paused, and paused later, also by the next host", async () => {
    const dataDir = makeDataDir();
    const before = await open({ dataDir });
    await run(before, "alice", "demos");
    cloud.pauseFails = true;
    await closeServer(before);
    expect([...cloud.status.values()]).toEqual(["running"]);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await open({ dataDir });
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1000);
    expect([...cloud.status.values()]).toEqual(["running"]);
    cloud.pauseFails = false;
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES + 1000);
    expect([...cloud.status.values()]).toEqual(["paused"]);
  });

  it("ends a command at its time limit", async () => {
    const server = await open();
    const result = await run(server, "alice", "demos", "sleep forever", BACKGROUND_CONTEXT, { timeout: 0.05 });
    expect(result).toMatchObject({ ok: false, error: { code: "timeout" } });
  });

  it("runs nothing for anyone but the owner, or a person who may act for the owner", async () => {
    const server = await open({ actsFor: (asker: string, owner: string) => asker === "carol" && owner === "alice" });
    const members = ["bob", "carol"].map((ownerId) => ({ memberKind: "user" as const, ownerId }));
    const { threadId } = server.threads.create({ ownerId: "alice", title: "Room", members });
    expect(await tell(server, "bob", threadId, "bash", { command: "ls" })).toContain("Only this Bot's owner");
    expect(cloud.made).toEqual([]);
    expect(await tell(server, "carol", threadId, "bash", { command: "ls" })).not.toContain("Only this Bot's owner");
    expect(cloud.made).toHaveLength(1);
  });
});
