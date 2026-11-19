// @vitest-environment happy-dom
//
// 健康服务台's page as the device draws it: V0.2's desk, given what the app
// hands over. Staff see the board; someone not on staff gets V0.2's refusal;
// a manual submission is sealed in the page to the person's key and reaches
// the app as bytes only.

import { x25519 } from "@noble/curves/ed25519.js";
import type { DeskBoard, DeskGate, DeskSubmission, HealthDeskApi } from "@pol/app-kit/views/health-desk";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { SheetMount, ViewOs } from "../../src/os.ts";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/health-desk/index.ts";
import { hpkeOpen } from "../../src/views/health-desk/lib/health/proto/hpke.ts";
import { encodeIdentity } from "../../src/views/health-desk/lib/health/proto/qr.ts";

// The first draw loads the whole view and its sealing code; on a busy machine that takes longer than the usual five seconds.
vi.setConfig({ testTimeout: 30_000 });

// The tests read V0.2's source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// React's test helper: updates inside act() are drawn before it returns.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

// An invented staff member and an invented customer.
const ME = "did:zu:staffaaaaaaaaaaaaaaaaaaa";
const UID = "ab".repeat(32);

/** The shell's side: sheets open in the page (V0.2's scan sheet among them). */
function shell(): ViewOs {
  return standInOs({
    app: "health-desk",
    me: () => ({ id: ME, name: "" }),
    title: () => "健康服务台",
    sheet(html: string, onMount?: SheetMount) {
      const wrap = document.createElement("div");
      wrap.className = "sheet";
      wrap.innerHTML = html;
      document.body.append(wrap);
      let off: unknown;
      const close = (): void => {
        if (typeof off === "function") off();
        wrap.remove();
      };
      off = onMount?.(wrap, close);
      return close;
    },
  });
}

const BOARD: DeskBoard = {
  devices: [
    { id: "scale", name: "体脂秤" },
    {
      id: "ecg",
      name: "心电图机",
      open: { session: "s1", device: "ecg", uid: "cd".repeat(32), from: 0, until: Date.UTC(2026, 10, 18, 14), code: "180014", pending: true },
    },
  ],
  rooms: [{ id: "room1", name: "睡眠屋 1" }],
  pending: [],
};

/** What the app hands over, answering from memory; actions are recorded. */
function deskApi(gate: DeskGate, board: DeskBoard | null = BOARD): HealthDeskApi & { submitted: DeskSubmission[] } {
  const submitted: DeskSubmission[] = [];
  const ok = <T,>(body: T) => ({ ok: true as const, body });
  return {
    submitted,
    me: ME,
    gate: () => gate,
    board: () => board,
    boardAt: () => 1,
    maxCt: 512 * 1024,
    load: () => {},
    watch: () => () => {},
    who: async (qr) => ok({ uid: qr.split(":")[1]?.toLowerCase() ?? "", history: [], open: [] }),
    start: async () => ({ ok: false, code: "busy" }),
    stop: async () => ok({}),
    async submit(sub) {
      submitted.push(sub);
      return ok({});
    },
    claim: async () => ok({}),
    reissue: async () => ok({}),
    staff: async () => ok({ admins: [], staff: [] }),
    staffAdd: async () => ok({ admins: [], staff: [] }),
    staffRemove: async () => ok({ admins: [], staff: [] }),
    note: () => "",
    setNote: async () => {},
    recent: () => [],
    addRecent: async () => {},
    dropRecent: async () => {},
  };
}

async function draw(api: HealthDeskApi, os = shell()): Promise<HTMLElement> {
  const entry = views["health-desk"];
  if (!entry) throw new Error("no health-desk view");
  const Page = await entry.load();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => root.render(<Page os={os} api={api as never} sub="" renderSlot={(() => null) as never} />));
  await settle();
  return container;
}

const button = (root: ParentNode, text: string): HTMLElement => {
  const found = [...root.querySelectorAll<HTMLElement>("button, [role=option]")].find((b) => b.textContent?.trim() === text);
  if (!found) throw new Error(`no button says ${text} in: ${document.body.textContent}`);
  return found;
};

const press = async (el: HTMLElement): Promise<void> => {
  act(() => el.click());
  await settle();
};

/** Types into a React input as a person would. */
const type = async (input: HTMLInputElement, value: string): Promise<void> => {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
};

