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
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Sleep Room"), { timeout: 5000 });
  const button = (text: string): HTMLElement => {
    const scope = document.querySelector('[role="dialog"]') ?? document;
    const all = [...scope.querySelectorAll<HTMLElement>("button")].filter((b) => b.textContent?.trim() === text);
    const last = all.at(-1);
    if (!last) throw new Error(`no button ${text}`);
    return last;
  };
  const press = (text: string) => act(async () => button(text).click());
  const pick = (name: string) =>
    act(async () => {
      const label = [...document.querySelectorAll<HTMLLabelElement>(".dk-choice-row")].find(
        (l) => l.querySelector(".dk-choice-label")?.textContent?.trim() === name,
      );
      if (!label) throw new Error(`no room ${name}`);
      label.querySelector("input")?.click();
    });
  return { box: frame.box, sent, press, pick, button, moves: () => sent.filter((b) => b.op === "room_move") };
}

const E1 = { id: "e1-west", name: "E1 West", from: FROM };
const E2 = { id: "e2-west", name: "E2 West" };
const E3 = { id: "e3-west", name: "E3 West" };

test("only an admin sees Move on an occupied room", async () => {
  const answer = (b: Body): Answer =>
    b.op === "stays" ? { status: 200, body: { rooms: [E1, E2] } } : { status: 200, body: { bikes: [] } };
  const staff = await desk(answer);
  await vi.waitFor(() => expect(staff.box.textContent).toContain("Occupied since"));
  expect(staff.box.querySelector('[aria-label="Move the stay in E1 West"]')).toBeNull();
  await root.fiber.dispose();
  document.body.replaceChildren();
  const admin = await desk(answer, true);
  await vi.waitFor(() => expect(admin.box.querySelector('[aria-label="Move the stay in E1 West"]')).not.toBeNull());
});

test("moving a wrong-room stay names what happens, sends the stay it saw, and says where it went", async () => {
  let moved = false;
  const d = await desk((b) => {
    if (b.op === "room_move") {
      moved = true;
      return { status: 200, body: { room: E2.id, name: E2.name, from: FROM } };
    }
    if (b.op === "stays")
      return { status: 200, body: { rooms: moved ? [{ id: E1.id, name: E1.name }, { ...E2, from: FROM }, E3] : [E1, E2, E3] } };
    return { status: 200, body: { bikes: [] } };
  }, true);
  await vi.waitFor(() => expect(d.box.textContent).toContain("Occupied since"));
  await d.press("Move");
  expect(document.body.textContent).toContain("Move the Stay in E1 West");
  expect(d.button("Move").hasAttribute("disabled")).toBe(true);
  await d.pick("E2 West");
  expect(document.body.textContent).toContain("is recorded in E2 West.");
  expect(document.body.textContent).toContain("The readings from E1 West are removed from the guest’s app. This can’t be undone.");
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("The stay is now in E2 West."));
  expect(d.moves()).toMatchObject([{ op: "room_move", room: E1.id, from: FROM, to: E2.id, mode: "wrong" }]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a room someone stayed in since then keeps the sheet open so staff can choose another", async () => {
  const d = await desk(
    (b) =>
      b.op === "room_move"
        ? { status: 409, body: { err: "busy" } }
        : b.op === "stays"
          ? { status: 200, body: { rooms: [E1, E2, E3] } }
          : { status: 200, body: { bikes: [] } },
    true,
  );
  await vi.waitFor(() => expect(d.box.textContent).toContain("Occupied since"));
  await d.press("Move");
  await d.pick("E2 West");
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Someone has stayed in that room since this stay began."));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
});

test("a move whose reply was lost counts as done once the room list shows it was made", async () => {
  let moved = false;
  const d = await desk((b) => {
    if (b.op === "room_move") {
      moved = true;
      return "offline";
    }
    if (b.op === "stays")
      return {
        status: 200,
        body: {
          rooms: moved
            ? [
                { id: E1.id, name: E1.name },
                { ...E2, from: FROM },
              ]
            : [E1, E2],
        },
      };
    return { status: 200, body: { bikes: [] } };
  }, true);
  await vi.waitFor(() => expect(d.box.textContent).toContain("Occupied since"));
  await d.press("Move");
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("The stay is now in E2 West."));
});

test("a move that never reached the server can be sent again, as the same signed request", async () => {
  let tries = 0;
  const d = await desk((b) => {
    if (b.op === "room_move") return ++tries === 1 ? "offline" : { status: 200, body: { room: E2.id, name: E2.name, from: FROM } };
    if (b.op === "stays")
      return {
        status: 200,
        body: {
          rooms:
            tries > 1
              ? [
                  { id: E1.id, name: E1.name },
                  { ...E2, from: FROM },
                ]
              : [E1, E2],
        },
      };
    return { status: 200, body: { bikes: [] } };
  }, true);
  await vi.waitFor(() => expect(d.box.textContent).toContain("Occupied since"));
  await d.press("Move");
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("Couldn’t connect."));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("The stay is now in E2 West."));
  const [a, b] = d.moves();
  expect(b?.jti).toBe(a?.jti);
});

test("a guest who scanned the wrong room first and then the right one can have the night recorded here", async () => {
  const PREV = FROM - 3_600_000;
  const here = { ...E2, from: FROM, prev: { room: E1.id, name: E1.name, from: PREV } };
  let moved = false;
  const d = await desk((b) => {
    if (b.op === "room_move") {
      moved = true;
      return { status: 200, body: { room: E2.id, name: E2.name, from: PREV } };
    }
    if (b.op === "stays") return { status: 200, body: { rooms: [{ id: E1.id, name: E1.name }, moved ? { ...E2, from: PREV } : here] } };
    return { status: 200, body: { bikes: [] } };
  }, true);
  await vi.waitFor(() => expect(d.box.textContent).toContain("Occupied since"));
  await d.press("Move");
  expect(document.body.textContent).toContain("They scanned E1 West first, at");
  await d.pick("E2 West");
  expect(document.body.textContent).toContain("The readings from E1 West are removed from the guest’s app.");
  expect(document.body.textContent).not.toContain("is available again right away");
  await d.press("Move to E2 West");
  await vi.waitFor(() => expect(document.body.textContent).toContain("The stay is now in E2 West."));
  expect(d.moves()).toMatchObject([{ op: "room_move", room: E2.id, from: FROM, mode: "rescan", prev: { room: E1.id, from: PREV } }]);
  expect(d.moves()[0]).not.toHaveProperty("to");
});
