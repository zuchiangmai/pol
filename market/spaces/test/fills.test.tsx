// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { ActionOutcome, EventRole, EventSlotOwner, EventSurface, ReviewHoldInput } from "@pol-market/events";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { CityHold, SpacesBoard } from "../src/model.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SpaceBanner, SpaceDuty } = await import("../src/client/fills.tsx");

const CITY = "did:zu:city";
const REF = "did:zu:bob~e1";
const DAY = Date.UTC(2026, 10, 25);

const hold = (over: Partial<CityHold> = {}): CityHold => ({
  id: `ev:${REF}`,
  key: "e1",
  space: "sp-hall",
  start: DAY + 18 * 3_600_000,
  end: DAY + 20 * 3_600_000,
  tz: "UTC",
  title: "读书会",
  by: "did:zu:bob",
  at: DAY,
  standing: "wait",
  why: "",
  reviewBy: "",
  reviewAt: 0,
  from: "events",
  ref: REF,
  eventHold: true,
  pending: false,
  ...over,
});

const board = (canManage: boolean, h: CityHold = hold(), rule: "review" | "direct" = "review"): SpacesBoard => ({
  loaded: true,
  city: { id: CITY, name: "测试城" },
  me: canManage ? "did:zu:ada" : "did:zu:bob",
  canManage,
  now: DAY,
  zone: 0,
  todayFrom: DAY,
  todayTo: DAY + 86_400_000,
  spaces: [
    {
      id: "sp-hall",
      name: "大厅",
      place: "",
      kind: "room",
      cap: 30,
      hours: "",
      rule,
      about: "",
      order: 0,
      by: "did:zu:ada",
      at: DAY,
      pending: false,
    },
  ],
  holds: [h],
});

const owner = (role: EventRole, surface: EventSurface = "public"): EventSlotOwner => ({
  event: { city: CITY, event: REF },
  sub: REF,
  phase: "before",
  surface,
  role,
  from: `/events/${REF}`,
});

let root: Root | undefined;
const drop = (): void => {
  if (root) act(() => root?.unmount());
  root = undefined;
};

afterEach(() => {
  drop();
  document.body.replaceChildren();
});

interface Drawn {
  readonly box: HTMLElement;
  readonly said: ReviewHoldInput[];
  readonly toasts: string[];
}

async function banner(
  b: SpacesBoard,
  o: EventSlotOwner,
  answer: ActionOutcome | Error = { ok: true, data: undefined },
  closed = false,
): Promise<Drawn> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const said: ReviewHoldInput[] = [];
  const toasts: string[] = [];
  const city: CityNow = { did: CITY, name: "测试城", loaded: true, resident: true, roles: [], ...(closed ? { closed: DAY } : {}) };
  const kit = standardKit({ useCity: hookOf(city), toast: (text) => void toasts.push(text) });
  await act(async () =>
    root?.render(
      <SpaceBanner
        {...kit}
        {...o}
        useBoard={hookOf(b)}
        reviewHold={async (input) => {
          said.push(input);
          if (answer instanceof Error) throw answer;
          return answer;
        }}
        t={domain("spaces")}
      />,
    ),
  );
  return { box, said, toasts };
}

const press = async (el: Element | null | undefined): Promise<void> => {
  if (!(el instanceof HTMLElement)) throw new Error("nothing to press");
  await act(async () => el.click());
};

const buttons = (box: ParentNode): string[] => [...box.querySelectorAll("button")].map((b) => b.textContent ?? "");

test("a host sees the space approval waiting, with no way to judge it", async () => {
  const { box } = await banner(board(false), owner("host"));
  expect(box.querySelector(".sp-ban")?.textContent).toBe("空间审批大厅 · 待审批");
  expect(buttons(box)).toEqual([]);
});

test("attendees, visitors and crew who are no officers see nothing, not even an empty line", async () => {
  for (const role of ["attendee", "visitor", "crew", "curator"] as const) {
    const { box } = await banner(board(false), owner(role));
    expect(box.innerHTML).toBe("");
    drop();
  }
});

test("an officer approves the waiting hold in place with no reason", async () => {
  const { box, said, toasts } = await banner(board(true), owner("space-admin"));
  expect(buttons(box)).toEqual(["驳回", "通过"]);
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "通过"));
  expect(said).toEqual([{ city: CITY, holdId: `ev:${REF}`, decision: "approve" }]);
  expect(toasts).toEqual(["已通过"]);
});

