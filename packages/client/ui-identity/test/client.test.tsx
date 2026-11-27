// @vitest-environment happy-dom
//
// ui-identity's row on dsh's registry, under the layout's frame
// (client/index.ts): each page at its address in `main`; 「我」's sheet over
// the page while the desktop asks for it, gone on another page; the card over
// the desktop while the recovery key's only copy is here; the old version's
// way in (someone V0.2 left an identity for goes from the desktop to the
// upgrade's page, 登录 offers the old recovery key, 恢复密钥 returns there),
// only while the upgrade's page is on this device; 设置's 身份 in the place
// 设置 leaves; the login page answering its opener; and all of it gone when
// the row unloads. The keys are held in memory (the page has no IndexedDB
// here), V0.2's keyring and the viewfinder stand in.

import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { keyMessage, loginRequest, newLoginCode, READY, randomRotationSecret, randomSecretKey, readKeyMessage, unsealKey } from "@pol/zu";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { UiIdentityService } from "../src/index.ts";

const olds = vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  return { list: [] as { id: string }[] };
});
vi.mock("@pol/qr", () => ({ lens: () => () => {} }));

const CITY = "did:zu:citycitycitycitycity";

let root: Context;
afterEach(async () => {
  olds.list = [];
  vi.unstubAllGlobals();
  await root.fiber.dispose();
  document.body.replaceChildren();
});

/** The page with the row on it, and a stand-in desktop at "/" (ui-desk's key) and 设置 declaring hall.section. */
async function page(over: { upgrade?: boolean } = {}) {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: CITY, label: "测试城" });
  // The React layer: the standard kit (useLink), and the addresses of the pages it draws (/upgrade among them).
  await root.plugin(UiService);
  root.layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
  root.slots.register({ name: "main", key: "shell.home" }, () => createElement("div", { id: "desk" }, "桌面"));
  // The upgrade's page, as its row shows it in main under the row's name (packages/upgrade GUIDE).
  if (over.upgrade) {
    root.provide("upgrade");
    root.set("upgrade", { listOld: async () => olds.list, model: () => undefined } as never);
    root.slots.register({ name: "main", key: "upgrade" }, () => createElement("p", { id: "upgrade" }, "升级"));
  }
  root.slots.register(
    { name: "main", key: "test.hall", children: { "hall.section": { kind: "list", scope: "root" } } } as never,
    (({ renderSlot }: { renderSlot: (name: string, owner: object) => ReactNode }) =>
      createElement(
        "div",
        { id: "hall" },
        renderSlot("hall.section", { section: "me", place: "pane", sub: "", home: "/settings/hall" }),
      )) as never,
  );
  const row = root.plugin(client, { directory: "https://directory.test", dev: false, host: "https://city.test" });
  await row;
  const identity = (): UiIdentityService => root.uiIdentity;
  const go = (address: string) => root.layout.go(address);
  const at = () => root.layout.panelInfo.getSnapshot();
  const title = () => frame.box.querySelector(".v2bar h1")?.textContent;
  return { frame, row, identity, go, at, title, box: frame.box };
}

const held = (rotation = true) => ({
  did: "did:zu:bc57kuynij5us2z5llvflxqm",
  secret: randomSecretKey(),
  ...(rotation ? { rotation: { curve: "p256" as const, secret: randomRotationSecret("p256") } } : {}),
});

test("each page is at its address in main, under its name, and goes with the row", async () => {
  // The relay is waited on and does not answer: a code stays on the page.
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const { go, title, box, row } = await page();
  for (const [address, name] of [
    ["/new", "注册"],
    ["/receive", "登录"],
    ["/receive/scan", "登录"],
    ["/recover", "登录"],
    // The host sends a phone that read a code here with its room; without one the address is /give.
    ["/link?room=abc", "连接新设备"],
    ["/login", "登录"],
  ] as const) {
    go(address);
    await vi.waitFor(() => expect(title()).toBe(name));
  }
  // The scan page's code is there at once.
  go("/receive/scan");
  await vi.waitFor(() => expect(box.querySelector(".id-qr svg")).not.toBeNull());
  expect(document.title).toContain("登录");

  await row.dispose();
  await vi.waitFor(() => expect(box.querySelector(".v2page")).toBeNull());
  expect(root.slots.entriesOfSlot("main").some((e) => String(e.options.key).startsWith("shell.new"))).toBe(false);
  expect(root.layout.pages().some((p) => p.key === "shell.receive")).toBe(false);
  expect(root.slots.entriesOfSlot("shell.overlay").some((e) => String(e.options.id).startsWith("identity."))).toBe(false);
});

