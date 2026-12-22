import { describe, expect, test } from "vitest";
import {
  type ActionOutcome,
  actionErrorOf,
  type CommandSpec,
  cell,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  isCommandMap,
  isCommandSpec,
  isModel,
  refusal,
  toJsonSchema,
} from "../src/index.ts";

const worded = (word: string, message = "raw host text"): Error & { readonly word: string } => Object.assign(new Error(message), { word });

describe("actionErrorOf", () => {
  test("a sign-in or permission refusal is forbidden and not worth trying again", () => {
    for (const word of ["auth", "deny", "closed", "unregistered"]) {
      const error = actionErrorOf(worded(word));
      expect(error.code).toBe("forbidden");
      expect(error.retryable).toBe(false);
    }
    expect(actionErrorOf(worded("auth")).messageKey).toBe("Sign in first.");
  });

  test("a word the software does not know is read as a refusal, as the protocol says", () => {
    expect(actionErrorOf(worded("mystery"))).toEqual({
      code: "forbidden",
      retryable: false,
      messageKey: "The city doesn’t accept this entry.",
    });
  });

  test("no network or a busy host can be tried again", () => {
    expect(actionErrorOf(worded("offline"))).toEqual({ code: "offline", retryable: true, messageKey: "You’re offline." });
    expect(actionErrorOf(worded("busy"))).toMatchObject({ code: "unavailable", retryable: true });
    expect(actionErrorOf(worded("stale"))).toMatchObject({ code: "conflict", retryable: true });
  });

  test("full from a city service is its usage limit; full from the host that keeps records is the person's storage", () => {
    expect(actionErrorOf(Object.assign(worded("full"), { service: "ai", call: "chat" })).messageKey).toBe(
      "This service has reached its usage limit. Try again later.",
    );
    expect(actionErrorOf(worded("full")).messageKey).toBe("You’ve used up your storage in this city.");
  });

  test("a refusal carries its source sentence and values, never the filled-in text", () => {
    const error = actionErrorOf(refusal("没有报名。直接加的人已满 {n} 个", { n: 200 }));
    expect(error).toEqual({ code: "conflict", retryable: false, messageKey: "没有报名。直接加的人已满 {n} 个", messageValues: { n: 200 } });
  });

  test("raw text from an unknown error never becomes the message key", () => {
    for (const err of [new Error("SQLITE_BUSY: database is locked"), "boom", null, undefined, { message: "x" }]) {
      const error = actionErrorOf(err);
      expect(error.messageKey).toBe("Something went wrong here.");
      expect(error.code).toBe("unavailable");
    }
    expect(actionErrorOf(worded("deny", "SQLITE says no")).messageKey).toBe("The city doesn’t accept this entry.");
  });

  test("maps needs_approval, outcome_unknown, and preserves nextStep remediation hints", () => {
    expect(actionErrorOf(Object.assign(worded("needs_approval"), { nextStep: "pol resume tok-123" }))).toEqual({
      code: "needs_approval",
      retryable: false,
      messageKey: "This action needs confirmation.",
      nextStep: "pol resume tok-123",
    });
    expect(actionErrorOf(worded("outcome_unknown"))).toEqual({
      code: "outcome_unknown",
      retryable: false,
      messageKey: "The city’s server didn’t respond in time.",
    });
    expect(actionErrorOf(Object.assign(refusal("Already registered"), { nextStep: "pol events list" }))).toEqual({
      code: "conflict",
      retryable: false,
      messageKey: "Already registered",
      nextStep: "pol events list",
    });
  });

  test("maps conflict word, SvcError err, and HTTP 409 status deterministically to non-retryable conflict", () => {
    const svcError = Object.assign(new Error("raw conflict"), { name: "SvcError", err: "conflict", status: 400 });
    const serviceError = Object.assign(new Error("raw conflict"), {
      name: "ServiceError",
      word: "conflict",
      err: "conflict",
      status: 400,
      service: "agent",
      call: "say",
    });
    const link409 = Object.assign(new Error("bad"), { name: "LinkError", word: "bad", status: 409 });
    const svc409 = Object.assign(new Error("deny"), { name: "SvcError", err: "deny", status: 409 });

    for (const err of [worded("conflict"), { err: "conflict" }, { status: 409 }, svcError, serviceError, link409, svc409]) {
      expect(actionErrorOf(err)).toEqual({
        code: "conflict",
        retryable: false,
        messageKey: "Idempotency key already used with different input.",
      });
    }

    expect(actionErrorOf(Object.assign(worded("stale"), { status: 409 }))).toEqual({
      code: "conflict",
      retryable: true,
      messageKey: "The city’s records just changed. Try again.",
    });
    expect(actionErrorOf({ err: "timeout", status: 408 })).toEqual({
      code: "offline",
      retryable: true,
      messageKey: "The city’s server didn’t respond in time.",
    });
    expect(actionErrorOf({ err: "registering", status: 503 })).toEqual({
      code: "unavailable",
      retryable: true,
      messageKey: "Registering with PLC. Try again in a moment.",
    });
  });
});

