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

async function desk(answer: (b: Body) => Answer, admin = false) {
  const sent: Body[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const b = JSON.parse(JSON.parse(String(init?.body)).jws) as Body;
      sent.push(b);
      const own: Answer | undefined =
        b.op === "staff"
          ? { status: 200, body: { admins: admin ? [{ id: ME, name: "Me" }] : [], staff: [] } }
          : b.op === "board"
            ? { status: 200, body: { devices: [{ id: "bike-1", name: "KICKR BIKE SHIFT", self: true }], rooms: [], pending: [] } }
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
  await vi.waitFor(() => expect(frame.box.textContent).toMatch(/Test Devices|Bikes/), { timeout: 5000 });
  const button = (text: string): HTMLElement => {
    const scope = document.querySelector('[role="alertdialog"]') ?? document;
    const all = [...scope.querySelectorAll<HTMLElement>("button")].filter((b) => b.textContent?.trim() === text);
    const last = all.at(-1);
    if (!last) throw new Error(`no button ${text}`);
    return last;
  };
  const press = (text: string) => act(async () => button(text).click());
  return { box: frame.box, sent, press, ends: () => sent.filter((b) => b.op === "bike_end" || b.op === "bike_clear") };
}

const riding = { id: "bike-1", name: "KICKR BIKE SHIFT", state: "in_use", detail: null, since: FROM, open: { from: FROM, mode: "ramp" } };

test("a bike in use shows its mode and start, and ending it asks first and sends the ride it ends", async () => {
  let ended = false;
  const d = await desk((b) => {
    if (b.op === "bike_end") {
      ended = true;
      return { status: 200, body: {} };
    }
    if (b.op === "bikes")
      return { status: 200, body: { bikes: [ended ? { ...riding, state: "unavailable", detail: "releasing", open: undefined } : riding] } };
    return { status: 200, body: { rooms: [] } };
  });
  await vi.waitFor(() => expect(d.box.textContent).toContain("Max test"));
  expect(d.box.textContent).toContain("In use since");
  expect(d.box.textContent?.match(/KICKR BIKE SHIFT/g)).toHaveLength(1);
  expect(d.box.textContent).not.toContain("Test Devices");
  await d.press("End");
  expect(document.body.textContent).toContain("End the ride on KICKR BIKE SHIFT?");
  expect(document.body.textContent).toContain("Check on the rider first.");
  expect(d.ends()).toEqual([]);
  await d.press("End Ride");
  await vi.waitFor(() => expect(d.box.textContent).toContain("Resetting after a ride."));
  expect(d.ends()).toMatchObject([{ op: "bike_end", device: "bike-1", from: FROM }]);
});

test("a ride that changed since the page loaded is not ended, and the desk says to check again", async () => {
  const d = await desk((b) => {
    if (b.op === "bike_end") return { status: 410, body: { err: "gone" } };
    if (b.op === "bikes") return { status: 200, body: { bikes: [riding] } };
    return { status: 200, body: { rooms: [] } };
  });
  await vi.waitFor(() => expect(d.box.textContent).toContain("Max test"));
  await d.press("End");
  await d.press("End Ride");
  await vi.waitFor(() => expect(document.body.textContent).toContain("This bike has changed since the page last updated."));
});

test("a bike whose resistance didn't reset asks staff to find an admin, and only an admin can mark it available", async () => {
  const stuck = { id: "bike-1", name: "KICKR BIKE SHIFT", state: "unavailable", detail: "releasing", since: FROM, release_failed: true };
  const answer = (b: Body): Answer =>
    b.op === "bike_clear"
      ? { status: 200, body: {} }
      : b.op === "bikes"
        ? { status: 200, body: { bikes: [stuck] } }
        : { status: 200, body: { rooms: [] } };
  const staff = await desk(answer);
  await vi.waitFor(() => expect(staff.box.textContent).toContain("Ask an admin to check the bike."));
  expect(staff.box.querySelector('[aria-label="Mark Available: KICKR BIKE SHIFT"]')).toBeNull();
  await root.fiber.dispose();
  document.body.replaceChildren();
  const admin = await desk(answer, true);
  await vi.waitFor(() => expect(admin.box.textContent).toContain("Check that the pedals turn freely."));
  await admin.press("Mark Available");
  expect(document.body.textContent).toContain("Only do this after checking that the pedals turn freely");
  await admin.press("Mark Available");
  await vi.waitFor(() => expect(admin.ends()).toMatchObject([{ op: "bike_clear", device: "bike-1" }]));
});

test("a desk whose server doesn't know bikes keeps the bike in the device list", async () => {
  const d = await desk((b) => (b.op === "bikes" ? { status: 400, body: { err: "bad" } } : { status: 200, body: { rooms: [] } }));
  await vi.waitFor(() => expect(d.box.textContent).toContain("KICKR BIKE SHIFT"));
  expect(d.box.textContent).not.toContain("Bikes");
});

test("a passing server error keeps the bike panel and an open confirmation", async () => {
  let calls = 0;
  const d = await desk((b) => {
    if (b.op === "bikes") return ++calls === 1 ? { status: 200, body: { bikes: [riding] } } : { status: 500, body: "x" };
    return { status: 200, body: { rooms: [] } };
  });
  await vi.waitFor(() => expect(d.box.textContent).toContain("Max test"));
  await d.press("End");
  await vi.waitFor(() => expect(calls).toBeGreaterThan(1), { timeout: 8000 });
  expect(document.body.textContent).toContain("End the ride on KICKR BIKE SHIFT?");
  expect(d.box.textContent).toContain("Max test");
}, 15_000);

test("an unreadable bike entry is skipped and the rest still show", async () => {
  const d = await desk((b) =>
    b.op === "bikes"
      ? {
          status: 200,
          body: {
            bikes: [
              { id: "bike-2", name: "Other", state: "parked" },
              { ...riding, open: { from: FROM, mode: "later" } },
            ],
          },
        }
      : { status: 200, body: { rooms: [] } },
  );
  await vi.waitFor(() => expect(d.box.textContent).toContain("In use since"));
  expect(d.box.textContent).not.toContain("Other");
  expect(d.box.textContent).not.toContain("Free ride");
});
