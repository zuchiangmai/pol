import type { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { type App, audit, BootError, boot, type ModuleTable, type Profile, REQUIRED } from "../src/index.ts";
import { about as logAbout } from "../src/log.ts";

let app: App | undefined;

afterEach(async () => {
  await app?.dispose();
  app = undefined;
});

const okPlugin = (name: string) => ({
  name,
  apply(_ctx: Context) {},
});

const brokenLoader = (reason: string) => async () => {
  throw new Error(reason);
};

const HEADLESS_DEVICE_ROWS = ["keys", "services", "env", "confirm", "data", "link", "store", "sync", "files", "projections"] as const;

test("REQUIRED unifies device kernel and page UI rows while excluding views, apps, and ui", () => {
  expect(REQUIRED.device).toEqual([
    ...HEADLESS_DEVICE_ROWS,
    "ui-renderer",
    "locale",
    "ui-layout",
    "ui-city",
    "commands",
    "cli-runner",
    "mcp",
    "daemon",
  ]);
  expect(REQUIRED.device).not.toContain("views");
  expect(REQUIRED.device).not.toContain("apps");
  expect(REQUIRED.device).not.toContain("ui");
  expect(logAbout).toMatchObject({ title: "Log", summary: "Prints the log of this tree" });
});

test("headless device profile without UI rows boots with warnings when views or apps fails to start", async () => {
  const rows = [...HEADLESS_DEVICE_ROWS, "views", "apps"];
  const profile: Profile = {
    name: "test-device",
    kind: "device",
    runtime: "node",
    layers: [
      {
        source: "test",
        patches: rows.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })),
      },
    ],
  };
  const modules: ModuleTable = {
    ...Object.fromEntries(rows.map((id) => [`mod-${id}`, async () => okPlugin(id)])),
    "mod-views": brokenLoader("views exploded"),
    "mod-apps": brokenLoader("apps exploded"),
  };

  app = await boot(profile, [], { modules });

  const entries = new Map([...app.loader.entries()].map((e) => [e.options.id, e]));
  for (const id of REQUIRED.device) {
    const entry = entries.get(id);
    if (!entry || entry.options.disabled) continue;
    expect(entry.innerFiber, id).toBeDefined();
  }
  expect(entries.has("ui-renderer")).toBe(false);
  const failures = await audit(app.loader, REQUIRED.device);
  expect(failures.find((f) => f.id === "views")).toMatchObject({ required: false });
  expect(failures.find((f) => f.id === "apps")).toMatchObject({ required: false });
  const bootWarns = app.ctx.logger.buffer.filter((m) => m.name === "boot" && m.type === "warn").map((m) => String(m.args[0] ?? ""));
  expect(bootWarns.some((w) => w.startsWith("views:"))).toBe(true);
  expect(bootWarns.some((w) => w.startsWith("apps:"))).toBe(true);
});

test("browser device profile with UI rows boots with warnings when views, apps, or ui fails to start", async () => {
  const rows = [...REQUIRED.device, "views", "apps", "ui"];
  const profile: Profile = {
    name: "test-page",
    kind: "device",
    runtime: "browser",
    layers: [
      {
        source: "test",
        patches: rows.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })),
      },
    ],
  };
  const modules: ModuleTable = {
    ...Object.fromEntries(rows.map((id) => [`mod-${id}`, async () => okPlugin(id)])),
    "mod-views": brokenLoader("views failed"),
    "mod-apps": brokenLoader("apps failed"),
    "mod-ui": brokenLoader("ui failed"),
  };

  app = await boot(profile, [], { modules });

  for (const id of REQUIRED.device) {
    expect([...app.loader.entries()].find((e) => e.options.id === id)?.innerFiber, id).toBeDefined();
  }
  const failures = await audit(app.loader, REQUIRED.device);
  expect(failures.find((f) => f.id === "views")).toMatchObject({ required: false });
  expect(failures.find((f) => f.id === "apps")).toMatchObject({ required: false });
  expect(failures.find((f) => f.id === "ui")).toMatchObject({ required: false });
  const bootWarns = app.ctx.logger.buffer.filter((m) => m.name === "boot" && m.type === "warn").map((m) => String(m.args[0] ?? ""));
  expect(bootWarns.some((w) => w.startsWith("views:"))).toBe(true);
  expect(bootWarns.some((w) => w.startsWith("apps:"))).toBe(true);
  expect(bootWarns.some((w) => w.startsWith("ui:"))).toBe(true);
});

test("tree still throws BootError when a required kernel row fails to start", async () => {
  const profile: Profile = {
    name: "test-page-fail",
    kind: "device",
    runtime: "browser",
    layers: [
      {
        source: "test",
        patches: REQUIRED.device.map((id) => ({ op: "insert" as const, row: { id, name: `mod-${id}` } })),
      },
    ],
  };
  const modules: ModuleTable = {
    ...Object.fromEntries(REQUIRED.device.map((id) => [`mod-${id}`, async () => okPlugin(id)])),
    "mod-ui-renderer": brokenLoader("renderer failed"),
  };

  const err = await boot(profile, [], { modules }).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BootError);
  expect((err as BootError).failures.find((f) => f.id === "ui-renderer")).toMatchObject({ required: true });
});
