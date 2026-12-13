import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { cacheCityResolution, setCliConfigValue } from "@pol/command/config-store";
import { expect, test, vi } from "vitest";
import { city, signListing } from "../../web/test/workshop-fixture.ts";
import { startCommandRuntime } from "../src/runtime.ts";
import { client } from "../src/tui/client.ts";
import { Session } from "../src/tui/session.ts";
import { TerminalTree } from "../src/tui/tree.ts";

async function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "pol-reviewed-cli-"));
  const listing = await signListing(3);
  const files = import.meta.glob("../../web/test/workshop/*/*/index.ts");
  const load = files[`../../web/test/workshop/${listing.id}/${listing.cid}/index.ts`];
  if (!load) throw new Error("missing signed listing fixture");
  const options = { dir, city, local: true, extraModules: { [`@pol-market/${listing.id}/${listing.cid}`]: load } };
  return { dir, listing, options };
}

test("CLI discovery and TUI agree on an app installed only in a visited city, including its cached URL offline", async () => {
  const { dir, listing } = await fixture();
  const home = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  const origin = "https://visited.example";
  const launch = (target: string) => startCommandRuntime({ profile: "cli", local: true, dir, city: target });
  const runtime = await launch(home);
  const tree = new TerminalTree();
  const session = new Session(client({ dir, city: origin, local: true }, tree), () => {});
  try {
    await runtime.app.ctx.identity.commands.create.run({ submitPlc: false });
    const did = runtime.app.ctx.keys.did();
    expect(did).toBeTruthy();
    const away = await launch(city);
    try {
      expect(away.app.ctx.activePod.appsKey).toBe(`pol.apps:${did}:${city}`);
      await away.app.ctx.apps.install(listing, city, listing.grants);
    } finally {
      await away.dispose({ flush: false });
    }
    cacheCityResolution(dir, { did: city, origin, label: "Visited" });
    await session.start();
    expect(session.menuLabels).toContain("+ Ledger");
    const run = (args: string[], envCity?: string, input = "") =>
      spawnSync(process.execPath, [join(import.meta.dirname, "../src/main.ts"), ...args], {
        encoding: "utf8",
        env: { ...process.env, POL_CITY: envCity },
        input,
        timeout: 15_000,
      });
    const query = (target?: string, envCity?: string) =>
      run(["ledger", "--schema", "--dir", dir, "--local", ...(target ? ["--city", target] : [])], envCity);
    for (const target of [city, origin]) {
      const response = query(target);
      expect.soft(response.status, response.stderr).toBe(0);
      expect.soft(response.stdout).toContain("ledger.source");
    }
    setCliConfigValue(dir, "city", origin);
    expect.soft(query().stdout).toContain("ledger.source");
    expect(run(["--list", "--json", "--dir", dir]).stdout).toContain('"ledger"');
    expect(run(["completion", "--candidates"], undefined, ["--dir", dir].join("\0")).stdout.split("\n")).toContain("ledger");
    for (const response of [query(undefined, home), query(home, origin)]) {
      expect(response.status, response.stderr).toBe(1);
      expect(JSON.parse(response.stdout)).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
  } finally {
    session.cancel();
    await tree.dispose();
    await runtime.dispose({ flush: false });
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

test("CLI and MCP discover and run the installed Cordis model, including after a cold boot and an account switch", async () => {
  const { dir, listing, options } = await fixture();
  let runtime = await startCommandRuntime({ ...options, profile: "cli" });
  try {
    await runtime.app.ctx.identity.commands.create.run({ submitPlc: false });
    const first = runtime.app.ctx.keys.did();
    if (!first) throw new Error("Missing first account");
    await runtime.app.ctx.apps.install(listing, city, listing.grants);
    const schema = async () => (await runtime.schemas()).find((entry) => entry.app === listing.name);
    const expected = { installed: { id: listing.id, listing: listing.cid }, commands: { add: { effect: "write", confirm: true } } };
    expect(await schema()).toMatchObject(expected);
    const commands = await runtime.commandsOf(listing.id);
    expect(commands?.source).toBeUndefined();
    const env = runtime.dispatchEnv(listing.id, "retry");
    expect(await commands?.add?.run({ amount: 21 }, env)).toEqual({ ok: true, data: { count: 21 } });
    expect(await commands?.add?.run({ amount: 21 }, env)).toEqual({ ok: true, data: { count: 21 } });
    const bus = runtime.app.ctx.commandBus;
    expect(await bus.invoke(listing.id, "add", { amount: 21 }, { confirmed: true })).toMatchObject({ ok: true, data: { count: 42 } });
    await runtime.dispose({ flush: false });
    runtime = await startCommandRuntime({ ...options, profile: "mcp" });
    expect(await schema()).toMatchObject(expected);
    const warm = await runtime.commandsOf(listing.name);
    expect(await warm?.add?.run({ amount: 1 })).toMatchObject({ ok: true, data: { count: 1 } });
    const identity = runtime.app.ctx.identity.commands;
    await identity.create.run({ submitPlc: false });
    expect(runtime.app.ctx.keys.did()).not.toBe(first);
    expect(await schema()).toBeUndefined();
    expect(await warm?.add?.run({ amount: 2 })).toMatchObject({ ok: false });
    await identity.unlock.run({ did: first });
    expect(await schema()).toMatchObject(expected);
    expect(await warm?.add?.run({ amount: 2 })).toMatchObject({ ok: false });
    await runtime.app.ctx.apps.uninstall(listing.id);
    expect(await schema()).toBeUndefined();
  } finally {
    await runtime.dispose({ flush: false });
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([false, true])(
  "MCP refreshes only the lists visible in an initialized session (restricted=%s)",
  async (restricted) => {
    const { dir, listing, options } = await fixture();
    const runtime = await startCommandRuntime({
      ...options,
      profile: "mcp",
      patches: [
        {
          source: "scope",
          patches: [{ op: "config", id: "mcp", config: { autoStart: false, apps: restricted ? ["notes"] : [] } }],
        },
      ],
    });
    const { identity } = runtime.app.ctx;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const notifications: string[] = [];
    const replies = new Map<number, unknown>();
    stdout.on("data", (bytes) => {
      const message = JSON.parse(String(bytes));
      if (message.method) notifications.push(message.method);
      else replies.set(message.id, message);
    });
    let id = 0;
    const request = async (method: string) => {
      const current = ++id;
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: current, method })}\n`);
      await vi.waitFor(() => expect(replies.has(current)).toBe(true), { timeout: 5_000 });
      const reply = replies.get(current);
      expect(reply).toHaveProperty("result");
      return (reply as { result: unknown }).result;
    };
    try {
      await identity.commands.create.run({ submitPlc: false });
      const { mcp, apps } = runtime.app.ctx;
      const first = runtime.app.ctx.keys.did();
      if (!first) throw new Error("Missing local account");
      await mcp.start({ stdin, stdout, stderr: new PassThrough() });
      expect(await request("initialize")).toMatchObject({
        capabilities: { tools: { listChanged: true }, resources: { listChanged: true } },
      });
      stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      await request("tools/list");
      await request("resources/list");
      expect(notifications).toEqual([]);
      const changed = ["notifications/tools/list_changed", "notifications/resources/list_changed"];
      if (restricted) {
        await apps.install(listing, city, listing.grants);
        expect(JSON.stringify(await request("tools/list"))).not.toContain("ledger.add");
        expect(JSON.stringify(await request("resources/list"))).not.toContain("pol://schema/ledger");
        expect(notifications).toEqual([]);
      } else {
        const writer = await startCommandRuntime({ ...options, profile: "cli" });
        try {
          await writer.app.ctx.apps.install(listing, city, listing.grants);
        } finally {
          await writer.dispose({ flush: false });
        }
        await vi.waitFor(() => expect(notifications).toEqual(changed), { timeout: 5_000 });
        expect(await request("tools/list")).toMatchObject({
          tools: expect.arrayContaining([expect.objectContaining({ name: "ledger.add" })]),
        });
        expect(JSON.stringify(await request("resources/list"))).toContain("pol://schema/ledger");
        await identity.commands.create.run({ submitPlc: false });
        await vi.waitFor(() => expect(notifications).toEqual([...changed, ...changed]), { timeout: 5_000 });
        expect(JSON.stringify(await request("tools/list"))).not.toContain("ledger.add");
        await identity.commands.unlock.run({ did: first });
        await vi.waitFor(() => expect(notifications).toEqual([...changed, ...changed, changed[0]]), { timeout: 5_000 });
        expect(JSON.stringify(await request("tools/list"))).toContain("ledger.add");
        await runtime.app.ctx.apps.uninstall(listing.id);
        await vi.waitFor(() => expect(notifications).toEqual([...changed, ...changed, changed[0], changed[0]]), { timeout: 5_000 });
        expect(JSON.stringify(await request("tools/list"))).not.toContain("ledger.add");
      }
      stdin.end();
      expect(await mcp.done).toBe(0);
    } finally {
      stdin.end();
      await runtime.dispose({ flush: false });
      rmSync(dir, { recursive: true, force: true });
    }
  },
  20_000,
);
