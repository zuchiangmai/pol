import { type AppContext, cell, defineCommands, s } from "@pol/app-kit";
import { boot, type Profile } from "@pol/boot";
import { WorkerSandbox } from "@pol/boot/sandbox";
import type { AppCommandBus } from "@pol/contract/app";
import { appId, type Listing, type ShippedEntry } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import { afterEach, expect, test, vi } from "vitest";
import type { AppsService } from "../src/index.ts";

const SHIPPED: readonly ShippedEntry[] = [
  {
    name: "spaces",
    title: "Spaces",
    summary: "Public rooms and booking requests",
    version: "0.1.2",
    category: "Spaces",
    icon: "p-agora",
    color: "teal",
    default: true,
    for: [],
    desk: true,
    cid: "cid-spaces",
    grants: {},
    services: [],
  },
  {
    name: "bulletin",
    title: "Bulletin",
    summary: "City notices and announcements",
    version: "0.1.20",
    category: "Events",
    icon: "p-herald",
    color: "clay",
    default: true,
    for: [],
    desk: true,
    cid: "cid-bulletin",
    grants: {},
    services: [],
  },
  {
    name: "caller",
    title: "Caller",
    summary: "Sandboxed plugin invoking sibling apps via commandBus",
    version: "0.1.0",
    category: "AI",
    icon: "p-grammateus",
    color: "clay",
    default: false,
    for: [],
    desk: true,
    cid: "cid-caller",
    grants: {},
    services: [],
  },
];

const PUBLISHER = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const WORKER_ID = appId(PUBLISHER, "ledger");

function createSpacesPlugin(bookings: Array<{ readonly room: string; readonly hours: number }>) {
  return {
    name: "spaces",
    apply(ctx: AppContext<never>) {
      const state = cell(bookings.length);
      const commands = defineCommands(
        {
          list: {
            doc: "List booked rooms.",
            effect: "read",
            args: s.object({
              limit: s.optional(s.int()),
              cursor: s.optional(s.string()),
            }),
            ret: s.object({
              bookings: s.array(s.object({ room: s.string(), hours: s.int() })),
              nextCursor: s.optional(s.string()),
            }),
            run: async () => ({ ok: true, data: { bookings: [...bookings] } }),
          },
          book: {
            doc: "Book a community room.",
            effect: "write",
            args: s.object({
              room: s.string(80),
              hours: s.int(),
            }),
            ret: s.object({
              booked: s.boolean(),
              total: s.int(),
            }),
            run: async (args) => {
              bookings.push({ room: args.room, hours: args.hours });
              state.set(bookings.length);
              return { ok: true, data: { booked: true, total: bookings.length } };
            },
          },
          cancelAll: {
            doc: "Cancel every room booking.",
            effect: "write",
            confirm: true,
            args: s.object({
              reason: s.string(120),
            }),
            ret: s.object({
              cleared: s.int(),
            }),
            run: async () => {
              const cleared = bookings.length;
              bookings.length = 0;
              state.set(0);
              return { ok: true, data: { cleared } };
            },
          },
        },
        { app: "spaces" },
      );
      ctx.provide("model.spaces", { sources: { count: state }, commands });
    },
  };
}

function createBulletinPlugin(notices: string[]) {
  return {
    name: "bulletin",
    apply(ctx: AppContext<never>) {
      const state = cell(notices.length);
      const commands = defineCommands(
        {
          post: {
            doc: "Post a city notice.",
            effect: "write",
            args: s.object({
              text: s.string(500),
            }),
            ret: s.object({
              posted: s.boolean(),
              count: s.int(),
            }),
            run: async (args) => {
              notices.push(args.text);
              state.set(notices.length);
              return { ok: true, data: { posted: true, count: notices.length } };
            },
          },
        },
        { app: "bulletin" },
      );
      ctx.provide("model.bulletin", { sources: { count: state }, commands });
    },
  };
}

