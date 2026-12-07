// @vitest-environment happy-dom

import { defaultNextStepFor, defineCommands, type OutcomeError, refusal, refused, s, shortName, unwrapCommands } from "@pol/app-kit";
import { failure } from "@pol/app-kit/testing";
import * as locale from "@pol/locale";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { bindCommands, bindUnwrappedCommands, createObjectUrlPool, namesCell } from "../src/helpers.ts";

let root: Context;

beforeEach(async () => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  root = new Context();
  await root.use(locale);
});

afterEach(async () => {
  await root.fiber.dispose();
});

test("bindCommands wraps read/write commands, localizes !res.ok errors via sayError, and triggers toast when desired", async () => {
  const toasts: { text: string; bad: boolean | undefined }[] = [];
  const errors: string[] = [];

  const rawCommands = defineCommands({
    today: {
      doc: "Read today summary.",
      effect: "read",
      run: async () => ({ ok: true, data: { notices: 2 } }),
    },
    list: {
      doc: "List notices.",
      effect: "read",
      args: s.object({ limit: s.optional(s.int()) }),
      run: async ({ limit }) => ({ ok: true, data: { limit: limit ?? 10 } }),
    },
    post: {
      doc: "Post a notice.",
      effect: "write",
      args: s.object({ text: s.text(100) }),
      run: async ({ text }) => {
        if (text === "AUTH") throw failure("auth");
        if (text === "OFFLINE") return refused("offline", "You’re offline.");
        if (text === "CONFLICT") throw refusal("This entry isn’t valid, so the city won’t accept it.");
        return { ok: true, data: { posted: text } };
      },
    },
  });

  const cmds = bindCommands(rawCommands, "bulletin", {
    toast: (text, bad) => toasts.push({ text, bad }),
    onError: (msg) => errors.push(msg),
  });

  expect(cmds.post).toBe(cmds.post);

  expect(await cmds.today()).toEqual({ ok: true, data: { notices: 2 } });
  expect(await cmds.list()).toEqual({ ok: true, data: { limit: 10 } });
  expect(await cmds.list({ limit: 5 })).toEqual({ ok: true, data: { limit: 5 } });
  expect(await cmds.post({ text: "Hello city" })).toEqual({ ok: true, data: { posted: "Hello city" } });
  expect(toasts).toEqual([]);

  const authRes = await cmds.post({ text: "AUTH" });
  expect(authRes).toEqual({
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "要先登录。",
      nextStep: defaultNextStepFor("forbidden"),
    },
  });
  expect(toasts).toEqual([{ text: "要先登录。", bad: true }]);
  expect(errors).toEqual(["要先登录。"]);

  const silentRes = await cmds.post({ text: "OFFLINE" }, { silent: true });
  expect(silentRes.ok).toBe(false);
  expect(toasts).toHaveLength(1);

  const overrideToast = vi.fn();
  const invalidRes = await cmds.post({ text: "   " }, { toast: overrideToast });
  expect(invalidRes).toMatchObject({
    ok: false,
    error: { code: "invalid", field: "text", messageKey: "内容格式不正确" },
  });
  expect(overrideToast).toHaveBeenCalledWith("内容格式不正确", true);
});

test("bindUnwrappedCommands and unwrapCommands(bindCommands(...)) localize failures and throw OutcomeError", async () => {
  const toasts: string[] = [];
  const rawCommands = defineCommands({
    ping: {
      doc: "Ping.",
      effect: "read",
      run: async () => ({ ok: true, data: { n: 42 } }),
    },
    post: {
      doc: "Post.",
      effect: "write",
      args: s.object({ text: s.text(100) }),
      run: async ({ text }) => {
        if (text === "AUTH") throw failure("auth");
        return { ok: true, data: { text } };
      },
    },
  });

  const direct = bindUnwrappedCommands(rawCommands, "bulletin", {
    toast: (msg) => toasts.push(msg),
  });
  expect(await direct.ping()).toEqual({ n: 42 });
  expect(await direct.post({ text: "Hi" })).toEqual({ text: "Hi" });

  let caught: unknown;
  try {
    await direct.post({ text: "AUTH" });
  } catch (err) {
    caught = err;
  }
  const err = caught as OutcomeError;
  expect(err.code).toBe("forbidden");
  expect(err.message).toBe("要先登录。");
  expect(toasts).toEqual(["要先登录。"]);

  const viaUnwrap = unwrapCommands(bindCommands(rawCommands, "bulletin"));
  expect(await viaUnwrap.ping()).toEqual({ n: 42 });
});