test("pages with nothing to do lead on: /give and /new/key with no identity go to the desktop; /new with a named one to the recovery key", async () => {
  const { go, at, identity } = await page();
  go("/give");
  await vi.waitFor(() => expect(at().path).toBe("/"));
  go("/new/key");
  await vi.waitFor(() => expect(at().path).toBe("/"));
  // An identity whose key is saved: 恢复密钥 has nothing to show either.
  await identity().person.refresh();
  expect(identity().person.person.getSnapshot()).toBeUndefined();
});

test("「我」's sheet opens over the page when the desktop asks, leads away and closes, and closes on another page", async () => {
  const { go, identity, at } = await page();
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(held(true));
  await identity().person.refresh();
  go("/");
  identity().openMe();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet .ui-sheet-title")?.textContent).toBe("身份"));
  // The keyboard is in the sheet once it opens (the parts library's sheet keeps focus in it).
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")?.contains(document.activeElement)).toBe(true));
  // It opens on the current account, never on 切换 or the red 退出登录.
  expect(document.activeElement?.classList.contains("me-sheet-card")).toBe(true);
  expect(document.querySelector(".me-sheet-save")?.textContent).toContain("恢复密钥还没保存");
  (document.querySelector('.ui-sheet a[href="/give"]') as HTMLElement).click();
  await vi.waitFor(() => expect(at().path).toBe("/give"));
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")).toBeNull());
});

test("the card asks for the recovery key over the desktop while its only copy is here, and goes once it is typed back", async () => {
  const { go, identity, box } = await page();
  const me = held(true);
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(me);
  go("/receive");
  go("/");
  await vi.waitFor(() => expect(box.querySelector(".save-remind")).not.toBeNull());
  go("/receive");
  await vi.waitFor(() => expect(box.querySelector(".save-remind")).toBeNull());
  go("/");
  await vi.waitFor(() => expect(box.querySelector(".save-remind")).not.toBeNull());
  const key = identity().person.recoveryKey() as string;
  expect(await identity().person.confirm(key)).toBe("saved");
  await vi.waitFor(() => expect(box.querySelector(".save-remind")).toBeNull());
});