function createCallerPlugin() {
  return {
    name: "caller",
    inject: { required: [], optional: ["commandBus"] } as const,
    apply(ctx: AppContext<never, "commandBus">) {
      const state = cell("ready");
      const commands = defineCommands(
        {
          forwardBook: {
            doc: "Discover apps and book a room through ctx.commandBus.",
            effect: "write",
            args: s.object({
              room: s.string(80),
              hours: s.int(),
            }),
            ret: s.object({
              discovered: s.array(s.string()),
              booked: s.boolean(),
            }),
            run: async (args) => {
              const bus = ctx.commandBus;
              if (!bus) {
                return {
                  ok: false,
                  error: { code: "unavailable", retryable: false, messageKey: "commandBus missing" },
                };
              }
              const apps = await bus.listApps();
              const res = await bus.invoke("spaces", "book", { room: args.room, hours: args.hours });
              if (!res.ok) return res;
              return {
                ok: true,
                data: {
                  discovered: apps.map((a) => a.app),
                  booked: true,
                },
              };
            },
          },
        },
        { app: "caller" },
      );
      ctx.provide("model.caller", { sources: { state }, commands });
    },
  };
}

const workerListing: Listing = {
  id: WORKER_ID,
  cid: "cid-ledger-1",
  publisher: PUBLISHER,
  name: "ledger",
  title: "Ledger",
  summary: "Third-party worker ledger",
  version: "0.1.0",
  notes: "",
  code: `(require) => ({
    version: "0.1.0",
    commands: {
      tally: {
        doc: "Tally a ledger amount.",
        effect: "read",
        args: { type: "map", req: ["amount"], fields: { amount: { type: "integer" } } },
        ret: { type: "map", req: ["doubled"], fields: { doubled: { type: "integer" } } },
        run: async (args) => ({ ok: true, data: { doubled: args.amount * 2 } }),
      },
    },
    apply() {},
  })`,
  grants: {},
  services: [],
  category: "Tools",
  icon: "a-sheet",
  color: "blue",
  for: [],
  desk: true,
  at: 0,
};

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function setupHarness(
  shipped: readonly ShippedEntry[] = SHIPPED,
  extraModules: Readonly<Record<string, () => Promise<unknown>>> = {},
) {
  const bookings: Array<{ readonly room: string; readonly hours: number }> = [];
  const notices: string[] = [];
  const modules = {
    ...deviceModules,
    "@pol/apps": async () => (await import("../src/index.ts")).AppsService,
    "@pol/views": async () => (await import("@pol/views")).ViewService,
    "@pol-market/spaces": async () => createSpacesPlugin(bookings),
    "@pol-market/bulletin": async () => createBulletinPlugin(notices),
    "@pol-market/caller": async () => createCallerPlugin(),
    ...extraModules,
  };
  const profile: Profile = {
    name: "test-command-bus",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          {
            op: "insert",
            row: {
              id: "apps",
              name: "@pol/apps",
              config: { shipped, lazy: true },
            },
          },
        ],
      },
    ],
  };
  const running = await boot(profile, [], { modules });
  stop = running.dispose;
  await running.loader.await();
  const apps = running.ctx.get("apps") as AppsService;
  const bus = running.ctx.get("commandBus") as AppCommandBus;
  return { apps, bus, bookings, notices, loader: running.loader };
}

test("a plugin starting up can wake a disabled sibling and inspect its commands before its own activation finishes", async () => {
  const { bus, loader } = await setupHarness([]);
  const { gate, release } = holdActivation();
  let found: string | undefined;
  const unregister = loader.provideModules("@probe/", async (name) => {
    if (name === "spaces") return createSpacesPlugin([]);
    return {
      name: "reader",
      async apply() {
        const schema = await Promise.race([bus.describeApp("spaces"), gate]);
        if (schema) found = schema.app;
      },
    };
  });
  await loader.create({ id: "app-spaces", name: "@probe/spaces", disabled: true });
  const starting = loader.create({ id: "reader", name: "@probe/reader" });
  try {
    await vi.waitFor(() => expect(found).toBe("spaces"));
  } finally {
    release();
    await starting;
    unregister();
  }
});