test("namesCell tracks names/changed and late names service startup with optional projection", async () => {
  const ctx = new Context();
  const display = new Map<string, string>();
  const handles = new Map<string, string>();
  const names = namesCell(ctx);
  const projected = namesCell(ctx, (snap) => ({ label: (did: string) => `@${snap.handle(did) ?? snap.of(did)}` }));
  const notifications: number[] = [];
  const off = names.subscribe(() => notifications.push(notifications.length + 1));

  expect(names.getSnapshot().of("did:zu:z6MkAliceExample1234")).toBe(shortName("did:zu:z6MkAliceExample1234"));
  expect(names.getSnapshot().of("did:zu:z6MkAliceExample1234", "Fallback")).toBe("Fallback");
  expect(names.getSnapshot().of("Plain Label")).toBe("Plain Label");
  expect(names.getSnapshot().known()).toEqual([]);

  ctx.provide("names");
  ctx.set("names", {
    of: (did: string) => display.get(did),
    handle: (did: string) => handles.get(did),
    didOfHandle: (h: string) => [...handles.entries()].find(([, v]) => v === h)?.[0],
    known: () => [...display.keys()],
  });
  display.set("did:zu:alice", "Alice");
  handles.set("did:zu:alice", "alice");
  ctx.emit("names/changed", "did:zu:alice");

  expect(names.getSnapshot().of("did:zu:alice")).toBe("Alice");
  expect(names.getSnapshot().handle("did:zu:alice")).toBe("alice");
  expect(names.getSnapshot().didOfHandle("alice")).toBe("did:zu:alice");
  expect(names.getSnapshot().known()).toEqual(["did:zu:alice"]);
  expect(projected.getSnapshot().label("did:zu:alice")).toBe("@alice");
  expect(notifications.length).toBeGreaterThanOrEqual(2);

  off();
  await ctx.fiber.dispose();
});

test("createObjectUrlPool ref-counts shared keys, skips redundant factory calls, and revokes on final release or fiber dispose", async () => {
  let seq = 0;
  const created: Blob[] = [];
  const revoked: string[] = [];
  const createSpy = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
    created.push(obj as Blob);
    seq += 1;
    return `blob:test/${seq}`;
  });
  const revokeSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => {
    revoked.push(url);
  });

  try {
    const ctx = new Context();
    const pool = createObjectUrlPool(ctx, "test.urls");
    const factory = vi.fn(() => new Uint8Array([1, 2, 3]));

    const first = pool.acquire("k1", factory, "image/png");
    const second = pool.acquire("k1", factory, "image/png");
    expect(first.url).toBe("blob:test/1");
    expect(second.url).toBe("blob:test/1");
    expect(factory).toHaveBeenCalledTimes(1);
    expect(pool.get("k1")).toBe("blob:test/1");
    expect(pool.size).toBe(1);

    first.release();
    first.release();
    expect(revoked).toEqual([]);
    expect(pool.size).toBe(1);

    second.release();
    expect(revoked).toEqual(["blob:test/1"]);
    expect(pool.size).toBe(0);
    expect(pool.get("k1")).toBeUndefined();

    const third = pool.acquire("k2", new Blob(["hi"], { type: "text/plain" }));
    expect(third.url).toBe("blob:test/2");
    expect(pool.size).toBe(1);

    await ctx.fiber.dispose();
    expect(revoked).toEqual(["blob:test/1", "blob:test/2"]);
    expect(pool.size).toBe(0);
    expect(created).toHaveLength(2);
  } finally {
    createSpy.mockRestore();
    revokeSpy.mockRestore();
  }
});
