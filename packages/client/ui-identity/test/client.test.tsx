// @vitest-environment happy-dom

import type { KeyringKv } from "@pol/contract/identity";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import {
  createGenesis,
  createVaultKeyring,
  encodeVaultKeyring,
  keyMessage,
  loginRequest,
  newLoginCode,
  operationCid,
  publicKeyOf,
  READY,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  readLoginRequest,
  rotationKey,
  toMultikey,
  unsealKey,
} from "@pol/zu";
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

async function page(over: { upgrade?: boolean; keyring?: KeyringKv; onUpgradeKeep?: (fn: (h: unknown) => Promise<void>) => void } = {}) {
  root = new Context();
  if (over.keyring) {
    const kv = over.keyring;
    root.on("identity/keyring", () => kv);
  }
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: CITY, label: "测试城" });
  await root.plugin(UiService);
  root.layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
  root.slots.register({ name: "main", key: "shell.home" }, () => createElement("div", { id: "desk" }, "桌面"));
  if (over.upgrade) {
    root.provide("upgrade");
    root.set("upgrade", {
      listOld: async () => olds.list,
      model: (side: { keep: (h: unknown) => Promise<void> }) => {
        over.onUpgradeKeep?.(side.keep);
        return undefined;
      },
    } as never);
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
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const { go, title, box, row } = await page();
  for (const [address, name] of [
    ["/new", "注册"],
    ["/receive", "登录"],
    ["/receive/scan", "登录"],
    ["/receive/city", "登录"],
    ["/recover", "登录"],
    ["/link?room=abc", "连接新设备"],
    ["/login", "登录"],
  ] as const) {
    go(address);
    await vi.waitFor(() => expect(title()).toBe(name));
  }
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
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet")?.contains(document.activeElement)).toBe(true));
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
  await vi.waitFor(() => expect(box.textContent).toContain("有旧版的恢复密钥？"));
  expect(box.textContent).toContain("升级旧版身份");
  await vi.waitFor(() => expect(box.querySelectorAll(".jr-choice")).toHaveLength(3));
  const choices = [...box.querySelectorAll(".jr-choice b")].map((b) => b.textContent);
  expect(choices).toEqual(["扫码登录 · 要联网", "其他城邦登录 · 要联网", "恢复密钥登录"]);
  go("/receive/ways");
  await vi.waitFor(() => expect(at().path).toBe("/receive"));
  go("/");
  await vi.waitFor(() => expect(at().path).toBe("/upgrade"));
  const move = at().move;
  expect(identity().toUpgrade()).toBe(false);
  expect(at().move).toBe(move);
  go("/");
  await vi.waitFor(() => expect(box.querySelector("#desk")).not.toBeNull());
  expect(at().path).toBe("/");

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

test("the login page: alone says who opens it; refuses unverified external origins; gives full identity and VaultKeyring to a PLC-verified Pol city", async () => {
  const otherCityGenesis = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [toMultikey(publicKeyOf(randomSecretKey()))],
    services: { pol: { type: "city", endpoint: "https://other.test" } },
  });
  const otherCityLog = [
    {
      did: otherCityGenesis.did,
      operation: otherCityGenesis.op,
      cid: operationCid(otherCityGenesis.op),
      nullified: false,
      createdAt: "2026-11-29T00:00:00.000Z",
    },
  ];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://other.test/.well-known/pol-city") {
      return new Response(JSON.stringify({ did: otherCityGenesis.did, name: "清迈城" }), { status: 200 });
    }
    if (url === `https://directory.test/${otherCityGenesis.did}/log/audit`) {
      return new Response(JSON.stringify(otherCityLog), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  });

  const { go, identity, box } = await page();
  go("/login");
  await vi.waitFor(() => expect(box.textContent).toContain("这一页由要登录的网站打开。"));

  const vaultBytes = encodeVaultKeyring(createVaultKeyring(new Uint8Array(32).fill(9)));
  const me = { ...held(false), homeCity: CITY, vault: vaultBytes };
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
  window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: "https://evil.test", source: opener as never }));
  await vi.waitFor(() => expect(box.textContent).toContain("https://evil.test 未在目录登记为合法城邦，已拒绝登录请求。"));
  expect([...box.querySelectorAll(".body button")].map((b) => b.textContent)).toEqual(["关闭"]);

  said.length = 0;
  go("/receive");
  go("/login");
  await vi.waitFor(() => expect(said).toEqual([{ data: READY, origin: "*" }]));
  expect(box.textContent).toContain("等待请求…");
  window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: "https://other.test", source: window as never }));
  window.dispatchEvent(
    new MessageEvent("message", { data: keyMessage(me.did, me.secret), origin: "https://other.test", source: opener as never }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(box.textContent).toContain("等待请求…");
  window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: "https://other.test", source: opener as never }));
  await vi.waitFor(() => expect(box.textContent).toContain("登录「清迈城」？"));
  [...box.querySelectorAll("button")].find((b) => b.textContent === "同意登录")?.click();
  await vi.waitFor(() => expect(said).toHaveLength(2));
  expect(said[1]?.origin).toBe("https://other.test");
  const handed = readKeyMessage(said[1]?.data as Uint8Array);
  expect(handed?.did).toBe(me.did);
  expect(handed?.home).toBe(CITY);
  expect(handed?.vault).toEqual(vaultBytes);
  expect(close).toHaveBeenCalledTimes(1);
});