test("listApps and describeApp wake lazy first-party and third-party worker plugins in memory", async () => {
  const { apps, bus } = await setupHarness();
  await apps.install(workerListing, CITY, {});

  const spacesSchema = await bus.describeApp("spaces");
  expect(spacesSchema?.app).toBe("spaces");
  expect(spacesSchema?.title).toBe("Spaces");
  expect(spacesSchema?.icon).toBe("p-agora");
  expect(spacesSchema?.color).toBe("teal");
  expect(Object.keys(spacesSchema?.commands ?? {}).sort()).toEqual(["book", "cancelAll", "list"]);

  const listed = await bus.listApps();
  expect(listed.map((entry) => entry.app)).toEqual(["bulletin", "caller", "ledger", "spaces"]);
  expect(listed.map((entry) => ({ app: entry.app, icon: entry.icon, color: entry.color }))).toEqual([
    { app: "bulletin", icon: "p-herald", color: "clay" },
    { app: "caller", icon: "p-grammateus", color: "clay" },
    { app: "ledger", icon: "a-sheet", color: "blue" },
    { app: "spaces", icon: "p-agora", color: "teal" },
  ]);

  const workerSchema = await bus.describeApp("ledger");
  expect(workerSchema?.title).toBe("Ledger");
  expect(workerSchema?.icon).toBe("a-sheet");
  expect(workerSchema?.color).toBe("blue");
  expect(workerSchema?.commands.tally?.effect).toBe("read");

  const workerInvoke = await bus.invoke("ledger", "tally", { amount: 21 });
  expect(workerInvoke).toEqual({ ok: true, data: { doubled: 42 } });
});

test("shipped device plugins without a workshop listing expose fallback icon and color on commandBus", async () => {
  const { bus, loader } = await setupHarness([], {
    "@pol/app-notes": async () => ({
      name: "app-notes",
      about: { title: "Notes", summary: "Personal signed notes", version: "0.0.0" },
      apply(ctx: AppContext<never>) {
        const commands = defineCommands(
          {
            list: {
              doc: "List personal notes.",
              effect: "read",
              args: s.object({}),
              ret: s.object({ count: s.int() }),
              run: async () => ({ ok: true, data: { count: 0 } }),
            },
          },
          { app: "notes" },
        );
        ctx.provide("model.notes", { sources: {}, commands });
      },
    }),
  });
  await loader.create({ id: "app-notes", name: "@pol/app-notes" });
  const described = await bus.describeApp("notes");
  expect(described?.app).toBe("notes");
  expect(described?.title).toBe("Notes");
  expect(described?.icon).toBe("p-stele");
  expect(described?.color).toBe("ink");
  const listed = await bus.listApps();
  expect(listed.find((entry) => entry.app === "notes")).toMatchObject({
    app: "notes",
    title: "Notes",
    icon: "p-stele",
    color: "ink",
  });
});

const oldWorkerListing = {
  ...workerListing,
  cid: "cid-ledger-old",
  code: `() => ({
    types: [{ type: "ledger/old", word: "Old", reach: "device", growth: "state" }],
    apply() {},
  })`,
};

function holdActivation() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

test.each(["disable", "uninstall"])("after %s a late Worker cannot publish types or replace the active commands", async (operation) => {
  const { apps, bus } = await setupHarness();
  const { gate, release } = holdActivation();
  let obsolete: WorkerSandbox | undefined;
  const evaluate = WorkerSandbox.evaluate;
  const preparing = vi.spyOn(WorkerSandbox, "evaluate").mockImplementationOnce(async (...args) => {
    await gate;
    obsolete = await evaluate(...args);
    return obsolete;
  });
  try {
    const pending = apps.install(oldWorkerListing, CITY, {});
    await vi.waitFor(() => expect(preparing).toHaveBeenCalledOnce());
    if (operation === "disable") await apps.setEnabled(WORKER_ID, false);
    else {
      await apps.uninstall(WORKER_ID);
      await apps.install(workerListing, CITY, {});
    }
    release();
    await pending;
    await vi.waitFor(() => expect(obsolete?.terminated).toBe(true));
    expect(apps.types().has("ledger/old")).toBe(false);
    expect(apps.installed(WORKER_ID)?.error).toBeUndefined();
    if (operation === "disable") {
      await apps.setEnabled(WORKER_ID, true);
      expect(apps.types().has("ledger/old")).toBe(true);
    } else {
      expect(apps.workerCommandsOf(WORKER_ID)?.commands().tally?.effect).toBe("read");
      expect(await bus.invoke("ledger", "tally", { amount: 21 })).toEqual({ ok: true, data: { doubled: 42 } });
    }
  } finally {
    release();
    preparing.mockRestore();
    await obsolete?.terminate();
  }
});

