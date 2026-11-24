// Local first (zumind 0143): the device's data authority is the device, and
// the city's host is where it syncs. So the device starts from its shipped
// profile with no host and no directory at all, the very first time, and
// every required row comes up without waiting for the network.

import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer, REQUIRED } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { afterEach, expect, test } from "vitest";
import { profiles } from "../src/profiles.ts";

let device: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await device?.dispose();
  device = undefined;
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
});

/** A host that takes the connection and never answers, as a stuck relay does. */
function silentHost(): Promise<string> {
  return new Promise((resolve, reject) => {
    silent = createServer((socket) => sockets.add(socket)).listen(0, "127.0.0.1", () => {
      const address = silent?.address();
      if (typeof address === "object" && address !== null) resolve(`http://127.0.0.1:${address.port}`);
      else reject(new Error("no port"));
    });
  });
}

test("with a host and a directory that never answer, the device starts from its profile and every required row is up", async () => {
  const nowhere = await silentHost();
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      // The dialog needs a page; it is a required row that a layer may turn off.
      { op: "disabled", id: "confirm", disabled: true },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
    ],
  };
  const started = Date.now();
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  // Starting does not sit out a network timeout.
  expect(Date.now() - started).toBeLessThan(3_000);
  for (const id of REQUIRED.device) {
    if (id === "confirm") continue;
    expect([...device.loader.entries()].find((entry) => entry.options.id === id)?.innerFiber, id).toBeDefined();
  }
  expect(device.ctx.get("store")).toBeDefined();
  expect(device.ctx.get("sync")).toBeDefined();
});