test("staff see V0.2's board: devices, who is on them, rooms and the three tabs", async () => {
  const root = await draw(deskApi({ k: "ready", admin: true }));
  const text = root.textContent ?? "";
  // The page is called by the app's full name.
  expect(root.querySelector(".dk-bar h1")?.textContent).toBe("健康服务台");
  expect(text).toContain("检测设备");
  expect(text).toContain("体脂秤");
  expect(text).toContain("空闲");
  expect(text).toContain("检测中 · 顾客 ·· cdcd");
  expect(text).toContain("睡眠屋");
  expect(text).toContain("授权");
  for (const tab of ["看板", "待认领", "设备码"]) expect(button(root, tab)).toBeTruthy();
  // A session the city has not kept yet says so on its line.
  expect(root.querySelector(".dk-row .unsent")).not.toBeNull();
});

test("an admin's 授权使用者 says who may manage the list, in plain words", async () => {
  const root = await draw(deskApi({ k: "ready", admin: true }));
  await press(button(root, "授权"));
  expect(root.textContent).toContain("两种角色权限相同，仅管理员可管理名单");
  expect(root.textContent).not.toContain("后端");
});

test("someone not on staff gets V0.2's refusal under the app's full name, with their id and a way to ask again", async () => {
  const api = deskApi({ k: "noaccess" });
  const load = vi.spyOn(api, "load");
  const root = await draw(api);
  const text = root.textContent ?? "";
  // Headed 健康服务台 like every other state of the page; the line says why.
  expect([...root.querySelectorAll(".dk-bar h1")].map((h) => h.textContent)).toEqual(["健康服务台"]);
  expect(text).not.toContain("无权限");
  expect(text).toContain("此账号不是服务人员，无法使用服务台。请联系管理员授权");
  expect(text).toContain(ME);
  expect(text).not.toContain("检测设备");
  const before = load.mock.calls.length;
  await press(button(root, "重新检查"));
  expect(load.mock.calls.length).toBeGreaterThan(before);
});

test("a manual submission is sealed in the page to the person's key and reaches the app as bytes", async () => {
  const sk = x25519.utils.randomSecretKey();
  const qr = encodeIdentity(UID, x25519.getPublicKey(sk));
  const api = deskApi({ k: "ready", admin: false }, { ...BOARD, devices: [{ id: "scale", name: "体脂秤" }] });
  const root = await draw(api);

  // Scan: V0.2's sheet, with the code pasted in.
  await press(button(root, "扫码"));
  const sheet = document.querySelector<HTMLElement>(".sheet");
  if (!sheet) throw new Error("no scan sheet");
  await type(sheet.querySelector<HTMLInputElement>("#scanCode") as HTMLInputElement, qr);
  await press(sheet.querySelector<HTMLElement>("[data-ok]") as HTMLElement);
  expect(root.textContent).toContain("选择设备开始检测");

  await press(button(root, "手动提交结果"));
  expect(root.textContent).toContain("手动提交");
  await press(button(root, "选择指标"));
  const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((o) => o.textContent?.startsWith("Body Fat Percentage"));
  if (!option) throw new Error("no Body Fat Percentage among the metrics");
  await press(option);
  await type(root.querySelector<HTMLInputElement>(".dk-entry input") as HTMLInputElement, "21.5");
  await press(button(root, "加密并提交"));
  await settle();

  expect(api.submitted).toHaveLength(1);
  const [sent] = api.submitted;
  if (!sent) throw new Error("nothing submitted");
  expect(sent.qr).toBe(qr);
  expect(sent.device).toBe("scale");
  expect(sent.ct).toBeInstanceOf(Uint8Array);
  expect(new TextDecoder().decode(sent.ct)).not.toContain("loinc:41982-0");
  const plain = await hpkeOpen(sk, sent.ct.slice(0, 32), sent.ct.slice(32), { info: new TextEncoder().encode("sibian-health-1") });
  if (!plain) throw new Error("the person's key does not open it");
  const doc = JSON.parse(new TextDecoder().decode(plain));
  expect(doc).toMatchObject({ v: 1, id: sent.id, uid: UID, src: "staff:scale", obs: [{ code: "loinc:41982-0", v: 21.5, u: "%" }], sig: { by: ME } });
});
