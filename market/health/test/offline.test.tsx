// @vitest-environment happy-dom

import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { createCalm } from "../src/client/lib/calm.ts";
import { withContact } from "../src/client/lib/contact.ts";
import { flush, openApp } from "./open-app.tsx";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));
vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const AT = Date.now() - 3 * 86_400_000;
const downs = {
  refused: async () => {
    throw new TypeError("Failed to fetch");
  },
  "answering 500": async () => new Response("no", { status: 500 }),
  "never answering": () => new Promise<Response>(() => {}),
};

for (const [how, down] of Object.entries(downs))
  test(`with the service ${how}, the dashboard, reports and history open from what is on this device`, async () => {
    const asked: string[] = [];
    const { box, deps, show } = await openApp(
      "",
      async (d) => {
        await d.account.get(true);
        await d.db.rpc.importLink({
          connector: "whoop",
          userId: "u-1",
          rows: [{ metric: "loinc:8867-4", start_ms: AT, tz_min: 0, value: 61 }],
        });
        d.calm = createCalm();
      },
      async (input) => {
        asked.push(String(input));
        return down();
      },
    );
    await flush(20);
    expect(box.querySelector(".h-dash")).not.toBeNull();
    expect(box.querySelector(".h-gate")).toBeNull();
    for (const sub of ["seca", "dynamo", "fd", "bike", "all", "sleep-room/history", "more", ""]) {
      await show(sub);
      await flush(500);
      expect(box.querySelector(".h-page, .h-dash"), sub).not.toBeNull();
      expect(box.querySelector(".h-gate"), sub).toBeNull();
      expect(box.querySelector(".h-top h1")?.textContent, sub).toBeTruthy();
    }
    expect(deps.calm.on()).toBe(true);
    expect(await deps.contact.last()).toBeNull();
    expect(asked.filter((url) => /\/h\/1\/(?:lan|room|fd|bike|dynamo)\b/.test(url))).toEqual([]);
  }, 30_000);

test("the service is first asked only after the dashboard shows what is on this device", async () => {
  let home = "";
  const { box, deps } = await openApp("", async (d) => {
    d.calm = createCalm();
    d.fd.catchUp = async () => {
      home ||= document.body.textContent ?? "";
      return { taken: 0, following: false, failed: false };
    };
  });
  await act(async () => {
    await vi.waitFor(() => expect(deps.calm.on()).toBe(true));
  });
  await flush(20);
  expect(home).toContain("体脂与肌肉");
  expect(box.querySelector(".h-dash")).not.toBeNull();
});

test("work held for later starts once, and is dropped if it was called off first", () => {
  const calm = createCalm();
  const did: string[] = [];
  const job = (name: string) => () => {
    did.push(name);
    return () => void did.push(`${name} off`);
  };
  const offA = calm.after(job("a"));
  calm.after(job("b"))();
  expect(did).toEqual([]);
  calm.set();
  calm.set();
  expect(did).toEqual(["a"]);
  offA();
  calm.after(job("c"));
  expect(did).toEqual(["a", "a off", "c"]);
});

test("the last online update is remembered from answers, not from failures", async () => {
  const kept = new Map<string, unknown>();
  const store = { get: async (k: string) => kept.get(k), set: async (k: string, v: unknown) => kept.set(k, v) };
  let ok = false;
  const make = () =>
    withContact(
      { fetch: async (_url: RequestInfo | URL) => new Response("", { status: ok ? 200 : 500 }) },
      { kept: store, now: () => 1_000_000 },
    );
  const a = make();
  await a.net.fetch("https://b.test");
  expect(await a.contact.last()).toBeNull();
  ok = true;
  await a.net.fetch("https://b.test");
  expect(await make().contact.last()).toBe(1_000_000);
});
