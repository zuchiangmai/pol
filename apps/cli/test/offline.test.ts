import { createServer, type Server, type Socket } from "node:net";
import { type App, boot, type Layer, REQUIRED } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test } from "vitest";

let device: App | undefined;
let silent: Server | undefined;
const sockets = new Set<Socket>();

afterEach(async () => {
  await device?.dispose();
  device = undefined;
  for (const socket of sockets) socket.destroy();
  await new Promise<void>((resolve) => (silent ? silent.close(() => resolve()) : resolve()));
});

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
      { op: "disabled", id: "confirm", disabled: true },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true } },
    ],
  };
  const started = Date.now();
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  expect(Date.now() - started).toBeLessThan(3_000);
  const entries = new Map([...device.loader.entries()].map((entry) => [entry.options.id, entry]));
  for (const id of REQUIRED.device) {
    const entry = entries.get(id);
    if (!entry || entry.options.disabled) continue;
    expect(entry.innerFiber, id).toBeDefined();
  }
  expect(device.ctx.get("store")).toBeDefined();
  expect(device.ctx.get("sync")).toBeDefined();
});
