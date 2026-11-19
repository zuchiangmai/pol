// The shipped dev profile, booted through the loader with a test layer on
// top: the host answers, unloading closes it, and a required row that cannot
// activate stops the start.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, BootError, boot, type Layer } from "@pol/boot";
import { afterEach, beforeEach, expect, test } from "vitest";
import { profiles } from "../src/profiles.ts";

let dir: string;
let app: App | undefined;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-profile-"));
});

afterEach(async () => {
  await app?.dispose();
  app = undefined;
  rmSync(dir, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function testLayer(): Promise<{ layer: Layer; host: string; directory: string }> {
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const directory = `http://127.0.0.1:${dirPort}`;
  return {
    host: `http://127.0.0.1:${hostPort}`,
    directory,
    layer: {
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
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: `http://127.0.0.1:${hostPort}`, admit: "open" },
        },
      ],
    },
  };
}

test("the dev profile starts a host and a directory, and unloading closes both", async () => {
  const { layer, host, directory } = await testLayer();
  app = await boot(profiles.dev, [layer]);
  expect((await fetch(`${host}/.well-known/zu-svc`)).status).toBe(200);
  expect((await fetch(`${directory}/did:plc:aaaaaaaaaaaaaaaaaaaaaaaa`)).status).toBe(404);

  await app.dispose();
  app = undefined;
  await expect(fetch(`${host}/.well-known/zu-svc`)).rejects.toThrow();
});

test("a required row that cannot activate stops the start, and says why", async () => {
  const { layer } = await testLayer();
  const broken: Layer = { source: "broken", patches: [{ op: "config", id: "http", config: { port: "not a port" } }] };
  const failed = await boot(profiles.dev, [layer, broken]).catch((err: unknown) => err);
  expect(failed).toBeInstanceOf(BootError);
  const failures = (failed as BootError).failures;
  expect(failures.find((f) => f.id === "http")).toMatchObject({ required: true, reason: expect.stringMatching(/port/) });
  expect(failures.find((f) => f.id === "did")).toMatchObject({ required: true, reason: "waiting for http" });
});

test("turning a service row off takes its endpoints, and those of the rows that need it, off ctx.http", async () => {
  const { layer, host } = await testLayer();
  app = await boot(profiles.dev, [layer]);
  const http = app.ctx.get("http");
  expect(http?.paths()).toEqual([
    "dev-handle",
    "pol-city",
    "pol-garden/",
    "pol-log",
    "pol-near",
    "pol-near/",
    "rasl/",
    "zu-blob/",
    "zu-did",
    "zu-diff",
    "zu-live",
    "zu-login",
    "zu-recs",
    "zu-relay/",
    "zu-svc",
    "zu-svc/",
  ]);

  await app.loader.update("records", { disabled: true });
  await app.loader.await();
  expect(http?.paths()).toEqual(["dev-handle", "zu-did", "zu-login", "zu-relay/", "zu-svc", "zu-svc/"]);
  expect((await fetch(`${host}/.well-known/zu-recs?by=did:zu:aaaaaaaaaaaaaaaaaaaaaaaa`)).status).toBe(404);
  expect((await fetch(`${host}/.well-known/zu-svc`)).status).toBe(200);
});

test("a required row that is turned off does not stop the start", async () => {
  const { layer } = await testLayer();
  app = await boot(profiles.dev, [layer, { source: "off", patches: [{ op: "disabled", id: "blobs", disabled: true }] }]);
  expect(app.loader.store.blobs?.innerFiber).toBeUndefined();
});