test("/receive/city verifies the other Pol city in PLC, opens its popup, exchanges READY and KeyMessage, and unlocks identity + VaultKeyring", async () => {
  const personSecret = randomSecretKey();
  const personGenesis = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [toMultikey(publicKeyOf(personSecret))],
  });
  const otherCityGenesis = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [toMultikey(publicKeyOf(randomSecretKey()))],
    services: { pol: { type: "city", endpoint: "https://other.test" } },
  });
  const logs = new Map([
    [
      personGenesis.did,
      [
        {
          did: personGenesis.did,
          operation: personGenesis.op,
          cid: operationCid(personGenesis.op),
          nullified: false,
          createdAt: "2026-11-29T00:00:00.000Z",
        },
      ],
    ],
    [
      otherCityGenesis.did,
      [
        {
          did: otherCityGenesis.did,
          operation: otherCityGenesis.op,
          cid: operationCid(otherCityGenesis.op),
          nullified: false,
          createdAt: "2026-11-29T00:00:00.000Z",
        },
      ],
    ],
  ]);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "https://other.test/.well-known/zu-login") return new Response("https://other.test/login", { status: 200 });
    if (url === "https://other.test/.well-known/pol-city") {
      return new Response(JSON.stringify({ did: otherCityGenesis.did, name: "清迈城" }), { status: 200 });
    }
    for (const [did, auditLog] of logs) {
      if (url === `https://directory.test/${did}/log/audit`) {
        return new Response(JSON.stringify(auditLog), { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  });

  const popupOut: { data: unknown; origin: string }[] = [];
  const popup = {
    closed: false,
    postMessage: (data: unknown, origin: string) => void popupOut.push({ data, origin }),
  };
  const opened: string[] = [];
  vi.stubGlobal("open", (url: string) => {
    opened.push(url);
    return popup;
  });

  const { go, identity, box } = await page();
  go("/receive/city");
  await vi.waitFor(() => expect(box.textContent).toContain("从其他城邦登录"));
  const input = box.querySelector("input.id-field") as HTMLInputElement;
  input.value = "other.test";
  box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

  await vi.waitFor(() => expect(box.textContent).toContain("前往「清迈城」确认登录"));
  [...box.querySelectorAll("button")].find((b) => b.textContent === "打开登录窗口")?.click();
  expect(opened).toEqual(["https://other.test/login"]);

  window.dispatchEvent(new MessageEvent("message", { data: READY, origin: "https://other.test", source: popup as never }));
  expect(popupOut).toHaveLength(1);
  expect(popupOut[0]?.origin).toBe("https://other.test");
  expect(readLoginRequest(popupOut[0]?.data as Uint8Array)).toEqual({ $type: "login", v: 1 });

  const vaultBytes = encodeVaultKeyring(createVaultKeyring(new Uint8Array(32).fill(4)));
  window.dispatchEvent(
    new MessageEvent("message", {
      data: keyMessage(personGenesis.did, personSecret, otherCityGenesis.did, vaultBytes),
      origin: "https://other.test",
      source: popup as never,
    }),
  );

  await vi.waitFor(() => expect(box.textContent).toContain("已同步私人加密数据"));
  const loaded = await identity().load();
  expect(loaded?.did).toBe(personGenesis.did);
  expect(loaded?.homeCity).toBe(otherCityGenesis.did);
  expect(loaded?.vault).toEqual(vaultBytes);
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
    keys.m.bootDid = "did:zu:earlieraccount0000000000";
    await keys.m.keys.save({ ...held(true), handle: "ada.city.test", name: "阿达" });
    await identity().person.readKeys();

    go("/");
    const moveBefore = at().move;
    go("/new");
    await vi.waitFor(() => expect(`${at().path}${at().search}`).toBe("/new/key?join=1"));
    expect(at().move).toBe(moveBefore + 1);
    expect(reload).not.toHaveBeenCalled();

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

  expect(identity().giveCode(code.url)).toBe(true);
  await vi.waitFor(() => {
    expect(at().path).toBe("/give");
    expect(box.textContent).toContain("这台设备还没有登录");
  });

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

test("signed-out devices with V0.2 sibian-os-keys stay on the desktop instead of mis-redirecting to /upgrade", async () => {
  const kvMap = new Map<string, Uint8Array>();
  const slowKv: KeyringKv = {
    get: async (k) => {
      await new Promise<void>((r) => setTimeout(r, 20));
      return kvMap.get(k);
    },
    entries: async () => {
      await new Promise<void>((r) => setTimeout(r, 20));
      return [...kvMap.entries()];
    },
    put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
    delete: async (k) => void kvMap.delete(k),
    close: () => {},
  };

  const me = { ...held(true), saved: 100 };
  try {
    olds.list = [{ id: "old-ernest" }];
    const first = await page({ upgrade: true, keyring: slowKv });
    const internalKeys = first.identity() as unknown as { m: { keys: { save(h: unknown): Promise<void> } } };
    await internalKeys.m.keys.save(me);
    await first.identity().person.refresh();
    await first.identity().person.signOut();
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("signed-out");
    await root.fiber.dispose();
    document.body.replaceChildren();

    const signedOutBoot = await page({ upgrade: true, keyring: slowKv });
    expect(signedOutBoot.at().path).toBe("/");
    expect(signedOutBoot.box.querySelector("#desk")).not.toBeNull();
    signedOutBoot.go("/receive");
    await vi.waitFor(() => expect(signedOutBoot.at().path).toBe("/receive"));
    signedOutBoot.go("/");
    await new Promise<void>((r) => setTimeout(r, 40));
    expect(signedOutBoot.at().path).toBe("/");
  } finally {
    globalThis.localStorage.removeItem("pol.keyring.hint");
    globalThis.localStorage.removeItem(`pol.pod.anchor:${me.did}`);
  }
});

test("upgrade keep persists pod anchor and poisoned empty hint self-heals on boot without showing /upgrade", async () => {
  const kvMap = new Map<string, Uint8Array>();
  const sharedKv: KeyringKv = {
    get: async (k) => kvMap.get(k),
    entries: async () => [...kvMap.entries()],
    put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
    delete: async (k) => void kvMap.delete(k),
    close: () => {},
  };

  const me = { ...held(true), saved: 100 };
  try {
    olds.list = [{ id: "old-ernest" }];
    let upgradeKeep: ((h: unknown) => Promise<void>) | undefined;
    await page({
      upgrade: true,
      keyring: sharedKv,
      onUpgradeKeep: (fn) => {
        upgradeKeep = fn;
      },
    });
    expect(upgradeKeep).toBeDefined();
    await upgradeKeep?.(me);
    expect(globalThis.localStorage.getItem(`pol.pod.anchor:${me.did}`)).toBe(CITY);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    await root.fiber.dispose();
    document.body.replaceChildren();

    history.replaceState(null, "", "/");
    globalThis.localStorage.setItem("pol.keyring.hint", "empty");
    const poisonedBoot = await page({ upgrade: true, keyring: sharedKv });
    expect(poisonedBoot.at().path).toBe("/");
    expect(poisonedBoot.identity().person.person.getSnapshot()?.did).toBe(me.did);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
  } finally {
    history.replaceState(null, "", "/");
    globalThis.localStorage.removeItem("pol.keyring.hint");
    globalThis.localStorage.removeItem(`pol.pod.anchor:${me.did}`);
  }
});

test("signed-out home boot skips reading KeyringKv on / until navigating to an identity page like /receive", async () => {
  let kvReads = 0;
  const countedKv: KeyringKv = {
    get: async () => {
      kvReads += 1;
      return undefined;
    },
    entries: async () => {
      kvReads += 1;
      return [];
    },
    put: async () => {},
    delete: async () => {},
    close: () => {},
  };
  try {
    history.replaceState(null, "", "/");
    globalThis.localStorage.setItem("pol.keyring.hint", "signed-out");
    const visitor = await page({ keyring: countedKv });
    expect(visitor.at().path).toBe("/");
    expect(visitor.identity().canSkipBootKeyRead()).toBe(true);
    expect(kvReads).toBe(0);

    visitor.go("/receive");
    await vi.waitFor(() => expect(kvReads).toBeGreaterThan(0));
  } finally {
    history.replaceState(null, "", "/");
    globalThis.localStorage.removeItem("pol.keyring.hint");
  }
});