describe("CommandSpec, isModel, toJsonSchema, and commandToolsJsonSchema", () => {
  const listSpec: CommandSpec<{ readonly limit?: number }, { readonly items: readonly string[] }> = {
    doc: "List notices",
    effect: "read",
    args: { type: "map", fields: { limit: { type: "integer", doc: "Max notices" } } },
    ret: { type: "map", fields: { items: { type: "list", items: { type: "string" } } }, req: ["items"] },
    async run(args): Promise<ActionOutcome<{ readonly items: readonly string[] }>> {
      return { ok: true, data: { items: args.limit === 0 ? [] : ["a"] } };
    },
  };

  const postSpec: CommandSpec<{ readonly text: string }, { readonly id: string }> = {
    doc: "Post notice",
    effect: "write",
    args: { type: "map", fields: { text: { type: "string", doc: "Body" } }, req: ["text"] },
    errs: { forbidden: "Coordinators only" },
    confirm: ({ text }) => ({ title: "Post?", rows: [["Body", text]], yes: "Post" }),
    async run({ text }): Promise<ActionOutcome<{ readonly id: string }>> {
      return { ok: true, data: { id: `n-${text.length}` } };
    },
  };

  test("isCommandSpec, isCommandMap, and isModel validate command specs without unsafe casts", () => {
    const commands = { list: listSpec, post: postSpec };
    expect(isCommandSpec(listSpec)).toBe(true);
    expect(isCommandSpec(postSpec)).toBe(true);
    expect(isCommandMap(commands)).toBe(true);
    expect(isModel({ sources: { count: cell(0) }, commands })).toBe(true);

    expect(isCommandSpec({ ...listSpec, effect: "mutate" })).toBe(false);
    expect(isCommandSpec({ ...listSpec, args: { type: "string" } })).toBe(false);
    expect(isCommandSpec({ ...listSpec, run: "not-fn" })).toBe(false);
    expect(isModel({ sources: { count: cell(0) }, commands: { bad: { doc: "x" } } })).toBe(false);
  });

  test("toJsonSchema converts all 9 Zu field types plus doc and req mechanically (Decision 0095)", () => {
    expect(toJsonSchema({ type: "boolean", doc: "Flag" })).toEqual({ type: "boolean", description: "Flag" });
    expect(toJsonSchema({ type: "integer" })).toEqual({ type: "integer" });
    expect(toJsonSchema({ type: "string" })).toEqual({ type: "string" });
    expect(toJsonSchema({ type: "bytes", doc: "Raw" })).toEqual({
      type: "object",
      properties: { $bytes: { type: "string" } },
      required: ["$bytes"],
      additionalProperties: false,
      description: "Raw",
    });
    expect(toJsonSchema({ type: "link" })).toEqual({
      type: "object",
      properties: { $link: { type: "string" } },
      required: ["$link"],
      additionalProperties: false,
    });
    expect(toJsonSchema({ type: "blob" })).toEqual({
      type: "object",
      properties: {
        $type: { const: "blob" },
        ref: { type: "object", properties: { $link: { type: "string" } }, required: ["$link"] },
        mime: { type: "string", minLength: 1 },
        size: { type: "integer", minimum: 0 },
      },
      required: ["$type", "ref", "mime", "size"],
    });
    expect(toJsonSchema({ type: "list", items: { type: "integer" } })).toEqual({
      type: "array",
      items: { type: "integer" },
    });
    expect(toJsonSchema({ type: "any", doc: "Unconstrained" })).toEqual({ description: "Unconstrained" });
    expect(
      toJsonSchema({
        type: "map",
        doc: "Input",
        fields: { a: { type: "string" }, b: { type: "boolean" } },
        req: ["a"],
      }),
    ).toEqual({
      type: "object",
      description: "Input",
      properties: { a: { type: "string" }, b: { type: "boolean" } },
      required: ["a"],
    });
  });

  test("commandDescriptorsOf and commandToolsJsonSchema work identically on runtime and precompiled descriptors", () => {
    const commands = { list: listSpec, post: postSpec };
    const descriptors = commandDescriptorsOf(commands);
    expect(descriptors).toEqual({
      list: {
        doc: "List notices",
        effect: "read",
        args: { type: "map", fields: { limit: { type: "integer", doc: "Max notices" } } },
        ret: { type: "map", fields: { items: { type: "list", items: { type: "string" } } }, req: ["items"] },
      },
      post: {
        doc: "Post notice",
        effect: "write",
        args: { type: "map", fields: { text: { type: "string", doc: "Body" } }, req: ["text"] },
        errs: { forbidden: "Coordinators only" },
        confirm: true,
      },
    });

    const liveTools = commandToolsJsonSchema("bulletin", commands);
    const staticTools = commandToolsJsonSchema("bulletin", descriptors);
    expect(staticTools).toEqual(liveTools);
    expect(liveTools).toEqual([
      {
        name: "bulletin.list",
        description: "List notices",
        effect: "read",
        inputSchema: {
          type: "object",
          properties: { limit: { type: "integer", description: "Max notices" } },
        },
        outputSchema: {
          type: "object",
          properties: { items: { type: "array", items: { type: "string" } } },
          required: ["items"],
        },
      },
      {
        name: "bulletin.post",
        description: "Post notice (Errors: forbidden: Coordinators only)",
        effect: "write",
        confirm: true,
        inputSchema: {
          type: "object",
          properties: { text: { type: "string", description: "Body" } },
          required: ["text"],
        },
      },
    ]);
  });
});

test("commandDescriptorsOf keeps every command it is given, also one named __proto__", () => {
  const commands = JSON.parse('{"__proto__": {"doc": "d", "effect": "read", "args": {"type": "map"}}}') as Parameters<
    typeof commandDescriptorsOf
  >[0];
  expect(Object.keys(commandDescriptorsOf(commands))).toEqual(["__proto__"]);
});
