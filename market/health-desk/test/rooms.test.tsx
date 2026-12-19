// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { HealthDeskModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

const ME = "a".repeat(64);
const FROM = Date.UTC(2026, 11, 18, 14);
type Answer = { readonly status: number; readonly body: unknown } | "offline";
type Body = Record<string, unknown>;

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function desk(answer: (b: Body) => Answer) {
  const sent: Body[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const b = JSON.parse(JSON.parse(String(init?.body)).jws) as Body;
      sent.push(b);
      const own: Answer | undefined =
        b.op === "staff"
          ? { status: 200, body: { admins: [], staff: [] } }
          : b.op === "board"
            ? { status: 200, body: { devices: [], rooms: [], pending: [] } }
            : undefined;
      const a = own ?? answer(b);
      if (a === "offline") throw new TypeError("offline");
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  let n = 0;
  const model: HealthDeskModel = {
    sources: { account: cell<string | null>(ME), notes: cell({}), recent: cell([]) },
    sign: async (_typ, body) => ({ jws: JSON.stringify({ ...body, jti: ++n }) }),
    setNote: async () => {},
    addRecent: async () => {},
    dropRecent: async () => {},
  };
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.health-desk", model) }, "health-desk"));
  frame.open("health-desk");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Test Devices"), { timeout: 5000 });
  const button = (text: string): HTMLElement => {
    const scope = document.querySelector('[role="alertdialog"]') ?? document;
    const all = [...scope.querySelectorAll<HTMLElement>("button")].filter((b) => b.textContent?.trim() === text);
    const last = all.at(-1);
    if (!last) throw new Error(`no button ${text}`);
    return last;
  };
  const press = (text: string) => act(async () => button(text).click());
  return { box: frame.box, sent, press, releases: () => sent.filter((b) => b.op === "release") };
}

const two = {
  rooms: [
    { id: "e1-west", name: "E1 West" },
    { id: "e2-west", name: "E2 West", from: FROM },
  ],
};

test("releasing a room asks first, names the stay it ends, and shows the room free", async () => {
  let out = false;
  const d = await desk((b) => {
    if (b.op === "release") {
      out = true;
      return { status: 200, body: { room: "e2-west", to: FROM + 1 } };
    }
    return { status: 200, body: out ? { rooms: two.rooms.map(({ id, name }) => ({ id, name })) } : two };
  });
  expect(d.box.textContent).toContain("E1 WestAvailable");
  expect(d.box.textContent).toContain("E2 WestOccupied since");
  expect(d.box.querySelectorAll('[aria-label^="Release"]')).toHaveLength(1);
  await d.press("Release");
  expect(document.body.textContent).toContain("Release E2 West?");
  expect(d.releases()).toEqual([]);
  await d.press("Cancel");
  expect(d.releases()).toEqual([]);
  await d.press("Release");
  await d.press("Release");
  await vi.waitFor(() => expect(d.box.textContent).toContain("E2 WestAvailable"));
  expect(d.releases()).toMatchObject([{ op: "release", room: "e2-west", from: FROM }]);
});

test("a room that changed hands is not released, and the desk says to check it again", async () => {
  let next = false;
  const d = await desk((b) => {
    if (b.op === "release") {
      next = true;
      return { status: 410, body: { err: "gone" } };
    }
    return { status: 200, body: { rooms: [{ id: "e2-west", name: "E2 West", from: next ? FROM + 3_600_000 : FROM }] } };
  });
  await d.press("Release");
  await d.press("Release");
  await vi.waitFor(() => expect(document.body.textContent).toContain("This room has changed since the page last updated."));
  expect(d.box.textContent).toContain("Occupied since");
  expect(d.releases()).toHaveLength(1);
});

test("a release that lost its answer is sent again as the same request", async () => {
  let tries = 0;
  const d = await desk((b) => {
    if (b.op !== "release") return { status: 200, body: two };
    return ++tries === 1 ? "offline" : { status: 200, body: { room: "e2-west", to: FROM + 1 } };
  });
  for (const times of [1, 2]) {
    await d.press("Release");
    await d.press("Release");
    await vi.waitFor(() => expect(d.releases()).toHaveLength(times));
    await vi.waitFor(() => expect(d.box.querySelector<HTMLButtonElement>('[aria-label="Release E2 West"]')?.disabled).toBe(false));
  }
  expect(d.releases()[0]?.jti).toBe(d.releases()[1]?.jti);
});

test("a server that doesn't know rooms leaves the desk as it was", async () => {
  const d = await desk(() => ({ status: 400, body: { err: "bad" } }));
  expect(d.sent.some((b) => b.op === "stays")).toBe(true);
  expect(d.box.textContent).not.toContain("Sleep Room");
  expect(d.box.querySelector(".dk-notice")).toBeNull();
});
