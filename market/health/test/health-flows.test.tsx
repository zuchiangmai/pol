// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { createDbClient } from "../src/client/db/client.ts";
import { createHandoff } from "../src/client/db/handoff.ts";
import type { Deps } from "../src/client/deps.ts";
import { deviceKind } from "../src/client/devices/self-flow.ts";
import type { Net } from "../src/client/lib/health/proto/request.ts";
import { App, ME, mount, openDeps, quietBackend, roots, settle, setupHealthTestEnv, standInApi, wired } from "./health-harness.tsx";
import { loopback } from "./loopback.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
setupHealthTestEnv();

test("pol: a ForceDecks device's page: the backend names it, the profile is made from the person's, the screen's name shows, a result comes in", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { x25519 } = await import("@noble/curves/ed25519.js");
    const { hpkeSeal } = await import("../src/client/lib/health/proto/hpke.ts");
    const { createFdSelf, FD_INFO } = await import("../src/client/devices/forcedecks/fd-self-flow.ts");
    const { deps, went } = await openDeps();
    deps.profile = { ...deps.profile, get: async () => ({ birth: "1990-05", gender: "Female" }) };
    const sk = x25519.utils.randomSecretKey();
    const pk = Buffer.from(x25519.getPublicKey(sk)).toString("base64url");
    const DEV = "forcedecks-01";
    const FEED = "F".repeat(43);
    const posts: Record<string, unknown>[] = [];
    let lease: Record<string, unknown> | null = null;
    let items: { seq: number; ct: string }[] = [];
    let devState = "available";
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
    const ingested: string[] = [];
    let shut = false;
    const net: Pick<Net, "fetch" | "base"> = {
      base: "https://api.example",
      fetch: async (url) => {
        const path = String(url).replace("https://api.example", "");
        if (path === `/h/1/dev/${DEV}`) return json({ kind: "forcedecks", name: "ForceDecks", state: devState, since: 0 });
        if (path.startsWith(`/h/1/fd/${FEED}`)) {
          const after = Number(new URL(String(url)).searchParams.get("after"));
          return json({
            profile: { state: "ready", label: "K7Q2", name: "20261124200002 K7Q2" },
            lease,
            items: items.filter((i) => i.seq > after),
            more: false,
          });
        }
        throw new TypeError("offline");
      },
    };
    deps.deviceKind = (device) => deviceKind(net, device);
    deps.fd = createFdSelf({
      scratch: (() => {
        const m = new Map<string, unknown>();
        return { get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => void m.set(k, v) };
      })(),
      keys: {
        registeredPk: async () => pk,
        register: async () => ({ ok: true, pk }),
        secret: async () => sk,
        post: async <T,>(_path: string, _type: string, body: Record<string, unknown>) => {
          posts.push(body);
          if (body.op === "profile")
            return { ok: true, body: { ext: "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b", feed: FEED, label: "K7Q2", state: "ready" } as T };
          lease = { state: "open", device: DEV, since: Date.now() };
          return { ok: true, body: { state: "opening" } as T };
        },
      },
      net,
      ingest: async (doc) => {
        if (shut) throw new Error("closed");
        ingested.push(String(doc.id));
        return "saved";
      },
      profile: () => deps.profile.get(),
      me: () => "c".repeat(64),
      now: () => Date.now(),
    });
    const page = mount(<App deps={deps} sub={`s/${DEV}`} />);
    await settle(8);
    expect(posts[0]).toMatchObject({ op: "profile", device: DEV, birth: "1990-05", gender: "Female" });
    expect(posts[0]).not.toHaveProperty("ethnicity");
    expect(page.querySelector("h1")?.textContent).toBe("弹跳与爆发力");
    expect(page.textContent).toContain("末尾应该是 K7Q2");
    expect(deps.db.working()).toBe(false);
    devState = "in_use";
    const press = (label: string) => act(() => [...page.querySelectorAll("button")].find((b) => b.textContent === label)?.click());
    press("开始，然后放下手机");
    await settle(5);
    expect(page.textContent).toContain("设备正在使用中，请稍后再试");
    expect(posts.length).toBe(1);
    devState = "available";
    press("重试");
    await settle(8);
    expect(posts[1]).toMatchObject({ op: "start", device: DEV });
    expect(posts[1]).not.toHaveProperty("testType");
    expect(page.textContent).toContain("20261124200002 K7Q2");
    expect([...page.querySelectorAll(".h-key")].map((k) => k.textContent)).toEqual([
      "Zero Platforms",
      "Start Recording",
      "Stop Recording",
      "Analyse & Save",
    ]);
    expect(deps.db.working()).toBe(true);
    const wait = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(3_300);
      });
    devState = "unavailable";
    await wait();
    expect(page.textContent).toContain("设备暂时离线，请找工作人员帮忙");
    devState = "in_use";
    await wait();
    expect(page.textContent).not.toContain("设备暂时离线");
    const payload = { v: 1, id: "r-1", device: DEV, at: Date.now(), tz: 480, obs: [{ code: "x:fd/cmj/jump_height", v: 31.2, u: "cm" }] };
    const { enc, ct } = await hpkeSeal(x25519.getPublicKey(sk), new TextEncoder().encode(JSON.stringify(payload)), { info: FD_INFO });
    items = [{ seq: 5, ct: Buffer.from([...enc, ...ct]).toString("base64url") }];
    shut = true;
    await wait();
    await settle(3);
    expect(ingested).toEqual([]);
    expect(page.textContent).toContain("数据已收到，还没存入本机，正在重试…");
    expect(page.textContent).toContain("放下手机");
    shut = false;
    await wait();
    await settle(3);
    expect(ingested).toEqual(["r-1"]);
    expect(page.textContent).not.toContain("还没存入本机");
    expect(page.textContent).not.toContain("放下手机");
    expect(page.textContent).toContain("正在整理数据…");
    press("查看报告");
    expect(went).toEqual(["health/fd"]);
    went.length = 0;
    lease = { state: "closed", device: DEV, since: Date.now() };
    await wait();
    await settle(3);
    expect(went).toEqual([]);
    lease = null;
    const again = mount(<App deps={deps} sub={`s/${DEV}`} />);
    await settle(8);
    expect(again.textContent).toContain("开始，然后放下手机");
    expect(again.textContent).not.toContain("已收到");
    const late = { ...payload, id: "r-2" };
    const sealedLate = await hpkeSeal(x25519.getPublicKey(sk), new TextEncoder().encode(JSON.stringify(late)), { info: FD_INFO });
    items = [...items, { seq: 6, ct: Buffer.from([...sealedLate.enc, ...sealedLate.ct]).toString("base64url") }];
    const third = mount(<App deps={deps} sub={`s/${DEV}`} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await settle(8);
    expect(ingested).toEqual(["r-1", "r-2"]);
    expect(third.textContent).toContain("已收到之前检测的结果");
    expect(third.textContent).toContain("开始，然后放下手机");
  } finally {
    vi.useRealTimers();
  }
}, 45_000);

