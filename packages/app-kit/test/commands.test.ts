import { spawnSync } from "node:child_process";
import { evaluateBundle } from "@pol/boot/sandbox";
import { bodyCid, descriptionProblem, utf8 } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  type ActionOutcome,
  type CommandArgs,
  type CommandData,
  type CommandMap,
  cell,
  commandToolsJsonSchema,
  createMemoryIdempotencyStore,
  defaultNextStepFor,
  defineCommands,
  deserializeActionOutcome,
  hashCommandInput,
  isFinalizedOutcome,
  isModel,
  type Model,
  type OutcomeError,
  refusal,
  refused,
  runCommand,
  s,
  serializeActionOutcome,
  toJsonSchema,
  unwrapCommands,
  unwrapOutcome,
} from "../src/index.ts";
import { MARKET_SHARED } from "../src/platform.ts";
import { checkCommandSchemas, checkCommandsOffline, failure } from "../src/testing.ts";

describe("s.* schema FieldDescription metadata and defineCommands", () => {
  test("derives descriptionProblem-clean FieldDescriptions from every s.* combinator", () => {
    const complex = s.doc(
      s.object({
        id: s.doc(s.string(64), "Short code"),
        title: s.text(200),
        ratio: s.number(),
        count: s.int(),
        pinned: s.boolean(),
        payload: s.bytes(64),
        mode: s.oneOf("draft", "live"),
        tags: s.array(s.text(32), 10),
        meta: s.record(s.string(100)),
        optA: s.optional(s.doc(s.int(), "Optional A")),
        optB: s.doc(s.optional(s.string(50)), "Optional B"),
      }),
      "Complex payload",
    );

    expect(complex.field).toEqual({
      type: "map",
      doc: "Complex payload",
      fields: {
        id: { type: "string", doc: "Short code" },
        title: { type: "string" },
        ratio: { type: "any" },
        count: { type: "integer" },
        pinned: { type: "boolean" },
        payload: { type: "bytes" },
        mode: { type: "string", enum: ["draft", "live"] },
        tags: { type: "list", items: { type: "string" } },
        meta: { type: "map" },
        optA: { type: "integer", doc: "Optional A" },
        optB: { type: "string", doc: "Optional B" },
      },
      req: ["id", "title", "ratio", "count", "pinned", "payload", "mode", "tags", "meta"],
    });

    expect(
      descriptionProblem({
        $type: "svc",
        v: 1,
        name: "demo",
        calls: { create: { args: complex.field } },
      }),
    ).toBeUndefined();

    expect(
      complex.is({
        id: "ev-1",
        title: "Town Hall",
        ratio: 1.5,
        count: 3,
        pinned: true,
        payload: new Uint8Array([1, 2, 3]),
        mode: "live",
        tags: ["governance"],
        meta: { room: "main" },
        optA: undefined,
      }),
    ).toBe(true);
    expect(s.bytes(2).is(new Uint8Array([1, 2, 3]))).toBe(false);

    const json = toJsonSchema(complex.field);
    expect(json.type).toBe("object");
    expect(json.description).toBe("Complex payload");
    expect(json.required).toEqual(["id", "title", "ratio", "count", "pinned", "payload", "mode", "tags", "meta"]);
  });

  test("defineCommands infers types, attaches descriptions, validates boundary args, and catches errors as ActionOutcome", async () => {
    const notices: { id: string; text: string }[] = [];
    const commands = defineCommands({
      today: {
        doc: "Read today summary.",
        effect: "read",
        run: async () => ({ ok: true, data: { total: notices.length } }),
      },
      list: {
        doc: "List notices.",
        effect: "read",
        args: s.object({
          limit: s.optional(s.doc(s.int(), "Maximum count")),
        }),
        ret: s.object({
          items: s.array(s.object({ id: s.string(), text: s.string() })),
        }),
        run: async ({ limit }) => ({
          ok: true,
          data: { items: limit === undefined ? [...notices] : notices.slice(0, limit) },
        }),
      },
      post: {
        doc: "Publish a notice.",
        effect: "write",
        args: s.object({
          text: s.doc(s.text(20), "Non-empty notice body"),
          mode: s.oneOf("public", "quiet"),
        }),
        errs: { forbidden: "Only coordinators may post." },
        confirm: ({ text }) => ({ title: "Publish?", rows: [["Notice", text]], yes: "Publish" }),
        run: async ({ text, mode }, env) => {
          if (env?.signal?.aborted) return refused("unavailable", "Something went wrong here.", undefined, "Retry without aborting.");
          if (text === "FORBIDDEN") throw failure("auth");
          if (text === "OFFLINE") throw failure("offline");
          if (text === "CONFLICT") throw refusal("Notice {text} already exists.", { text });
          if (text === "CRASH") throw new Error("SQLITE_CORRUPT_RAW");
          const item = { id: `${mode}-${notices.length + 1}`, text };
          notices.push(item);
          return { ok: true, data: item };
        },
      },
      takeDown: {
        doc: "Archive a notice by short code.",
        effect: "write",
        args: s.object({ id: s.text(40) }),
        confirm: true,
        run: async ({ id }) => ({ ok: true, data: { removed: id } }),
      },
    });

    const asCommandMap: CommandMap = commands;
    const model: Model = { sources: { ready: cell(true) }, commands: asCommandMap };
    expect(isModel(model)).toBe(true);

    expect(await commands.today.run({})).toEqual({ ok: true, data: { total: 0 } });
    expect(await commands.list.run({})).toEqual({ ok: true, data: { items: [] } });
    expect(await (commands.list.run as (raw: unknown) => ReturnType<typeof commands.list.run>)({ limit: undefined })).toEqual({
      ok: true,
      data: { items: [] },
    });

    const okPost = await commands.post.run({ text: "Water shutoff", mode: "public" });
    expect(okPost).toEqual({ ok: true, data: { id: "public-1", text: "Water shutoff" } });
    expect(await commands.list.run({ limit: 1 })).toEqual({
      ok: true,
      data: { items: [{ id: "public-1", text: "Water shutoff" }] },
    });

    const missingText = await (commands.post.run as (raw: unknown) => ReturnType<typeof commands.post.run>)({ mode: "public" });
    expect(missingText).toEqual({
      ok: false,
      error: {
        code: "invalid",
        field: "text",
        retryable: false,
        messageKey: "The content isn’t in the right format.",
        nextStep: expect.stringContaining("text"),
      },
    });

    const blankText = await commands.post.run({ text: "   ", mode: "public" });
    expect(blankText).toEqual({
      ok: false,
      error: {
        code: "invalid",
        field: "text",
        retryable: false,
        messageKey: "The content isn’t in the right format.",
        nextStep: expect.stringContaining("Non-empty notice body"),
      },
    });

    const badEnum = await (commands.post.run as (raw: unknown) => ReturnType<typeof commands.post.run>)({
      text: "Hello",
      mode: "secret",
    });
    expect(badEnum).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "mode", retryable: false },
    });

    const nonMap = await (commands.post.run as (raw: unknown) => ReturnType<typeof commands.post.run>)("not-a-map");
    expect(nonMap).toMatchObject({
      ok: false,
      error: { code: "invalid", retryable: false },
    });

    expect(await commands.post.run({ text: "FORBIDDEN", mode: "public" })).toEqual({
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Sign in first.",
        nextStep: defaultNextStepFor("forbidden"),
      },
    });
    expect(await commands.post.run({ text: "OFFLINE", mode: "public" })).toEqual({
      ok: false,
      error: {
        code: "offline",
        retryable: true,
        messageKey: "You’re offline.",
        nextStep: defaultNextStepFor("offline"),
      },
    });
    expect(await commands.post.run({ text: "CONFLICT", mode: "public" })).toEqual({
      ok: false,
      error: {
        code: "conflict",
        retryable: false,
        messageKey: "Notice {text} already exists.",
        messageValues: { text: "CONFLICT" },
        nextStep: defaultNextStepFor("conflict"),
      },
    });
    expect(await commands.post.run({ text: "CRASH", mode: "public" })).toEqual({
      ok: false,
      error: {
        code: "unavailable",
        retryable: true,
        messageKey: "Something went wrong here.",
        nextStep: defaultNextStepFor("unavailable"),
      },
    });

    const controller = new AbortController();
    controller.abort();
    expect(await commands.post.run({ text: "Hi", mode: "public" }, { signal: controller.signal })).toMatchObject({
      ok: false,
      error: { code: "unavailable", nextStep: "Retry without aborting." },
    });

    const tools = commandToolsJsonSchema("bulletin", commands);
    expect(tools.map((t) => t.name)).toEqual(["bulletin.today", "bulletin.list", "bulletin.post", "bulletin.takeDown"]);
    expect(checkCommandSchemas("bulletin", commands)).toEqual([]);
    expect(await checkCommandsOffline("bulletin", commands)).toEqual([]);
  });

  test("checkCommandSchemas and checkCommandsOffline catch malformed schemas and hung/failing offline reads with Fix guidance", async () => {
    const brokenSchema: CommandMap = {
      bad: {
        doc: "Broken req",
        effect: "read",
        args: { type: "map", fields: { a: { type: "string" } }, req: ["missing"] },
        run: async () => ({ ok: true, data: {} }),
      },
    };
    const schemaProblems = checkCommandSchemas("demo", brokenSchema);
    expect(schemaProblems[0]).toContain("[command-schema-valid]");
    expect(schemaProblems[0]).toContain("Fix:");

    const hungAndFailed = defineCommands({
      hangRead: {
        doc: "Awaits dead host.",
        effect: "read",
        run: () => new Promise(() => {}),
      },
      failRead: {
        doc: "Fails offline.",
        effect: "read",
        run: async () => refused("offline", "You’re offline."),
      },
      skipParameterizedRead: {
        doc: "Requires id.",
        effect: "read",
        args: s.object({ id: s.text(20) }),
        run: () => new Promise(() => {}),
      },
    });
    const offlineProblems = await checkCommandsOffline("demo", hungAndFailed, 40);
    expect(offlineProblems).toHaveLength(2);
    expect(offlineProblems[0]).toContain("[command-offline-ready] demo.hangRead hung");
    expect(offlineProblems[0]).toContain("Fix:");
    expect(offlineProblems[1]).toContain("[command-offline-ready] demo.failRead resolved ok=false");
    expect(offlineProblems[1]).toContain("Fix:");
  });

  test("rejects empty doc or invalid command names at definition time", () => {
    expect(() =>
      defineCommands({
        badDoc: { doc: "   ", effect: "read", run: async () => ({ ok: true, data: null }) },
      }),
    ).toThrow(/non-empty doc/);

    expect(() =>
      defineCommands({
        "Bad-Upper": { doc: "Upper", effect: "read", run: async () => ({ ok: true, data: null }) },
      }),
    ).toThrow(/command "Bad-Upper"/);
  });

  test("MARKET_SHARED exposes defineCommands and schema helpers inside compartment bundles", async () => {
    const bundle = `(require) => {
      const { cell, defineCommands, s } = require("@pol/app-kit");
      const commands = defineCommands({
        ping: {
          doc: "Ping local state.",
          effect: "read",
          args: s.object({ echo: s.optional(s.string(50)) }),
          run: async ({ echo }) => ({ ok: true, data: { pong: echo ?? "ok" } }),
        },
      });
      return {
        name: "probe",
        commands,
        model: { sources: { ok: cell(true) }, commands },
      };
    }`;
    const evaluated = evaluateBundle("probe", bundle, { shared: MARKET_SHARED }) as {
      readonly model: Model;
      readonly commands: CommandMap;
    };
    expect(isModel(evaluated.model)).toBe(true);
    expect(await evaluated.commands.ping?.run({ echo: "hello" })).toEqual({ ok: true, data: { pong: "hello" } });
  });

  test("standalone Node CLI waits out hung offline read commands without premature exit", () => {
    const appKitUrl = new URL("../src/index.ts", import.meta.url).href;
    const testingUrl = new URL("../src/testing.ts", import.meta.url).href;
    const repoRoot = new URL("../../..", import.meta.url).pathname;
    const script = [
      `import { defineCommands } from ${JSON.stringify(appKitUrl)};`,
      `import { checkCommandsOffline } from ${JSON.stringify(testingUrl)};`,
      `const commands = defineCommands({`,
      `  hangRead: { doc: "Awaits dead host.", effect: "read", run: () => new Promise(() => {}) },`,
      `});`,
      `const problems = await checkCommandsOffline("demo", commands, 50);`,
      `process.stdout.write(JSON.stringify(problems));`,
    ].join("\n");
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: repoRoot,
      encoding: "utf8",
      timeout: 5_000,
    });
    expect(res.status).toBe(0);
    const problems = JSON.parse(res.stdout) as string[];
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("[command-offline-ready] demo.hangRead hung");
  });

  test("rejects Blob, File, Map, and Date as non-plain-map inputs in schemas and defineCommands", async () => {
    const emptyObj = s.object({});
    const optObj = s.object({ tag: s.optional(s.string(20)) });
    const strRec = s.record(s.string(20));
    const nonPlainInputs: unknown[] = [
      new Blob(["hello"], { type: "text/plain" }),
      new File(["hello"], "note.txt", { type: "text/plain" }),
      new Map([["tag", "news"]]),
      new Date(0),
    ];

    for (const bad of nonPlainInputs) {
      expect(emptyObj.is(bad)).toBe(false);
      expect(optObj.is(bad)).toBe(false);
      expect(strRec.is(bad)).toBe(false);
    }
    expect(emptyObj.is(Object.create(null))).toBe(true);
    expect(strRec.is(Object.assign(Object.create(null) as Record<string, unknown>, { a: "ok" }))).toBe(true);

    const commands = defineCommands({
      inspect: {
        doc: "Inspect optional filter and metadata.",
        effect: "read",
        args: s.object({
          tag: s.optional(s.string(20)),
          meta: s.optional(s.record(s.string(20))),
        }),
        run: async ({ tag, meta }) => ({ ok: true, data: { tag: tag ?? "none", keys: Object.keys(meta ?? {}) } }),
      },
    });
    const runRaw = commands.inspect.run as (raw: unknown) => ReturnType<typeof commands.inspect.run>;

    for (const bad of nonPlainInputs) {
      const topRes = await runRaw(bad);
      expect(topRes).toMatchObject({
        ok: false,
        error: { code: "invalid", retryable: false },
      });
      const nestedRes = await runRaw({ meta: bad });
      expect(nestedRes).toMatchObject({
        ok: false,
        error: { code: "invalid", field: "meta", retryable: false },
      });
    }
  });

  test("unwrapOutcome unwraps sync and async outcomes while preserving error code, message, and domain fields", async () => {
    expect(unwrapOutcome({ ok: true, data: { id: "n1" } })).toEqual({ id: "n1" });
    expect(await unwrapOutcome(Promise.resolve<ActionOutcome<number>>({ ok: true, data: 42 }))).toBe(42);

    const domainFailure: ActionOutcome<string> = {
      ok: false,
      error: Object.assign(
        {
          code: "conflict" as const,
          field: "slug",
          retryable: false,
          messageKey: "Item {name} already exists.",
          messageValues: { name: "alpha" },
          nextStep: "Choose another slug.",
        },
        { conflict: { id: "e1" }, stale: true },
      ),
    };

    let caughtSync: unknown;
    try {
      unwrapOutcome(domainFailure);
    } catch (err) {
      caughtSync = err;
    }
    expect(caughtSync).toBeInstanceOf(Error);
    const typed = caughtSync as OutcomeError & { conflict?: unknown; stale?: unknown };
    expect(typed.message).toBe("Item alpha already exists.");
    expect(typed.code).toBe("conflict");
    expect(typed.field).toBe("slug");
    expect(typed.retryable).toBe(false);
    expect(typed.nextStep).toBe("Choose another slug.");
    expect(typed.conflict).toEqual({ id: "e1" });
    expect(typed.stale).toBe(true);

    await expect(unwrapOutcome(Promise.resolve(domainFailure))).rejects.toMatchObject({
      message: "Item alpha already exists.",
      code: "conflict",
      field: "slug",
    });
  });

  test("defineCommands enforces first-class write idempotency, conflict detection, and finalized-only caching", async () => {
    let writeRuns = 0;
    let readRuns = 0;
    let transientRuns = 0;
    let approvalRuns = 0;
    let invalidRuns = 0;
    const store = createMemoryIdempotencyStore();
    const commands = defineCommands(
      {
        create: {
          doc: "Create an entry.",
          effect: "write",
          args: s.object({ title: s.string(100), count: s.optional(s.int()) }),
          async run({ title, count }) {
            writeRuns += 1;
            return { ok: true, data: { seq: writeRuns, title, count: count ?? 0 } };
          },
        },
        list: {
          doc: "Read entries.",
          effect: "read",
          async run() {
            readRuns += 1;
            return { ok: true, data: { readRuns } };
          },
        },
        flaky: {
          doc: "Fails transiently once then succeeds.",
          effect: "write",
          args: s.object({ id: s.string(40) }),
          async run({ id }) {
            transientRuns += 1;
            if (transientRuns === 1) {
              return { ok: false, error: { code: "unavailable", retryable: true, messageKey: "Busy." } };
            }
            return { ok: true, data: { id, attempt: transientRuns } };
          },
        },
        gated: {
          doc: "Needs approval once then succeeds.",
          effect: "write",
          args: s.object({ id: s.string(40) }),
          async run({ id }) {
            approvalRuns += 1;
            if (approvalRuns === 1) {
              return { ok: false, error: { code: "needs_approval", retryable: false, messageKey: "Needs approval." } };
            }
            return { ok: true, data: { id, approved: true } };
          },
        },
        rejectInvalid: {
          doc: "Deterministic domain rejection until preconditions are fixed.",
          effect: "write",
          args: s.object({ id: s.string(40) }),
          async run({ id }) {
            invalidRuns += 1;
            if (invalidRuns === 1) return refused("forbidden", "Sign in first.");
            if (invalidRuns === 2) return refused("not_found", "Missing target.");
            return { ok: true, data: { id, attempt: invalidRuns } };
          },
        },
      },
      { app: "demo", idempotencyStore: store, now: () => 1_700_000_000_000 },
    );

    expect(hashCommandInput({ b: 2, a: 1 })).toBe(hashCommandInput({ a: 1, b: 2 }));

    const [first, concurrent] = await Promise.all([
      commands.create.run({ title: "hello", count: 2 }, { idempotencyKey: "k-create-1" }),
      commands.create.run({ count: 2, title: "hello" }, { idempotencyKey: "k-create-1" }),
    ]);
    const replay = await commands.create.run({ title: "hello", count: 2 }, { idempotencyKey: "k-create-1" });
    expect(writeRuns).toBe(1);
    expect(first).toEqual({ ok: true, data: { seq: 1, title: "hello", count: 2 } });
    expect(concurrent).toEqual(first);
    expect(replay).toEqual(first);

    const conflict = await commands.create.run({ title: "different", count: 2 }, { idempotencyKey: "k-create-1" });
    expect(writeRuns).toBe(1);
    expect(conflict).toMatchObject({
      ok: false,
      error: {
        code: "conflict",
        retryable: false,
        messageKey: "Idempotency key already used with different input.",
      },
    });

    await commands.list.run({}, { idempotencyKey: "k-read" });
    await commands.list.run({}, { idempotencyKey: "k-read" });
    expect(readRuns).toBe(2);

    const firstTransient = await commands.flaky.run({ id: "x" }, { idempotencyKey: "k-flaky" });
    expect(firstTransient.ok).toBe(false);
    const secondTransient = await commands.flaky.run({ id: "x" }, { idempotencyKey: "k-flaky" });
    expect(secondTransient).toEqual({ ok: true, data: { id: "x", attempt: 2 } });
    const thirdTransient = await commands.flaky.run({ id: "x" }, { idempotencyKey: "k-flaky" });
    expect(thirdTransient).toEqual(secondTransient);
    expect(transientRuns).toBe(2);

    const firstGate = await commands.gated.run({ id: "g" }, { idempotencyKey: "k-gate" });
    expect(firstGate.ok).toBe(false);
    const resumedGate = await commands.gated.run({ id: "g" }, { idempotencyKey: "k-gate" });
    expect(resumedGate).toEqual({ ok: true, data: { id: "g", approved: true } });
    expect(approvalRuns).toBe(2);

    const firstForbidden = await commands.rejectInvalid.run({ id: "m" }, { idempotencyKey: "k-missing" });
    expect(firstForbidden).toMatchObject({ ok: false, error: { code: "forbidden" } });
    const secondMissing = await commands.rejectInvalid.run({ id: "m" }, { idempotencyKey: "k-missing" });
    expect(secondMissing).toMatchObject({ ok: false, error: { code: "not_found" } });
    const thirdSuccess = await commands.rejectInvalid.run({ id: "m" }, { idempotencyKey: "k-missing" });
    expect(thirdSuccess).toEqual({ ok: true, data: { id: "m", attempt: 3 } });
    const fourthReplay = await commands.rejectInvalid.run({ id: "m" }, { idempotencyKey: "k-missing" });
    expect(fourthReplay).toEqual(thirdSuccess);
    expect(invalidRuns).toBe(3);

    expect(isFinalizedOutcome({ ok: true, data: undefined })).toBe(true);
    expect(isFinalizedOutcome(refused("forbidden", "Denied."))).toBe(false);
    expect(isFinalizedOutcome(refused("invalid", "Bad input."))).toBe(false);
    expect(isFinalizedOutcome(refused("not_found", "Missing."))).toBe(false);
    expect(isFinalizedOutcome(refused("conflict", "Conflict."))).toBe(false);
    expect(isFinalizedOutcome({ ok: false, error: { code: "needs_approval", retryable: false, messageKey: "Confirm." } })).toBe(false);
    expect(isFinalizedOutcome({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "Busy." } })).toBe(false);

    const cid = bodyCid({ ok: true });
    const rich: ActionOutcome<{ bytes: Uint8Array; big: bigint; cid: typeof cid }> = {
      ok: true,
      data: { bytes: utf8("abc"), big: 9007199254740993n, cid },
    };
    const decoded = deserializeActionOutcome(serializeActionOutcome(rich));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      const payload = decoded.data as { bytes: Uint8Array; big: bigint; cid: typeof cid };
      expect(payload.bytes).toEqual(utf8("abc"));
      expect(payload.big).toBe(9007199254740993n);
      expect(payload.cid.toString()).toBe(cid.toString());
    }
    expect(deserializeActionOutcome(serializeActionOutcome({ ok: true, data: undefined }))).toEqual({ ok: true, data: undefined });
  });

  test("sentinel keys in plain objects never collide with Uint8Array, bigint, or Cid during hashing or serialization", () => {
    const rawBytes = new Uint8Array([1, 2, 3]);
    const rawBig = 42n;
    const rawCid = bodyCid({ ok: true });

    const literalBytes = { __pol_bytes__: "010203" };
    const literalBig = { __pol_bigint__: "42" };
    const literalCid = { __pol_cid__: rawCid.toString() };
    const literalEscaped = { __pol_obj__: { __pol_bytes__: "010203" } };
    const nestedBytes = { __pol_bytes__: rawBytes };

    expect(hashCommandInput({ v: literalBytes })).not.toBe(hashCommandInput({ v: rawBytes }));
    expect(hashCommandInput({ v: literalBig })).not.toBe(hashCommandInput({ v: rawBig }));
    expect(hashCommandInput({ v: literalCid })).not.toBe(hashCommandInput({ v: rawCid }));

    const outcome: ActionOutcome<Record<string, unknown>> = {
      ok: true,
      data: {
        literalBytes,
        literalBig,
        literalCid,
        literalEscaped,
        nestedBytes,
        rawBytes,
        rawBig,
        rawCid,
      },
    };
    const roundTripped = deserializeActionOutcome(serializeActionOutcome(outcome));
    expect(roundTripped.ok).toBe(true);
    if (roundTripped.ok) {
      const data = roundTripped.data as Record<string, unknown>;
      expect(data.literalBytes).toEqual(literalBytes);
      expect(data.literalBytes).not.toBeInstanceOf(Uint8Array);
      expect(data.literalBig).toEqual(literalBig);
      expect(typeof data.literalBig).toBe("object");
      expect(data.literalCid).toEqual(literalCid);
      expect(data.literalEscaped).toEqual(literalEscaped);
      expect(data.nestedBytes).toEqual({ __pol_bytes__: rawBytes });
      expect((data.nestedBytes as { __pol_bytes__: unknown }).__pol_bytes__).toBeInstanceOf(Uint8Array);
      expect(data.rawBytes).toEqual(rawBytes);
      expect(data.rawBig).toBe(rawBig);
      expect(String(data.rawCid)).toBe(rawCid.toString());
    }
  });

  test("defineCommands resolves per-command, options-level, and per-code default nextStep while preserving error nextStep", async () => {
    const commands = defineCommands(
      {
        withStaticStep: {
          doc: "Uses a static fallback nextStep.",
          effect: "write",
          args: s.object({ mode: s.oneOf("throw", "carry", "return") }),
          nextStep: "Verify permissions and retry.",
          run: async ({ mode }) => {
            if (mode === "carry") throw Object.assign(failure("none"), { nextStep: "Run list to pick a valid ID." });
            if (mode === "return") return refused("not_found", "Not found.");
            throw failure("auth");
          },
        },
        withFnStep: {
          doc: "Uses a per-code nextStep callback.",
          effect: "read",
          args: s.object({ kind: s.oneOf("notFound", "other") }),
          nextStep: (code) => (code === "not_found" ? "Check the slug with list." : undefined),
          run: async ({ kind }) => {
            if (kind === "notFound") throw failure("none");
            throw new Error("boom");
          },
        },
        withDefaultOnly: {
          doc: "Falls back to options.nextStep.",
          effect: "read",
          run: async () => {
            throw failure("bad");
          },
        },
      },
      { nextStep: "Check plugin state and retry." },
    );

    expect(await commands.withStaticStep.run({ mode: "throw" })).toMatchObject({
      ok: false,
      error: { code: "forbidden", nextStep: "Verify permissions and retry." },
    });
    expect(await commands.withStaticStep.run({ mode: "carry" })).toMatchObject({
      ok: false,
      error: { code: "not_found", nextStep: "Run list to pick a valid ID." },
    });
    expect(await commands.withStaticStep.run({ mode: "return" })).toMatchObject({
      ok: false,
      error: { code: "not_found", nextStep: "Verify permissions and retry." },
    });
    expect(await commands.withFnStep.run({ kind: "notFound" })).toMatchObject({
      ok: false,
      error: { code: "not_found", nextStep: "Check the slug with list." },
    });
    expect(await commands.withFnStep.run({ kind: "other" })).toMatchObject({
      ok: false,
      error: { code: "unavailable", nextStep: defaultNextStepFor("unavailable") },
    });
    expect(await commands.withDefaultOnly.run({})).toMatchObject({
      ok: false,
      error: { code: "invalid", nextStep: "Check plugin state and retry." },
    });

    expect(await runCommand(() => ({ ok: 1 }))).toEqual({ ok: true, data: { ok: 1 } });
    expect(
      await runCommand(async () => {
        throw failure("none");
      }, "List items first."),
    ).toMatchObject({
      ok: false,
      error: { code: "not_found", nextStep: "List items first." },
    });
  });

  test("unwrapCommands resolves data directly, forwards app context, and throws OutcomeError on failure", async () => {
    const seenApps: (string | undefined)[] = [];
    const commands = defineCommands({
      ping: {
        doc: "Ping command.",
        effect: "read",
        run: async (_args, env) => {
          seenApps.push(env?.app);
          return { ok: true, data: { pong: true } };
        },
      },
      greet: {
        doc: "Greet a resident.",
        effect: "write",
        args: s.object({ name: s.text(20) }),
        run: async ({ name }, env) => {
          seenApps.push(env?.app);
          if (name === "FAIL") throw failure("auth");
          return { ok: true, data: { message: `Hi ${name}` } };
        },
      },
    });

    type GreetArgs = CommandArgs<typeof commands.greet>;
    type GreetData = CommandData<typeof commands.greet>;
    const sampleArgs: GreetArgs = { name: "Ada" };
    const api = unwrapCommands(commands, "demo");

    expect(await api.ping()).toEqual({ pong: true });
    const greeting: GreetData = await api.greet(sampleArgs);
    expect(greeting).toEqual({ message: "Hi Ada" });
    await api.ping({}, { app: "override" });
    expect(seenApps).toEqual(["demo", "demo", "override"]);

    let caught: unknown;
    try {
      await api.greet({ name: "FAIL" });
    } catch (err) {
      caught = err;
    }
    const typed = caught as OutcomeError;
    expect(typed).toBeInstanceOf(Error);
    expect(typed.code).toBe("forbidden");
    expect(typed.nextStep).toBe(defaultNextStepFor("forbidden"));
  });

  test("defineCommands validates ok:true data against declared ret schema and avoids caching invalid output", async () => {
    let returnBad = true;
    const commands = defineCommands({
      badType: {
        doc: "Return wrong field type.",
        effect: "read",
        ret: s.object({ count: s.int(), label: s.text(40) }),
        run: async () => ({ ok: true, data: { count: 1.5, label: "ok" } }) as unknown as ActionOutcome<{ count: number; label: string }>,
      },
      blankText: {
        doc: "Return blank text field.",
        effect: "read",
        ret: s.object({ label: s.text(40) }),
        run: async () => ({ ok: true, data: { label: "   " } }),
      },
      nonMap: {
        doc: "Return non-object payload.",
        effect: "read",
        ret: s.object({ ok: s.boolean() }),
        run: async () => ({ ok: true, data: "bad" }) as unknown as ActionOutcome<{ ok: boolean }>,
      },
      rawMapRet: {
        doc: "Validate raw MapFieldDescription ret.",
        effect: "read",
        ret: { type: "map", fields: { count: { type: "integer" } }, req: ["count"] },
        run: async () => ({ ok: true, data: {} }),
      },
      flakyWrite: {
        doc: "Write with ret validation and idempotency.",
        effect: "write",
        ret: s.object({ key: s.text(32) }),
        run: async () => (returnBad ? { ok: true, data: { key: "   " } } : { ok: true, data: { key: "k-1" } }),
      },
    });

    expect(await commands.badType.run({})).toMatchObject({
      ok: false,
      error: {
        code: "invalid",
        field: "count",
        retryable: false,
        messageKey: "The content isn’t in the right format.",
      },
    });
    expect(await commands.blankText.run({})).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "label", retryable: false },
    });
    expect(await commands.nonMap.run({})).toMatchObject({
      ok: false,
      error: { code: "invalid", retryable: false },
    });
    expect(await commands.rawMapRet.run({})).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "count", retryable: false },
    });

    const first = await commands.flakyWrite.run({}, { idempotencyKey: "ret-idem-1" });
    expect(first).toMatchObject({ ok: false, error: { code: "invalid", field: "key" } });
    returnBad = false;
    const second = await commands.flakyWrite.run({}, { idempotencyKey: "ret-idem-1" });
    expect(second).toEqual({ ok: true, data: { key: "k-1" } });
  });

  test("checkCommandsOffline verifies zero-required-arg write confirm, --dry-run, and probeWrites offline readiness", async () => {
    const commands = defineCommands({
      localWrite: {
        doc: "Write record locally without blocking on host.",
        effect: "write",
        args: s.object({}),
        ret: s.object({ saved: s.boolean() }),
        run: async () => ({ ok: true, data: { saved: true } }),
      },
      refuseWrite: {
        doc: "Refuse cleanly when host service is offline.",
        effect: "write",
        args: s.object({}),
        ret: s.object({ synced: s.boolean() }),
        run: async () => refused("offline", "You’re offline."),
      },
      hungConfirm: {
        doc: "Block confirm handler awaiting remote host.",
        effect: "write",
        confirm: (() => new Promise(() => {})) as unknown as () => { title: string; rows: readonly [string, string][]; yes: string },
        args: s.object({}),
        ret: s.object({ ok: s.boolean() }),
        run: async () => ({ ok: true, data: { ok: true } }),
      },
      hungDryRun: {
        doc: "Block dryRun probe awaiting remote host.",
        effect: "write",
        args: s.object({ dryRun: s.optional(s.boolean()) }),
        ret: s.object({ ok: s.boolean() }),
        run: ({ dryRun }) => (dryRun ? new Promise(() => {}) : Promise.resolve({ ok: true, data: { ok: true } })),
      },
      hungWrite: {
        doc: "Block write execution awaiting remote host.",
        effect: "write",
        args: s.object({}),
        ret: s.object({ synced: s.boolean() }),
        run: () => new Promise(() => {}),
      },
      legacyHungWrite: {
        doc: "Legacy host-backed refresh command.",
        effect: "write",
        args: s.object({}),
        ret: s.object({ synced: s.boolean() }),
        run: () => new Promise(() => {}),
      },
    });

    const defaultProblems = await checkCommandsOffline("demo", commands, 30);
    expect(defaultProblems).toHaveLength(2);
    expect(defaultProblems.some((p) => p.includes("demo.hungConfirm confirm handler hung"))).toBe(true);
    expect(defaultProblems.some((p) => p.includes("demo.hungDryRun --dry-run hung"))).toBe(true);

    const fullWriteProblems = await checkCommandsOffline("demo", commands, 30, {
      probeWrites: true,
      allowHungWrites: new Set(["legacyHungWrite"]),
    });
    expect(fullWriteProblems).toHaveLength(3);
    expect(fullWriteProblems.some((p) => p.includes("demo.hungConfirm"))).toBe(true);
    expect(fullWriteProblems.some((p) => p.includes("demo.hungDryRun"))).toBe(true);
    expect(fullWriteProblems.some((p) => p.includes("demo.hungWrite write command hung"))).toBe(true);
    expect(fullWriteProblems.some((p) => p.includes("demo.legacyHungWrite"))).toBe(false);
    expect(fullWriteProblems.some((p) => p.includes("demo.localWrite"))).toBe(false);
    expect(fullWriteProblems.some((p) => p.includes("demo.refuseWrite"))).toBe(false);
  });
});
