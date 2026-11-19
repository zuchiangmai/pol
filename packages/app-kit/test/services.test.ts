// The test device's city services: a test gives fakes, the device keeps every
// call, and a service it was not given fails as the real one does when the
// city does not run it. The types let app code call without casts.

import { expect, test } from "vitest";
import type { AppContext } from "../src/context.ts";
import { failure, start } from "../src/testing.ts";

const inject = { required: ["clock", "svc.ai"], optional: ["svc.link"] } as const;
type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

/** An app's logic: tidies a note with AI, and shows a link card only when the city has the service. */
function app() {
  let ctx: Ctx | undefined;
  return {
    inject,
    apply(c: never) {
      ctx = c;
    },
    async tidy(note: string): Promise<string> {
      const out = await (ctx as Ctx)["svc.ai"].call("chat", { messages: [{ role: "user", content: note }] });
      return String(out.text);
    },
    canCard: () => (ctx as Ctx)["svc.link"] !== undefined,
  };
}

test("a fake answers and every call is kept", async () => {
  const a = app();
  const device = start(a, { services: { ai: async (_call, input) => ({ text: `ok ${JSON.stringify(input.messages)}` }) } });
  await expect(a.tidy("hi")).resolves.toMatch(/^ok /);
  expect(device.calls).toEqual([{ service: "ai", call: "chat", input: { messages: [{ role: "user", content: "hi" }] } }]);
});

test("a needed service the test did not give fails with none; a fake can fail with a word", async () => {
  const a = app();
  const device = start(a);
  await expect(a.tidy("hi")).rejects.toMatchObject({ word: "none", err: "none", step: "no", message: "本城没有这一项。" });
  device.serve("ai", async () => {
    throw failure("full");
  });
  await expect(a.tidy("hi")).rejects.toMatchObject({ word: "full", step: "you" });
  expect(device.calls).toHaveLength(2);
});

test("a service the app can do without is there only while the device has it", () => {
  const a = app();
  const device = start(a);
  expect(a.canCard()).toBe(false);
  device.serve("link", async () => ({ title: "t" }));
  expect(a.canCard()).toBe(true);
  device.serve("link", undefined);
  expect(a.canCard()).toBe(false);
});

test("offline, a call fails with offline", async () => {
  const a = app();
  const device = start(a, { offline: true, services: { ai: async () => ({ text: "x" }) } });
  await expect(a.tidy("hi")).rejects.toMatchObject({ word: "offline", step: "wait" });
  device.online(true);
  await expect(a.tidy("hi")).resolves.toBe("x");
});