test("a late Worker disposal cannot remove a replacement installed during reload", async () => {
  const { apps, bus, loader } = await setupHarness();
  await apps.install(oldWorkerListing, CITY, {});
  const { gate, release } = holdActivation();
  const terminate = WorkerSandbox.prototype.terminate;
  const disposing = vi.spyOn(WorkerSandbox.prototype, "terminate").mockImplementationOnce(async function (this: WorkerSandbox, reason) {
    await gate;
    return terminate.call(this, reason);
  });
  try {
    const pending = Promise.allSettled([loader.import(`@app/${WORKER_ID}`)]);
    await vi.waitFor(() => expect(disposing).toHaveBeenCalledOnce());
    await apps.uninstall(WORKER_ID);
    await apps.install(workerListing, CITY, {});
    release();
    const [reload] = await pending;
    expect(reload.status).toBe("rejected");
    expect(apps.installed(WORKER_ID)?.error).toBeUndefined();
    expect(apps.types().has("ledger/old")).toBe(false);
    expect(apps.workerCommandsOf(WORKER_ID)?.commands().tally?.effect).toBe("read");
    expect(await bus.invoke("ledger", "tally", { amount: 21 })).toEqual({ ok: true, data: { doubled: 42 } });
  } finally {
    release();
    disposing.mockRestore();
  }
});

test("invoke enforces DRISL arg validation, confirm guard, dryRun, idempotency, and cross-plugin facade calls", async () => {
  const { bus, bookings, notices } = await setupHarness();

  const badType = await bus.invoke("spaces", "book", { room: "Hall A", hours: "two" });
  expect(badType.ok).toBe(false);
  if (!badType.ok) {
    expect(badType.error.code).toBe("invalid");
    expect(badType.error.field).toBe("hours");
  }

  const dryBook = await bus.invoke("spaces", "book", { room: "Hall A", hours: 2 }, { dryRun: true });
  expect(dryBook.ok).toBe(true);
  if (dryBook.ok) {
    expect(dryBook.data).toMatchObject({
      dryRun: true,
      app: "spaces",
      command: "book",
      effect: "write",
      confirm: false,
      args: { room: "Hall A", hours: 2 },
    });
  }
  expect(bookings).toHaveLength(0);

  const booked = await bus.invoke("spaces", "book", { room: "Hall A", hours: 2 }, { idempotencyKey: "idem-1" });
  expect(booked).toEqual({ ok: true, data: { booked: true, total: 1 } });

  const duplicate = await bus.invoke("spaces", "book", { room: "Hall A", hours: 2 }, { idempotencyKey: "idem-1" });
  expect(duplicate).toEqual({ ok: true, data: { booked: true, total: 1 } });
  expect(bookings).toHaveLength(1);

  const conflict = await bus.invoke("spaces", "book", { room: "Hall B", hours: 3 }, { idempotencyKey: "idem-1" });
  expect(conflict.ok).toBe(false);
  if (!conflict.ok) expect(conflict.error.code).toBe("conflict");

  const listed = await bus.invoke("spaces", "list");
  expect(listed).toEqual({ ok: true, data: { bookings: [{ room: "Hall A", hours: 2 }] } });

  const posted = await bus.invoke("bulletin", "post", { text: "Town hall at 18:00" });
  expect(posted).toEqual({ ok: true, data: { posted: true, count: 1 } });
  expect(notices).toEqual(["Town hall at 18:00"]);

  const dryConfirm = await bus.invoke("spaces", "cancelAll", { reason: "Weather" }, { dryRun: true });
  expect(dryConfirm.ok).toBe(true);
  expect(bookings).toHaveLength(1);

  const unconfirmed = await bus.invoke("spaces", "cancelAll", { reason: "Weather" });
  expect(unconfirmed.ok).toBe(false);
  if (!unconfirmed.ok) expect(unconfirmed.error.code).toBe("needs_approval");
  expect(bookings).toHaveLength(1);

  const confirmed = await bus.invoke("spaces", "cancelAll", { reason: "Weather" }, { confirmed: true });
  expect(confirmed).toEqual({ ok: true, data: { cleared: 1 } });
  expect(bookings).toHaveLength(0);

  const viaFacade = await bus.invoke("caller", "forwardBook", { room: "Library", hours: 3 });
  expect(viaFacade).toEqual({
    ok: true,
    data: {
      discovered: ["bulletin", "caller", "spaces"],
      booked: true,
    },
  });
  expect(bookings).toEqual([{ room: "Library", hours: 3 }]);
});