test("an officer declines in a sheet that Escape closes, saying why if they wish", async () => {
  const { box, said } = await banner(board(true), owner("curator"));
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "驳回"));
  const sheet = document.querySelector(".ui-sheet");
  if (!sheet) throw new Error("the decline sheet opens");
  const confirm = [...sheet.querySelectorAll("button")].find((b) => b.textContent === "确认驳回");
  expect(confirm?.disabled).toBe(false);
  const area = sheet.querySelector<HTMLTextAreaElement>(".ui-field textarea");
  if (!area) throw new Error("the reason box is there");
  expect(area.required).toBe(false);
  expect(area.labels?.[0]?.textContent).toBe("驳回说明（选填）");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "那天已借给市集");
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(confirm?.disabled).toBe(false);
  await press(confirm);
  expect(said).toEqual([{ city: CITY, holdId: `ev:${REF}`, decision: "decline", reason: "那天已借给市集" }]);
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());

  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "驳回"));
  await act(async () => {
    document.querySelector(".ui-sheet")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
  expect(said).toHaveLength(1);
});

test("a refused decline stays in the sheet and says why", async () => {
  const refused: ActionOutcome = { ok: false, error: { code: "forbidden", retryable: false, messageKey: "仅协调者或策展人可审核" } };
  const { box } = await banner(board(true), owner("curator"), refused);
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "驳回"));
  const area = document.querySelector(".ui-sheet textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "不合适");
    area?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press([...(document.querySelector(".ui-sheet")?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "确认驳回"));
  expect(document.querySelector(".ui-sheet")?.textContent).toContain("仅协调者或策展人可审核");
});

test("a write that fails says so, gives the buttons back and keeps the reason written in the sheet", async () => {
  const { box, said, toasts } = await banner(board(true), owner("space-admin"), new Error("store down"));
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "通过"));
  expect(said).toHaveLength(1);
  expect(toasts).toEqual(["没有保存，请再试一次"]);
  expect([...box.querySelectorAll("button")].every((b) => !b.disabled)).toBe(true);
  await press([...box.querySelectorAll("button")].find((b) => b.textContent === "驳回"));
  const area = document.querySelector(".ui-sheet textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "那天已借给市集");
    area?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const confirm = [...(document.querySelector(".ui-sheet")?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "确认驳回");
  await press(confirm);
  expect(said).toHaveLength(2);
  expect(document.querySelector(".ui-sheet")?.textContent).toContain("没有保存，请再试一次");
  expect(document.querySelector<HTMLTextAreaElement>(".ui-sheet textarea")?.value).toBe("那天已借给市集");
  expect(confirm?.disabled).toBe(false);
});

test("a declined hold shows its reason; one still on this device says so; a closed city or a settled hold offers no buttons", async () => {
  const no = await banner(board(true, hold({ standing: "no", why: "那天检修" })), owner("host"));
  expect(no.box.querySelector(".sp-ban-v b")?.textContent).toBe("未通过");
  expect(no.box.querySelector(".sp-ban-why")?.textContent).toBe("那天检修");
  expect(buttons(no.box)).toEqual([]);
  drop();

  const sending = await banner(board(false, hold({ pending: true })), owner("host"));
  expect(sending.box.querySelector(".unsent")).not.toBeNull();
  drop();

  const shut = await banner(board(true), owner("space-admin"), undefined, true);
  expect(buttons(shut.box)).toEqual([]);
  drop();

  const drawer = await banner(board(true), owner("space-admin", "drawer"));
  expect(drawer.box.querySelector(".sp-ban")?.hasAttribute("data-compact")).toBe(true);
});

test("a space that takes bookings directly says nothing once its hold stands", async () => {
  const { box } = await banner(board(true, hold({ standing: "ok" }), "direct"), owner("host"));
  expect(box.innerHTML).toBe("");
});

async function duty(b: SpacesBoard, role: EventRole): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root?.render(
      <SpaceDuty
        {...standardKit()}
        city={CITY}
        role={role}
        useBoard={hookOf(b)}
        reviewHold={async () => ({ ok: true, data: undefined })}
        t={domain("spaces")}
      />,
    ),
  );
  return box;
}

test("the events home counts the holds waiting for a space officer, and nothing for anyone else", async () => {
  const officer = await duty(board(true), "space-admin");
  expect(officer.querySelector("a.sp-duty")?.textContent).toBe("1 条空间预订待审批");
  expect(officer.querySelector("a.sp-duty")?.getAttribute("href")).toBe("/spaces/review?from=%2Fevents");
  drop();
  const member = await duty(board(false), "host");
  expect(member.innerHTML).toBe("");
  drop();
  const none = await duty(board(true, hold({ standing: "ok" })), "space-admin");
  expect(none.innerHTML).toBe("");
});
