import { inspectBundleInWorker, prepareWorkerPlugin, SandboxError, WorkerSandbox } from "@pol/boot/sandbox";
import { CityService, ClockService, DataService, KeyService, ProjectionService, RecordClient } from "@pol/device";
import { ViewService } from "@pol/views";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function createHost(): Promise<Context> {
  const root = new Context();
  await root.use(KeyService, { sensitive: [] });
  await root.use(DataService, { space: "personal", keep: "memory", name: "worker-cmd-data", attachToPod: false });
  await root.use(RecordClient, { directory: "https://dir.test", dev: true, keep: "memory", name: "worker-cmd-records" });
  await root.use(CityService, { city: CITY, label: "Zuzalu", freshMs: 5_000 });
  await root.use(ClockService);
  await root.use(ProjectionService);
  await root.use(ViewService, { open: ["app.page"] });
  root.keys.load({ did: ALICE, signer: secretKeySigner(randomSecretKey()) });
  cleanups.push(() => root.fiber.dispose());
  return root;
}

test("inspectBundleInWorker extracts static command descriptors without running apply(ctx)", async () => {
  const code = `(require) => {
    const { defineCommands, s } = require("@pol/app-kit");
    const commands = defineCommands({
      list: {
        doc: "List memo entries.",
        effect: "read",
        args: s.object({ limit: s.optional(s.doc(s.int(), "Max entries")) }),
        run: async () => ({ ok: true, data: { entries: [] } }),
      },
      write: {
        doc: "Create memo entry.",
        effect: "write",
        args: s.object({ body: s.text(200), raw: s.optional(s.bytes(64)) }),
        confirm: true,
        run: async ({ body }) => ({ ok: true, data: { saved: body } }),
      },
    });
    return {
      name: "memo",
      inject: ["data"],
      grants: { data: { read: ["memo/item"], write: ["memo/item"] } },
      commands,
      apply() {
        throw new Error("apply must not run during static inspection");
      },
    };
  }`;

  const inspected = await inspectBundleInWorker(code);
  expect(inspected.commands).toEqual({
    list: {
      doc: "List memo entries.",
      effect: "read",
      args: { type: "map", fields: { limit: { type: "integer", doc: "Max entries" } } },
    },
    write: {
      doc: "Create memo entry.",
      effect: "write",
      args: {
        type: "map",
        fields: { body: { type: "string" }, raw: { type: "bytes" } },
        req: ["body"],
      },
      confirm: true,
    },
  });
});

test("prepareWorkerPlugin registers commands in apply(ctx) and invokes read/write RPC with wire encoding and validation", async () => {
  const root = await createHost();
  const code = `(require) => {
    const { defineCommands, s } = require("@pol/app-kit");
    return {
      name: "memo",
      inject: ["data", "commands"],
      grants: { data: { read: ["memo/item"], write: ["memo/item"] } },
      apply(ctx) {
        ctx.commands.register(defineCommands({
          save: {
            doc: "Save a memo item.",
            effect: "write",
            args: s.object({ key: s.text(32), text: s.text(200), bytes: s.bytes(16) }),
            run: async ({ key, text, bytes }) => {
              await ctx.data.write("memo/item", key, { text, len: bytes.byteLength });
              return { ok: true, data: { key, echoed: bytes } };
            },
          },
          list: {
            doc: "List saved memo items.",
            effect: "read",
            run: async () => {
              const rows = await ctx.data.read("memo/item");
              return { ok: true, data: { count: rows.length, rows } };
            },
          },
        }));
      },
    };
  }`;

  const prepared = await prepareWorkerPlugin("memo", code);
  cleanups.push(() => prepared.dispose());
  const scoped = root.intercept("data", { read: ["memo/item"], write: ["memo/item"] });
  await scoped.use(prepared.plugin);

  expect(Object.keys(prepared.commands()).sort()).toEqual(["list", "save"]);

  const badRes = await prepared.invokeCommand("save", { key: "k1", text: "   ", bytes: new Uint8Array([1]) });
  expect(badRes).toMatchObject({
    ok: false,
    error: { code: "invalid", field: "text", retryable: false },
  });

  const saved = (await prepared.invokeCommand("save", {
    key: "k1",
    text: "Offline-ready memo",
    bytes: new Uint8Array([9, 8, 7]),
  })) as { ok: boolean; data: { key: string; echoed: Uint8Array } };
  expect(saved.ok).toBe(true);
  expect(saved.data.key).toBe("k1");
  expect(saved.data.echoed).toEqual(new Uint8Array([9, 8, 7]));

  expect(await prepared.invokeCommand("list")).toEqual({
    ok: true,
    data: { count: 1, rows: [{ key: "k1", value: { text: "Offline-ready memo", len: 3 } }] },
  });

  expect(await prepared.invokeCommand("missing")).toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
});

test("WorkerSandbox.invokeCommand preemptively terminates a hung Worker command after timeoutMs", async () => {
  const root = await createHost();
  const hungCode = `(require) => {
    const { defineCommands } = require("@pol/app-kit");
    return {
      name: "hung",
      commands: defineCommands({
        spin: {
          doc: "Infinite loop command.",
          effect: "read",
          run: async () => {
            for (;;) {}
          },
        },
      }),
      apply() {},
    };
  }`;

  const box = await WorkerSandbox.start(root, "hung", hungCode, { timeoutMs: 120 });
  cleanups.push(() => box.terminate());
  await expect(box.invokeCommand("spin", {})).rejects.toBeInstanceOf(SandboxError);
  expect(box.terminated).toBe(true);
});
