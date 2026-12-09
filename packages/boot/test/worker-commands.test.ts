import { inspectBundleInWorker, prepareWorkerPlugin, SandboxError, WorkerSandbox } from "@pol/boot/sandbox";
import { actionErrorOf } from "@pol/contract/outcome";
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

test("WorkerSandbox.invokeCommand rejects Context, Fiber, Service, CryptoKey, and cyclic args with SandboxError", async () => {
  const root = await createHost();
  const secretKey = await globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const echoCode = `(require) => {
    const { defineCommands } = require("@pol/app-kit");
    return {
      name: "echoer",
      commands: defineCommands({
        ping: {
          doc: "Echo ping.",
          effect: "read",
          run: async (args) => ({ ok: true, data: args }),
        },
      }),
      apply() {},
    };
  }`;

  const box = await WorkerSandbox.start(root, "echoer", echoCode, { timeoutMs: 500 });
  cleanups.push(() => box.terminate());

  const cyclic: Record<string, unknown> = { label: "loop" };
  cyclic.self = cyclic;

  const hiddenKey: Record<string, unknown> = { label: "hidden" };
  Object.defineProperty(hiddenKey, "secret", { value: secretKey, enumerable: false });

  await expect(box.invokeCommand("ping", { ctx: root })).rejects.toBeInstanceOf(SandboxError);
  await expect(box.invokeCommand("ping", { fiber: root.fiber })).rejects.toBeInstanceOf(SandboxError);
  await expect(box.invokeCommand("ping", { svc: root.keys })).rejects.toBeInstanceOf(SandboxError);
  await expect(box.invokeCommand("ping", { key: secretKey })).rejects.toBeInstanceOf(SandboxError);
  await expect(box.invokeCommand("ping", hiddenKey)).rejects.toBeInstanceOf(SandboxError);
  await expect(box.invokeCommand("ping", cyclic)).rejects.toBeInstanceOf(SandboxError);

  expect(box.terminated).toBe(false);
  expect(await box.invokeCommand("ping", {})).toEqual({ ok: true, data: {} });
});

test("Worker guest exposes refusal, preserves canonical SAID protocol words and nextStep, and rejects non-plain map inputs", async () => {
  const root = await createHost();
  const guestCode = `(require) => {
    const { defineCommands, refusal, s } = require("@pol/app-kit");
    const commands = defineCommands({
      act: {
        doc: "Exercise refusal and protocol words.",
        effect: "write",
        args: s.object({
          kind: s.string(40),
          word: s.optional(s.string(40)),
          nextStep: s.optional(s.string(120)),
          service: s.optional(s.string(40)),
        }),
        run: async ({ kind, word, nextStep, service }) => {
          if (kind === "refusal") throw refusal("Entry {name} is taken.", { name: "alpha" });
          if (kind === "refusalPlain") throw refusal("Already archived.");
          if (kind === "word" && word) {
            throw Object.assign(new Error("raw error text"), {
              word,
              ...(nextStep !== undefined ? { nextStep } : {}),
              ...(service !== undefined ? { service } : {}),
            });
          }
          return { ok: true, data: { kind } };
        },
      },
      checkNonPlain: {
        doc: "Verify guest plain-map validation on Map and Date.",
        effect: "read",
        run: async () => {
          const inner = defineCommands({
            probe: {
              doc: "Probe map.",
              effect: "read",
              args: s.object({ tag: s.optional(s.string(20)) }),
              run: async () => ({ ok: true, data: "unexpected" }),
            },
          });
          const fromMap = await inner.probe.run(new Map([["tag", "x"]]));
          const fromDate = await inner.probe.run(new Date(0));
          const schemaMap = s.record(s.string(10)).is(new Map());
          const schemaDate = s.object({}).is(new Date(0));
          return {
            ok: true,
            data: {
              mapOk: fromMap.ok,
              mapCode: fromMap.ok ? "" : fromMap.error.code,
              dateOk: fromDate.ok,
              dateCode: fromDate.ok ? "" : fromDate.error.code,
              schemaMap,
              schemaDate,
            },
          };
        },
      },
    });
    return {
      name: "words-probe",
      commands,
      apply() {},
    };
  }`;

  const box = await WorkerSandbox.start(root, "words-probe", guestCode);
  cleanups.push(() => box.terminate());

  expect(await box.invokeCommand("act", { kind: "refusal" })).toEqual({
    ok: false,
    error: {
      code: "conflict",
      retryable: false,
      messageKey: "Entry {name} is taken.",
      messageValues: { name: "alpha" },
    },
  });

  expect(await box.invokeCommand("act", { kind: "refusalPlain" })).toEqual({
    ok: false,
    error: {
      code: "conflict",
      retryable: false,
      messageKey: "Already archived.",
    },
  });

  expect(await box.invokeCommand("act", { kind: "word", word: "auth", nextStep: "Unlock an identity first." })).toEqual({
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "Sign in first.",
      nextStep: "Unlock an identity first.",
    },
  });

  expect(await box.invokeCommand("act", { kind: "word", word: "registering", nextStep: "Wait for PLC registration." })).toEqual({
    ok: false,
    error: {
      code: "unavailable",
      retryable: true,
      messageKey: "Registering with PLC. Try again in a moment.",
      nextStep: "Wait for PLC registration.",
    },
  });

  const protocolWords = [
    "auth",
    "offline",
    "timeout",
    "busy",
    "stale",
    "full",
    "big",
    "unregistered",
    "registering",
    "bad",
    "deny",
    "closed",
    "none",
    "broken",
    "needs_approval",
    "outcome_unknown",
    "unknown_word",
  ];
  for (const word of protocolWords) {
    const res = await box.invokeCommand("act", { kind: "word", word });
    expect(res, word).toEqual({ ok: false, error: actionErrorOf(Object.assign(new Error("raw"), { word })) });
  }
  expect(await box.invokeCommand("act", { kind: "word", word: "full", service: "ai" })).toEqual({
    ok: false,
    error: actionErrorOf(Object.assign(new Error("raw"), { word: "full", service: "ai" })),
  });

  expect(await box.invokeCommand("checkNonPlain", {})).toEqual({
    ok: true,
    data: {
      mapOk: false,
      mapCode: "invalid",
      dateOk: false,
      dateCode: "invalid",
      schemaMap: false,
      schemaDate: false,
    },
  });
});

test("prepareWorkerPlugin accepts >16 MB Uint8Array command arguments without property-enumeration RangeError", async () => {
  const root = await createHost();
  const code = `(require) => {
    const { defineCommands, s } = require("@pol/app-kit");
    return {
      name: "largebytes",
      inject: ["commands"],
      apply(ctx) {
        ctx.commands.register(defineCommands({
          ingest: {
            doc: "Ingest a >16 MB binary payload.",
            effect: "write",
            args: s.object({ bytes: s.bytes(50 * 1024 * 1024) }),
            run: async ({ bytes }) => ({
              ok: true,
              data: { len: bytes.byteLength, head: bytes[0], tail: bytes[bytes.byteLength - 1] },
            }),
          },
        }));
      },
    };
  }`;

  const prepared = await prepareWorkerPlugin("largebytes", code);
  cleanups.push(() => prepared.dispose());
  await root.use(prepared.plugin);

  const size = 17 * 1024 * 1024;
  const payload = new Uint8Array(size);
  payload[0] = 0x25;
  payload[size - 1] = 0x46;

  const res = await prepared.invokeCommand("ingest", { bytes: payload });
  expect(res).toEqual({
    ok: true,
    data: { len: size, head: 0x25, tail: 0x46 },
  });
});
