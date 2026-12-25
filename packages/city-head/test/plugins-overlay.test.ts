import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { type PluginDescriptor, parsePluginCatalog, WEB_PLATFORM_ABI } from "@pol/contract/market";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test } from "vitest";

const PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Pol</title></head>
  <body><main id="app"></main></body>
</html>
`;

let dir = "";
let host: App | undefined;
let origin = "";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

function makeDescriptor(name: string, rev: string, version: string, abi: number = WEB_PLATFORM_ABI): PluginDescriptor {
  const modelEntry = `/assets/plugins/${rev}/@pol-market/${name}/client.js`;
  const viewEntry = `/assets/plugins/${rev}/@pol-view/${name}/client.js`;
  return {
    abi,
    name,
    rev,
    entries: {
      [`@pol-market/${name}`]: modelEntry,
      [`@pol-view/${name}`]: viewEntry,
    },
    external: {
      [`@pol-market/${name}`]: ["@pol/app-kit"],
      [`@pol-view/${name}`]: ["@pol/ui"],
    },
    files: {
      [modelEntry]: { bytes: 120, integrity: "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
      [viewEntry]: { bytes: 240, integrity: "sha256-BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=" },
    },
    lazy: [],
    shipped: {
      name,
      title: name,
      summary: `${name} v${version}`,
      version,
      category: "工具",
      icon: "a-sheet",
      color: "blue",
      default: false,
      for: [],
      desk: true,
      cid: `cid-${name}-${version}`,
      grants: {},
      services: [],
    },
  };
}

async function startHost(): Promise<{ readonly siteDir: string; readonly pluginsDir: string }> {
  dir = mkdtempSync(join(tmpdir(), "pol-head-plugins-"));
  const siteDir = join(dir, "site");
  const pluginsDir = join(dir, "plugins-overlay");
  mkdirSync(join(siteDir, "plugins", "entries"), { recursive: true });
  mkdirSync(join(pluginsDir, "entries"), { recursive: true });
  writeFileSync(join(siteDir, "index.html"), PAGE);

  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: `http://127.0.0.1:${dirPort}`, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: "https://city.test", admit: "open", name: "TestCity" },
        },
        {
          op: "config",
          id: "head",
          config: { page: join(siteDir, "index.html"), pluginsDir },
        },
      ],
    },
  ]);
  await host.ctx.get("cities")?.settled();
  return { siteDir, pluginsDir };
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

test("pol-head/plugins merges baseline and overlay descriptors, filters ABI/filename mismatches, and serves deterministic ETags without restart", async () => {
  const { siteDir, pluginsDir } = await startHost();
  const revBaseClock = "111111111111111111111111";
  const revBaseCard = "222222222222222222222222";
  const revOverlayClock = "333333333333333333333333";
  const revWrongAbi = "444444444444444444444444";
  const revNewEvents = "555555555555555555555555";

  writeFileSync(join(siteDir, "plugins", "entries", "clock.json"), JSON.stringify(makeDescriptor("clock", revBaseClock, "1.0.0")));
  writeFileSync(join(siteDir, "plugins", "entries", "card.json"), JSON.stringify(makeDescriptor("card", revBaseCard, "1.0.0")));

  const res1 = await fetch(`${origin}/.well-known/pol-head/plugins`);
  expect(res1.status).toBe(200);
  expect(res1.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(res1.headers.get("cache-control")).toBe("no-cache");
  const etag1 = res1.headers.get("etag") ?? "";
  expect(etag1).toMatch(/^"[a-f0-9]{16}"$/);

  const catalog1 = parsePluginCatalog(await res1.json());
  expect(catalog1?.abi).toBe(WEB_PLATFORM_ABI);
  expect(catalog1?.plugins.map((p) => [p.name, p.rev])).toEqual([
    ["card", revBaseCard],
    ["clock", revBaseClock],
  ]);

  const notModified = await fetch(`${origin}/.well-known/pol-head/plugins`, {
    headers: { "if-none-match": etag1 },
  });
  expect(notModified.status).toBe(304);

  writeFileSync(join(pluginsDir, "entries", "clock.json.tmp"), JSON.stringify(makeDescriptor("clock", revOverlayClock, "2.0.0")));
  renameSync(join(pluginsDir, "entries", "clock.json.tmp"), join(pluginsDir, "entries", "clock.json"));
  writeFileSync(
    join(pluginsDir, "entries", "card.json"),
    JSON.stringify(makeDescriptor("card", revWrongAbi, "9.0.0", WEB_PLATFORM_ABI + 1)),
  );
  writeFileSync(join(pluginsDir, "entries", "spoof.json"), JSON.stringify(makeDescriptor("card", revWrongAbi, "8.0.0")));
  writeFileSync(join(pluginsDir, "entries", "broken.json"), "{not-json");
  writeFileSync(join(pluginsDir, "entries", "events.json"), JSON.stringify(makeDescriptor("events", revNewEvents, "1.0.0")));

  const res2 = await fetch(`${origin}/.well-known/pol-head/plugins`, {
    headers: { "if-none-match": etag1 },
  });
  expect(res2.status).toBe(200);
  const etag2 = res2.headers.get("etag") ?? "";
  expect(etag2).not.toBe(etag1);

  const catalog2 = parsePluginCatalog(await res2.json());
  expect(catalog2?.plugins.map((p) => [p.name, p.rev, p.shipped.version])).toEqual([
    ["card", revBaseCard, "1.0.0"],
    ["clock", revOverlayClock, "2.0.0"],
    ["events", revNewEvents, "1.0.0"],
  ]);
});
