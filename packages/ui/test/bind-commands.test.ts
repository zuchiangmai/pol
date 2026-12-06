// @vitest-environment happy-dom

import { defineCommands, refusal, refused, s } from "@pol/app-kit";
import { failure } from "@pol/app-kit/testing";
import * as locale from "@pol/locale";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { bindCommands } from "../src/helpers.ts";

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
    error: { code: "forbidden", retryable: false, messageKey: "要先登录。" },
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
