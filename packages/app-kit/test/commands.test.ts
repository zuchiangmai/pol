import { spawnSync } from "node:child_process";
import { evaluateBundle } from "@pol/boot/sandbox";
import { descriptionProblem } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  type CommandMap,
  cell,
  commandToolsJsonSchema,
  defineCommands,
  isModel,
  type Model,
  refusal,
  refused,
  s,
  toJsonSchema,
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
        mode: { type: "string" },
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
      error: { code: "forbidden", retryable: false, messageKey: "Sign in first." },
    });
    expect(await commands.post.run({ text: "OFFLINE", mode: "public" })).toEqual({
      ok: false,
      error: { code: "offline", retryable: true, messageKey: "You’re offline." },
    });
    expect(await commands.post.run({ text: "CONFLICT", mode: "public" })).toEqual({
      ok: false,
      error: {
        code: "conflict",
        retryable: false,
        messageKey: "Notice {text} already exists.",
        messageValues: { text: "CONFLICT" },
      },
    });
    expect(await commands.post.run({ text: "CRASH", mode: "public" })).toEqual({
      ok: false,
      error: { code: "unavailable", retryable: true, messageKey: "Something went wrong here." },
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
});