test("someone V0.2 left an identity for goes from the desktop to the upgrade's page, once; 登录 offers the old recovery key; 恢复密钥 returns there", async () => {
  olds.list = [{ id: "old" }];
  const { go, at, identity, box } = await page({ upgrade: true });
  await identity().olds();
  go("/receive");
  // 登录 shows the flat login ways directly and offers the old version's recovery key underneath; /receive/ways redirects here.
  await vi.waitFor(() => expect(box.textContent).toContain("有旧版的恢复密钥？"));
  expect(box.textContent).toContain("升级旧版身份");
  await vi.waitFor(() => expect(box.querySelectorAll(".jr-choice")).toHaveLength(2));
  const choices = [...box.querySelectorAll(".jr-choice b")].map((b) => b.textContent);
  // No city's host here: the first way, which needs the city, says so.
  expect(choices).toEqual(["扫码登录 · 要联网", "恢复密钥登录"]);
  go("/receive/ways");
  await vi.waitFor(() => expect(at().path).toBe("/receive"));
  go("/");
  await vi.waitFor(() => expect(at().path).toBe("/upgrade"));
  // Asked again once there: nobody is taken anywhere twice.
  const move = at().move;
  expect(identity().toUpgrade()).toBe(false);
  expect(at().move).toBe(move);
  // Back from the upgrade's page: the desktop, not the upgrade's page again.
  go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk")).not.toBeNull());
  expect(at().path).toBe("/");

  // A did:zu the upgrade made: its recovery key's screens say the key is new and the old version's no longer used, and
  // go back to the upgrade's page once confirmed.
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(held(true));
  go("/upgrade");
  go("/new/key");
  await vi.waitFor(() => expect(box.textContent).toContain("你的新恢复密钥"));
  expect(box.textContent).toContain("原来的恢复密钥不再使用");
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
  await vi.waitFor(() => expect(button("密码管理器")).toBeDefined());
  button("密码管理器").click();
  await vi.waitFor(() => expect(box.querySelector(".kp-key")).not.toBeNull());
  const key = (box.querySelector(".kp-key")?.textContent ?? "").replace(/\s+/g, "");
  button("复制密钥").click();
  await vi.waitFor(() => expect(button("我已存好").disabled).toBe(false));
  button("我已存好").click();
  await vi.waitFor(() => expect(box.querySelector('input[autocomplete="current-password"]')).not.toBeNull());
  (box.querySelector('input[autocomplete="current-password"]') as HTMLInputElement).value = key;
  box.querySelector("form.kp-prove")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(at().path).toBe("/upgrade"));
});

test("without the upgrade's page on this device, nobody is led there and 登录 shows the flat login ways, no old recovery key", async () => {
  olds.list = [{ id: "old" }];
  const { go, at, box } = await page();
  go("/receive");
  await vi.waitFor(() => expect(box.textContent).toContain("扫码登录"));
  expect(box.textContent).toContain("注册新账号");
  expect(box.textContent).not.toContain("升级旧版身份");
  go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk")).not.toBeNull());
  expect(at().path).toBe("/");
});

test("设置's 身份 is in the place 设置 leaves, with nothing to unfold, and goes with the row", async () => {
  const { identity, box, frame, row } = await page();
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(held(false));
  await identity().person.refresh();
  frame.open("test.hall");
  await vi.waitFor(() => expect(box.querySelector("#hall .me-card")).not.toBeNull());
  expect([...box.querySelectorAll("#hall .me-key code")].map((c) => c.textContent)).toEqual([
    "did:zu:bc57kuynij5us2z5llvflxqm",
    identity().person.person.getSnapshot()?.publicKey,
  ]);
  expect(box.querySelector("#hall [aria-expanded]")).toBeNull();
  expect(box.querySelector('#hall a[href="/settings/hall/me/key"]')?.textContent).toBe("恢复密钥不在本机›");
  await row.dispose();
  await vi.waitFor(() => expect(box.querySelector("#hall .me-card")).toBeNull());
});

test("the login page: alone, it says who opens it; opened, it gives this identity to the origin the browser reports, on 交出", async () => {
  const { go, identity, box } = await page();
  go("/login");
  await vi.waitFor(() => expect(box.textContent).toContain("这一页由要登录的网站打开。"));

  const me = held(false);
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(me);
  const said: { data: unknown; origin: string }[] = [];
  const opener = { postMessage: (data: unknown, origin: string) => void said.push({ data, origin }) };
  const close = vi.fn();
  vi.stubGlobal("opener", opener);
  vi.stubGlobal("close", close);
  go("/receive");
  go("/login");
  await vi.waitFor(() => expect(said).toEqual([{ data: READY, origin: "*" }]));
  expect(box.textContent).toContain("等待请求…");
  // A message from anyone else, or not a request, is not heard.
  window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: "https://other.test", source: window as never }));
  window.dispatchEvent(
    new MessageEvent("message", { data: keyMessage(me.did, me.secret), origin: "https://other.test", source: opener as never }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(box.textContent).toContain("等待请求…");
  window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: "https://other.test", source: opener as never }));
  await vi.waitFor(() => expect(box.textContent).toContain("把这个身份交给 https://other.test？"));
  [...box.querySelectorAll("button")].find((b) => b.textContent === "交出")?.click();
  expect(said).toHaveLength(2);
  expect(said[1]?.origin).toBe("https://other.test");
  expect(readKeyMessage(said[1]?.data as Uint8Array)?.did).toBe(me.did);
  expect(close).toHaveBeenCalledTimes(1);
});

