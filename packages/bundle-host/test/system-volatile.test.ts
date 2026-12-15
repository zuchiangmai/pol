import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PolLoader } from "@pol/boot";
import { isVolatile } from "@pol/boot/config";
import * as bootLog from "@pol/boot/log";
import * as cityHead from "@pol/city-head";
import { MemoryDirectory } from "@pol/devdir";
import { listen, Relay } from "@pol/host";
import AuthService from "@pol/host/auth";
import CitiesService from "@pol/host/cities";
import DidService from "@pol/host/did";
import HttpService from "@pol/host/http";
import RecordsService from "@pol/host/records";
import HostSyncService from "@pol/host/sync";
import * as upgradeHost from "@pol/upgrade/host";
import { Context, createVolatile, updateVolatile } from "cordis";
import { expect, test, vi } from "vitest";

test("host system plugin Config schemas wrap operational limits in Volatile and keep structural paths and ports plain", () => {
  const logCfg = bootLog.Config({});
  expect(isVolatile(logCfg.level)).toBe(true);

  const headCfg = cityHead.Config({});
  expect(headCfg.page).toBeUndefined();
  expect(isVolatile(headCfg.noindex)).toBe(true);

  const httpCfg = HttpService.Config({});
  expect([isVolatile(httpCfg.port), isVolatile(httpCfg.hostname), isVolatile(httpCfg.origins)]).toEqual([false, false, true]);

  const didCfg = DidService.Config({});
  expect([isVolatile(didCfg.data), isVolatile(didCfg.directory), isVolatile(didCfg.dev)]).toEqual([false, false, false]);
  expect([
    isVolatile(didCfg.ttlMs),
    isVolatile(didCfg.maxStaleMs),
    isVolatile(didCfg.maxStaleAuthMs),
    isVolatile(didCfg.timeoutMs),
  ]).toEqual([true, true, true, true]);

  const recCfg = RecordsService.Config({});
  expect([isVolatile(recCfg.data), isVolatile(recCfg.maxOpenStores)]).toEqual([false, false]);
  expect([isVolatile(recCfg.newPeopleBurst), isVolatile(recCfg.newPeoplePerHour)]).toEqual([true, true]);

  const authCfg = AuthService.Config({});
  expect(authCfg.loginPage).toBeUndefined();
  expect([isVolatile(authCfg.relayRooms), isVolatile(authCfg.relayBytes), isVolatile(authCfg.relayPerClient)]).toEqual([true, true, true]);

  const syncCfg = HostSyncService.Config({});
  expect([isVolatile(syncCfg.diffSetItems), isVolatile(syncCfg.liveCarryBytes)]).toEqual([true, true]);

  const upCfg = upgradeHost.Config({
    from: "/tmp/from",
    city: "0".repeat(64),
    roster: "/tmp/roster.json",
    keyFile: "/tmp/key.json",
  });
  expect([isVolatile(upCfg.from), isVolatile(upCfg.city), isVolatile(upCfg.settleMs)]).toEqual([false, false, true]);
});

test("Relay reads Volatile maxRooms, maxBytes, and perClient limits dynamically", () => {
  const maxRooms = createVolatile(1);
  const perClient = createVolatile(1);
  const relay = new Relay({ maxRooms, perClient });
  expect(relay.put("r1", new Uint8Array([1]), "203.0.113.1")).toBe("put");
  expect(relay.put("r2", new Uint8Array([2]), "203.0.113.1")).toBe("yours");
  expect(relay.put("r2", new Uint8Array([2]), "203.0.113.2")).toBe("full");

  updateVolatile(perClient, createVolatile(2));
  updateVolatile(maxRooms, createVolatile(2));
  expect(relay.put("r2", new Uint8Array([2]), "203.0.113.1")).toBe("put");
});

test("PolLoader hot-updates log.level, http.origins, auth relay limits, and city-head.noindex without remounting", async () => {
  const memory = new MemoryDirectory();
  const server = await listen(memory.handler, 0);
  const directory = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const dir = mkdtempSync(join(tmpdir(), "pol-sys-vol-"));
  const pageFile = join(dir, "index.html");
  writeFileSync(pageFile, "<!doctype html><html><head><title>x</title></head><body>ok</body></html>");
  const lines: string[] = [];
  const spyLog = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
    lines.push(String(line));
  });

  const root = new Context();
  try {
    await root.use(PolLoader, {
      modules: {
        "@pol/boot/log": async () => bootLog,
        "@pol/host/http": async () => HttpService,
        "@pol/host/did": async () => DidService,
        "@pol/host/records": async () => RecordsService,
        "@pol/host/cities": async () => CitiesService,
        "@pol/host/auth": async () => AuthService,
        "@pol/city-head": async () => cityHead,
      },
    });
    const loader = root.loader;
    await loader.create({ id: "log", name: "@pol/boot/log", config: { level: 1 } });
    await loader.create({ id: "http", name: "@pol/host/http", config: { port: 0, hostname: "127.0.0.1", origins: [] } });
    await loader.create({ id: "did", name: "@pol/host/did", config: { data: dir, directory, dev: true } });
    await loader.create({ id: "records", name: "@pol/host/records", config: { data: dir } });
    await loader.create({
      id: "cities",
      name: "@pol/host/cities",
      config: { keyFile: join(dir, "city.json"), create: true, admit: "open", name: "Chiang Mai" },
    });
    await loader.create({ id: "auth", name: "@pol/host/auth", config: { relayRooms: 2 } });
    await loader.create({ id: "head", name: "@pol/city-head", config: { page: pageFile, noindex: false } });
    await loader.await();
    expect(memory.log(root.get("cities")?.city() ?? "")).toHaveLength(1);

    const httpBefore = root.get("http");
    const authBefore = root.get("auth");
    const portBefore = httpBefore?.port;
    expect(portBefore).toBeGreaterThan(0);

    lines.length = 0;
    root.logger("probe").debug("hidden-at-warn");
    expect(lines.some((l) => l.includes("hidden-at-warn"))).toBe(false);
    await loader.update("log", { config: { level: 3 } });
    root.logger("probe").debug("visible-at-debug");
    expect(lines.some((l) => l.includes("visible-at-debug"))).toBe(true);

    expect(httpBefore?.origins).toEqual([]);
    expect(authBefore?.statements.origins).toEqual([]);
    await loader.update("http", { config: { port: 0, hostname: "127.0.0.1", origins: ["https://city.example"] } });
    expect(root.get("http")?.port).toBe(portBefore);
    expect(root.get("http")?.origins).toEqual(["https://city.example"]);
    expect(root.get("auth")?.statements.origins).toEqual(["https://city.example"]);

    const base = `http://127.0.0.1:${portBefore}/.well-known/pol-head`;
    const page1 = await fetch(`${base}/page`);
    expect(page1.headers.get("x-robots-tag")).toBeNull();

    writeFileSync(pageFile, "broken-without-closing-head");
    await loader.update("head", { config: { page: pageFile, noindex: true } });
    const page2 = await fetch(`${base}/page`);
    expect(page2.headers.get("x-robots-tag")).toBe("noindex");
  } finally {
    spyLog.mockRestore();
    await root.fiber.dispose();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
