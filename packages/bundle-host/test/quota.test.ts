import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Patch } from "@pol/boot";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test } from "vitest";

let dir: string;
let host: App | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(patches: Patch[]): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "pol-quota-host-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: `http://127.0.0.1:${dirPort}`, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        ...patches,
      ],
    },
  ]);
  return host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  delete process.env.POL_TEST_AI_KEY;
});

const keys = () =>
  host?.ctx
    .get("quota")
    ?.city.list()
    .map((m) => m.key);

test("the services that are on register their meters; a row turned off takes its meter away, a row turned on brings it", async () => {
  process.env.POL_TEST_AI_KEY = "sk-test-not-real";
  await start([
    { op: "disabled", id: "ai", disabled: false },
    { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", probeMs: 0 } },
  ]);
  expect(keys()).toEqual(["ai.tokens", "garden.records"]);
  const ai = host?.ctx
    .get("quota")
    ?.city.overview()
    .meters.find((m) => m.key === "ai.tokens");
  expect(ai).toMatchObject({ unit: "tokens", window: "day", perPerson: 500_000, perCity: 3_000_000, monthMicros: 0 });
  await host?.loader.update("ai", { disabled: true });
  expect(keys()).toEqual(["garden.records"]);
  await host?.loader.update("ai", { disabled: false });
  expect(keys()).toEqual(["ai.tokens", "garden.records"]);
});

test("a plugin that registers a meter is all it takes to be listed, and its counts are the ledger's", async () => {
  const city = await start([]);
  const quota = host?.ctx.get("quota");
  const fiber = host?.ctx.use({
    name: "probe",
    inject: ["quota"],
    apply(ctx) {
      const meter = ctx.quota.meter({ service: "probe", id: "calls", label: "Probe calls", unit: "calls", window: "day", perPerson: 3 });
      meter.take(city, 2);
    },
  });
  await fiber;
  expect(keys()).toContain("probe.calls");
  expect(quota?.city.overview().meters.find((m) => m.key === "probe.calls")).toMatchObject({ cityUsed: 2, perPerson: 3 });
  await fiber?.dispose();
  expect(keys()).not.toContain("probe.calls");
});