test("pol: held in another tab, the self-service pages (seca mBCA Pro, ForceDecks, power bike, the QR device page) say so and offer 在这里使用 before any test can start", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => loopback({ fail: { evt: "fail", code: "busy" } }).w,
    storage: {},
    hold: () => () => {},
  });
  let asked = 0;
  deps.deviceKind = async () => {
    asked++;
    return { ok: true, kind: "bike", name: "KICKR BIKE SHIFT" };
  };
  for (const sub of ["s/seca-mbca-01", "s/forcedecks-01", "s/kickr-01", "d/kickr-01"]) {
    const page = mount(<App deps={deps} sub={sub} />);
    await settle(5);
    expect(page.textContent).toContain("已在另一个标签页打开");
    expect([...page.querySelectorAll("button")].map((b) => b.textContent)).toContain("在这里使用");
    expect(page.textContent).not.toContain("开始");
  }
  expect(asked).toBe(0);
});

test("pol: the self-service address says what it can't do: not a self-service device, not found, can't reach the server", async () => {
  const { deps } = await openDeps();
  const say = async (k: Awaited<ReturnType<Deps["deviceKind"]>>) => {
    deps.deviceKind = async () => k;
    const page = mount(<App deps={deps} sub="s/room-1" />);
    await settle(5);
    return page.textContent ?? "";
  };
  expect(await say({ ok: true, kind: "lab", name: "Room" })).toContain("这台设备不支持自助检测");
  expect(await say({ ok: false, code: "gone" })).toContain("找不到这台设备");
  const off = await say({ ok: false, code: "network" });
  expect(off).toContain("连不上服务器，请检查网络");
  expect(off).not.toContain("seca");
});

