import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { city, signListing } from "../../web/test/workshop-fixture.ts";
import { startCommandRuntime } from "../src/runtime.ts";

test("CLI and MCP discover and run the installed Cordis model, including after a cold boot and an account switch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-reviewed-cli-"));
  const listing = await signListing(3);
  const files = import.meta.glob("../../web/test/workshop/*/*/index.ts");
  const load = files[`../../web/test/workshop/${listing.id}/${listing.cid}/index.ts`];
  if (!load) throw new Error("missing signed listing fixture");
  const options = { dir, city, local: true, extraModules: { [`@pol-market/${listing.id}/${listing.cid}`]: load } };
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