test("注册 opened from another page (a write there asked for an identity) goes straight on to 欢迎 once the key is verified, and ends back on that page", async () => {
  const { go, at, identity, box } = await page();
  root.layout.page({ key: "test.event", exact: ["/event"], title: () => "活动" });
  root.slots.register({ name: "main", key: "test.event" }, () => createElement("p", { id: "event" }, "活动"));
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save(held(true));
  go("/event");
  go("/new");
  go("/new/key");
  await vi.waitFor(() => expect(box.textContent).toContain("只有它能找回你的账号"));
  expect(box.querySelector(".jr-names li.on")?.textContent).toBe("恢复密钥");
  const button = (label: string) => [...box.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLButtonElement;
  await vi.waitFor(() => expect(button("密码管理器")).toBeDefined());
  button("密码管理器").click();
  await vi.waitFor(() => expect(box.querySelector(".kp-key")).not.toBeNull());
  const key = (box.querySelector(".kp-key")?.textContent ?? "").replace(/\s+/g, "");
  button("复制密钥").click();
  await vi.waitFor(() => expect(button("我已存好").disabled).toBe(false));
  button("我已存好").click();
  await vi.waitFor(() => expect(box.querySelector('input[autocomplete="current-password"]')).not.toBeNull());
  (box.querySelector('input[autocomplete="current-password"]') as HTMLInputElement).value = key;
  box.querySelector("form.kp-prove")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  // Verified: goes straight to 入城, which no passport here can ask, so straight to 欢迎.
  await vi.waitFor(() => expect(at().path).toBe("/new/done"));
  await vi.waitFor(() => expect(box.textContent).toContain("进入桌面"));
  [...box.querySelectorAll("button")].find((b) => b.textContent === "进入桌面")?.click();
  await vi.waitFor(() => expect(at().path).toBe("/event"));
});

test("a page opened at its address, as the page loads, begins its visit: 注册's form is there", async () => {
  history.replaceState(null, "", "/new");
  try {
    const { box, title } = await page();
    await vi.waitFor(() => expect(title()).toBe("注册"));
    await vi.waitFor(() => expect(box.querySelector("#new-handle")).not.toBeNull());
  } finally {
    history.replaceState(null, "", "/");
  }
});

test("entering /new/key?join=1 with an unsaved recovery key renders 注册 and the recovery card synchronously with zero reload or Back bounce", async () => {
  const { go, at, identity, box, title } = await page();
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  try {
    const keys = identity() as unknown as {
      m: { bootDid?: string; keys: { save(h: unknown): Promise<void> } };
    };
    // Simulate an earlier account already booted on this tab before the new named unsaved account was created.
    keys.m.bootDid = "did:zu:earlieraccount0000000000";
    await keys.m.keys.save({ ...held(true), handle: "ada.city.test", name: "阿达" });
    await identity().person.readKeys();

    // Visiting /new without ?add=1 replaces history straight to /new/key?join=1 instead of pushing a Back-button trap.
    go("/");
    const moveBefore = at().move;
    go("/new");
    await vi.waitFor(() => expect(`${at().path}${at().search}`).toBe("/new/key?join=1"));
    expect(at().move).toBe(moveBefore + 1);
    expect(reload).not.toHaveBeenCalled();

    // Both the top-bar title ("注册") and the <Stages> + <Save> body stay mounted with no blank-frame collapse.
    expect(title()).toBe("注册");
    expect(box.querySelector(".jr-names li.on")?.textContent).toBe("恢复密钥");
    expect(box.textContent).toContain("只有它能找回你的账号");
  } finally {
    reload.mockRestore();
  }
});

test("giveCode hands a scanned login code to /give: asks for confirmation when signed in, and explains when signed out", async () => {
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: 404 })));
  const { identity, at, box } = await page();
  const code = await newLoginCode("https://city.test");

  // Signed-out phone scanning from Passport sees the missing-login explanation instead of bouncing silently to "/".
  expect(identity().giveCode(code.url)).toBe(true);
  await vi.waitFor(() => {
    expect(at().path).toBe("/give");
    expect(box.textContent).toContain("这台设备还没有登录");
  });

  // Signed-in phone scanning from Passport opens the confirmation question directly at /give.
  const keys = identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
  await keys.m.keys.save({ ...held(true), name: "阿达" });
  await identity().person.readKeys();
  expect(identity().giveCode(code.url)).toBe(true);
  await vi.waitFor(() => {
    expect(box.textContent).toContain("让新设备登录");
    expect(box.textContent).toContain("city.test");
  });
});