test("pol: leaving the page lets go of the database at once, and coming back opens it again; a tab that gave it away stays away", async () => {
  const { deps } = await openDeps();
  const spawned: ReturnType<typeof loopback>["w"][] = [];
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => {
      const w = loopback().w;
      spawned.push(w);
      return w;
    },
    storage: {},
    hold: () => () => {},
  });
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(deps.db.status().state).toBe("ready");
  act(() => void dispatchEvent(new Event("pagehide")));
  expect(spawned[0]?.terminated).toBe(true);
  expect(deps.db.status().state).toBe("idle");
  act(() => void dispatchEvent(new Event("pageshow")));
  await settle(5);
  expect(deps.db.status().state).toBe("ready");
  expect(spawned).toHaveLength(2);
  let finish = () => {};
  const importing = deps.db.longOp(() => new Promise<void>((r) => (finish = r)));
  act(() => void dispatchEvent(new Event("pagehide")));
  expect(deps.db.status().state).toBe("ready");
  finish();
  await importing;
  await act(async () => deps.db.yieldTo());
  act(() => void dispatchEvent(new Event("pagehide")));
  act(() => void dispatchEvent(new Event("pageshow")));
  await settle(5);
  expect(deps.db.status().state).toBe("away");
  expect(spawned).toHaveLength(2);
});

