// The city index as the dev profile's row, turned on as the preview turns it
// on: the profile's own city, made with its `pol` entry on the development
// directory, is found by its name once its host's pol-city has confirmed it;
// unloading the row closes its port.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { afterEach, expect, test, vi } from "vitest";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

test("the dev profile's city index, turned on, finds the profile's city by its name", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-city-index-"));
  const [hostPort, dirPort, indexPort] = [await freePort(), await freePort(), await freePort()];
  const directory = `http://127.0.0.1:${dirPort}`;
  const origin = `http://127.0.0.1:${hostPort}`;
  const app = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open", name: "测试城" },
        },
        { op: "disabled", id: "city-index", disabled: false },
        {
          op: "config",
          id: "city-index",
          config: { directory, port: indexPort, hostname: "127.0.0.1", file: join(dir, "cities.json"), everyMs: 50, recheckMs: 0 },
        },
      ],
    },
  ]);
  const city = app.ctx.get("cities")?.city();
  const index = `http://127.0.0.1:${indexPort}/cities`;
  await vi.waitFor(
    async () => {
      const res = await fetch(`${index}?q=${encodeURIComponent("测试")}`);
      expect(await res.json()).toEqual({ cities: [{ did: city, name: "测试城", origin }] });
    },
    { timeout: 8000, interval: 100 },
  );

  await app.dispose();
  await expect(fetch(index)).rejects.toThrow();
});