test("/link inside an embedded WebView shows the system-browser prompt", async () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 MicroMessenger/8.0.50" });
  const { go, box } = await page();
  const code = await newLoginCode("https://city.test");
  const u = new URL(code.url);
  const room = u.pathname.split("/").pop() ?? "";
  go(`/link?room=${room}${u.hash}`);
  await vi.waitFor(() => {
    expect(box.textContent).toContain("建议在系统浏览器中打开");
    expect(box.textContent).toContain("这台设备还没有登录");
  });
});

test("pod/anchor updates Held.homeCity and giver uses updated or unanchored Sync state instead of stale first city", async () => {
  const { identity } = await page();
  const me = held(true);
  const NEW_CITY = "did:zu:newanchorcitynewanchorci";
  const keys = identity() as unknown as {
    m: { keys: { save(h: unknown): Promise<void>; load(): Promise<{ homeCity?: string } | undefined> } };
  };
  await keys.m.keys.save({ ...me, homeCity: CITY });
  root.provide("keys");
  root.set("keys", { did: () => me.did } as never);

  globalThis.localStorage?.setItem(`pol.pod.anchor:${me.did}`, NEW_CITY);
  root.emit("pod/anchor", NEW_CITY);
  await vi.waitFor(async () => {
    expect((await keys.m.keys.load())?.homeCity).toBe(NEW_CITY);
  });

  const handed: Uint8Array[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        handed.push(new Uint8Array(init.body as ArrayBuffer));
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/.well-known/pol-city")) {
        return new Response(JSON.stringify({ name: "新设备城" }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }),
  );

  const code1 = await newLoginCode("https://city.test");
  const stop1 = identity().giver.start(code1.url);
  await vi.waitFor(() => expect(identity().giver.giving.getSnapshot().step).toBe("confirm"));
  await identity().giver.allow();
  stop1();
  await vi.waitFor(() => expect(handed).toHaveLength(1));
  const firstBytes = handed[0];
  if (!firstBytes) throw new Error("missing first handover payload");
  const opened1 = await unsealKey(code1, firstBytes);
  if (!opened1) throw new Error("failed to unseal first payload");
  expect(readKeyMessage(opened1)?.home).toBe(NEW_CITY);

  globalThis.localStorage?.setItem(`pol.pod.anchor:${me.did}`, "none");
  root.emit("pod/anchor", "");
  await vi.waitFor(async () => {
    expect((await keys.m.keys.load())?.homeCity).toBe("");
  });
  const code2 = await newLoginCode("https://city.test");
  const stop2 = identity().giver.start(code2.url);
  await vi.waitFor(() => expect(identity().giver.giving.getSnapshot().step).toBe("confirm"));
  await identity().giver.allow();
  stop2();
  await vi.waitFor(() => expect(handed).toHaveLength(2));
  const secondBytes = handed[1];
  if (!secondBytes) throw new Error("missing second handover payload");
  const opened2 = await unsealKey(code2, secondBytes);
  if (!opened2) throw new Error("failed to unseal second payload");
  expect(readKeyMessage(opened2)?.home).toBeUndefined();
});