test("pol: when the tab holding the database doesn't answer, the page says so plainly and that it keeps trying", async () => {
  const { api } = standInApi();
  const shell = { me: () => ({ id: ME, name: "" }), go: () => {}, toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  deps.db = createDbClient({
    os: deps.shell,
    spawn: () => loopback({ fail: { evt: "fail", code: "busy" } }).w,
    storage: {},
    hold: () => () => {},
  });
  const handoff = createHandoff({ db: deps.db, channel: { onmessage: null, postMessage: () => {}, close() {} }, silentMs: 20 });
  const home = mount(<App deps={deps} sub="" handoff={handoff} />);
  await settle(5);
  expect(home.querySelector("[role=alert]")).toBeNull();
  const use = [...home.querySelectorAll("button")].find((b) => b.textContent === "在这里使用") as HTMLButtonElement;
  act(() => use.click());
  await act(async () => {
    await new Promise((r) => setTimeout(r, 60));
  });
  expect(home.querySelector("[role=alert]")?.textContent).toBe("另一个标签页没有回应");
  expect(home.textContent).toContain("这里每隔几秒会自动重试");
  expect([...home.querySelectorAll("button")].some((b) => b.textContent === "在这里使用")).toBe(true);
});

test("pol: 更多 shows Health's version, as its package.json says", async () => {
  const { deps } = await openDeps();
  const { VERSION } = await import("../src/client/version.ts");
  const pkg = JSON.parse(readFileSync(`${import.meta.dirname}/../package.json`, "utf8")) as { version: string };
  expect(VERSION).toBe(pkg.version);
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const row = [...more.querySelectorAll(".h-rowstatic")].find((r) => r.textContent?.includes("版本"));
  expect(row?.textContent).toContain(pkg.version);
});

test("the More page keeps the health assessments folded until their button is pressed", async () => {
  const { deps } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const fold = more.querySelector<HTMLButtonElement>(".h-rowbtn[aria-expanded]");
  expect(fold?.getAttribute("aria-expanded")).toBe("false");
  expect(more.querySelector(".h-tiles")).toBeNull();
  act(() => fold?.click());
  await settle(5);
  expect(fold?.getAttribute("aria-expanded")).toBe("true");
  expect(more.querySelectorAll(".h-tile")).toHaveLength(5);
  act(() => fold?.click());
  expect(more.querySelector(".h-tiles")).toBeNull();
});

test("导出备份 keeps 导出 enabled and, pressed with a short password, says why on the password field instead of exporting", async () => {
  const { deps } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  const button = (root: Element, text: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  act(() => button(more, "备份与换设备").click());
  await settle(2);
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  const go = button(sheet(), "导出");
  expect(go.disabled).toBe(false);
  act(() => go.click());
  await settle(2);
  const pw = sheet().querySelector('input[type="password"]') as HTMLInputElement;
  expect(pw.getAttribute("aria-invalid")).toBe("true");
  const said = document.getElementById(pw.getAttribute("aria-describedby") ?? "");
  expect(said?.textContent).toBe("密码至少 8 位");
});

test("while a backup exports, the sheet shows a wait panel with the time so far and warns before the page is left", async () => {
  const { deps } = await openDeps();
  let open = () => {};
  const gate = new Promise<void>((r) => {
    open = r;
  });
  deps.db.longOp = async <T,>() => {
    await gate;
    return { blob: new Blob(["backup"]), left: 0 } as T;
  };
  deps.save = () => {};
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  const button = (root: Element, text: string) =>
    [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  const type = (input: HTMLInputElement, v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const leave = () => {
    const e = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  };
  act(() => button(more, "备份与换设备").click());
  await settle(2);
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  const [pw, pw2] = [...sheet().querySelectorAll('input[type="password"]')] as HTMLInputElement[];
  type(pw as HTMLInputElement, "a long password");
  type(pw2 as HTMLInputElement, "a long password");
  expect(leave()).toBe(false);
  act(() => button(sheet(), "导出").click());
  await settle(2);
  const wait = sheet().querySelector('[role="status"]');
  expect(wait?.textContent).toContain("正在导出备份…");
  expect(wait?.textContent).toContain("刷新会中断导出");
  expect(wait?.textContent).toContain("已用 0 秒");
  expect(sheet().querySelector('input[type="password"]')).toBeNull();
  expect(button(sheet(), "导出")).toBeUndefined();
  expect(leave()).toBe(true);
  act(() => button(sheet(), "取消").click());
  expect(leave()).toBe(false);
  expect(button(sheet(), "导出备份")).toBeDefined();
  open();
  await settle(10);
  expect(sheet().textContent).not.toContain("已导出");
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  for (const input of sheet().querySelectorAll('input[type="password"]')) type(input as HTMLInputElement, "a long password");
  act(() => button(sheet(), "导出").click());
  await settle(10);
  expect(sheet().textContent).toContain("已导出");
  expect(sheet().querySelector('[role="status"] .h-dot-mark')).toBeNull();
  expect(leave()).toBe(false);
});

test("a damaged database offers 清空后导入备份, which opens 清空数据 in 备份与换设备 on 更多", async () => {
  const { api } = standInApi();
  const went: string[] = [];
  const shell = { me: () => ({ id: ME, name: "" }), go: (to: string) => void went.push(to), toast: () => {} };
  const deps = await wired(shell, api, quietBackend());
  const { w } = loopback({ fail: { evt: "fail", code: "damaged", detail: "page 2: btree" } });
  deps.db = createDbClient({ os: deps.shell, spawn: () => w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const clear = [...more.querySelectorAll("button")].find((b) => b.textContent === "清空后导入备份") as HTMLButtonElement;
  act(() => clear.click());
  await settle(3);
  expect(went).toContain("health/more");
  const sheet = document.querySelector('[role="dialog"]') as HTMLElement;
  expect(sheet.textContent).toContain("此操作无法撤销");
});

test("Privacy and Statistics in More shows the anonymous count on by default; its page turns it off, says nothing was sent, and links to the privacy page", async () => {
  const { deps, went } = await openDeps();
  const more = mount(<App deps={deps} sub="more" />);
  await settle(5);
  const row = [...more.querySelectorAll("button")].find((b) => b.textContent?.includes("匿名统计用户量")) as HTMLButtonElement;
  expect(row.textContent).toContain("已开启");
  act(() => row.click());
  expect(went).toContain("health/stats");
  const page = mount(<App deps={deps} sub="stats" />);
  await settle(5);
  expect(page.textContent).toContain("每天发送一次匿名计数");
  expect(page.textContent).toContain("还没有发送过任何内容。");
  const sw = page.querySelector('[role="switch"]') as HTMLButtonElement;
  expect(sw.getAttribute("aria-checked")).toBe("true");
  act(() => sw.click());
  await settle(3);
  expect(sw.getAttribute("aria-checked")).toBe("false");
  expect((await deps.count.state()).enabled).toBe(false);
  act(() => ([...page.querySelectorAll("button")].find((b) => b.textContent?.includes("隐私说明")) as HTMLButtonElement).click());
  expect(went).toContain("health/privacy");
});

test("a device with records and no backup for days asks to back up; Back Up Now opens More with Backup and Switching Devices flashing, and a backup starts the count again", async () => {
  const { deps, went } = await openDeps();
  const DAY = 86_400_000;
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  const later = Date.now() + 10 * DAY;
  deps.now = () => later;
  const saved: string[] = [];
  deps.save = (name) => void saved.push(name);
  deps.db.longOp = async <T,>() => ({ blob: new Blob(["backup"]), left: 0, missed: false }) as T;
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<App deps={deps} sub="" />));
  await settle(5);
  const ask = () => document.querySelector('[role="alertdialog"]') as HTMLElement | null;
  const button = (at: Element, text: string) => [...at.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  expect(ask()?.textContent).toContain("4 次记录还没有备份。清空浏览器缓存会丢失数据，建议现在备份。");
  expect(ask()?.textContent).not.toContain("天");
  act(() => button(ask() as HTMLElement, "去备份").click());
  await settle(2);
  expect(went.at(-1)).toBe("health/more");
  act(() => root.render(<App deps={deps} sub="more" />));
  await settle(3);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(true);
  expect(box.querySelector(".h-flash")?.textContent).toBe("备份与换设备");

  act(() => button(box, "备份与换设备").click());
  await settle(2);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(false);
  const sheet = () => document.querySelector('[role="dialog"]') as HTMLElement;
  act(() => button(sheet(), "导出备份").click());
  await settle(2);
  const type = (input: HTMLInputElement, v: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, v);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const [pw, pw2] = [...sheet().querySelectorAll('input[type="password"]')] as HTMLInputElement[];
  type(pw as HTMLInputElement, "a long password");
  type(pw2 as HTMLInputElement, "a long password");
  act(() => button(sheet(), "导出").click());
  await settle(10);
  expect(sheet().textContent).toContain("已导出");
  expect(saved).toHaveLength(1);
  act(() => button(sheet(), "再次保存文件").click());
  await settle(2);
  expect(saved).toHaveLength(2);
  expect(await deps.backups.read()).toMatchObject({ at: later, records: 4, later: null });

  act(() => root.render(<App deps={deps} sub="more" />));
  await settle(3);
  expect(box.querySelector(".h-flash")?.hasAttribute("data-on")).toBe(false);
  act(() => root.unmount());
  document.body.replaceChildren();
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

test("the reminder asks at most once every 7 days, whether you answer Later or Back Up Now without finishing; with nothing recorded, or on another page, there is no reminder", async () => {
  const empty = await openDeps();
  empty.deps.now = () => Date.now() + 100 * 86_400_000;
  mount(<App deps={empty.deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();

  const { deps } = await openDeps();
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  let now = Date.now() + 6 * 86_400_000;
  deps.now = () => now;
  mount(<App deps={deps} sub="more" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();
  mount(<App deps={deps} sub="" />);
  await settle(5);
  const ask = document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(ask.textContent).toContain("次记录还没有备份");
  act(() => ([...ask.querySelectorAll("button")].find((b) => b.textContent === "稍后") as HTMLButtonElement).click());
  await settle(2);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect((await deps.backups.read()).later).toBe(now);
  document.body.replaceChildren();
  now += 7 * 86_400_000 - 1;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  document.body.replaceChildren();
  now += 1;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  const again = document.querySelector('[role="alertdialog"]') as HTMLElement;
  expect(again.textContent).toContain("4 次记录还没有备份");
  act(() => ([...again.querySelectorAll("button")].find((b) => b.textContent === "去备份") as HTMLButtonElement).click());
  await settle(2);
  expect((await deps.backups.read()).later).toBe(now);
  document.body.replaceChildren();
  now += 7 * 86_400_000 - 1;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

test("after an earlier backup the reminder says how many days ago it was and how many records came since", async () => {
  const { deps } = await openDeps();
  const DAY = 86_400_000;
  await deps.backups.backedUp(Date.now() - DAY, { records: 0, first: null, last: null });
  for (let i = 0; i < 4; i++)
    await deps.db.rpc.enterManual({
      entries: [{ metric: "loinc:29463-7", value: 80 + i, unit: "kg", at: { ms: Date.now() - i * 60_000, tz_min: 480 } }],
    });
  deps.now = () => Date.now() + 5 * DAY;
  mount(<App deps={deps} sub="" />);
  await settle(5);
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
    "已 6 天没有备份，期间新增 4 次记录。数据只存在这个浏览器里，建议现在备份。",
  );
});
