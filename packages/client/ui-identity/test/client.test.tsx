// @vitest-environment happy-dom

import { encodeHeld, type KeyringKv } from "@pol/contract/identity";
import { broadcastPodAccountChange, POD_ACCOUNT_CHANNEL } from "@pol/contract/pod";
import { type AuxWorkerResponse, openKeyringKv } from "@pol/device";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import {
  createGenesis,
  createVaultKeyring,
  decode,
  encode,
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
  recordCid,
  rotationKey,
  toMultikey,
  unsealKey,
} from "@pol/zu";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { opfsWorld, Page } from "../../../device/test/opfs-world.ts";
import * as client from "../src/client/index.ts";
import type { UiIdentityService } from "../src/index.ts";
import { keysHere } from "../src/keys.ts";
import { recoveryText } from "../src/recovery.ts";
import { activeAccount, readExplicitKeyringHint, readKeyringHint, type WebStorage } from "../src/start.ts";

const olds = vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  return { list: [] as { id: string }[] };
});
vi.mock("@pol/qr", () => ({ lens: () => () => {} }));

const CITY = "did:zu:citycitycitycitycity";

let root: Context | undefined;
afterEach(async () => {
  olds.list = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (root) {
    await root.fiber.dispose();
    root = undefined;
  }
  globalThis.localStorage?.removeItem("pol.keyring.did");
  document.body.replaceChildren();
});

function memStorage(initial: Record<string, string> = {}): WebStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

async function page(
  over: {
    upgrade?: boolean;
    keyring?: KeyringKv;
    onUpgradeKeep?: (fn: (h: unknown) => Promise<void>) => void;
    resolveOld?: (cityDid: string, old: { readonly id: string }) => Promise<unknown>;
  } = {},
) {
  root = new Context();
  if (over.keyring) {
    const kv = over.keyring;
    root.on("identity/keyring", () => kv);
  }
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root, { city: CITY, label: "测试城" });
  root.layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
  root.slots.register({ name: "main", key: "shell.home" }, ({ renderFactorySlot }) =>
    createElement("div", { id: "desk" }, "桌面", renderFactorySlot("identity.button", {})),
  );
  if (over.upgrade) {
    root.provide("upgrade");
    root.set("upgrade", {
      listOld: async () => olds.list,
      ...(over.resolveOld ? { resolveOld: over.resolveOld } : {}),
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
  const row = root.use(client, { directory: "https://directory.test", dev: false, host: "https://city.test" });
  await row;
  const activeRoot = root;
  const identity = (): UiIdentityService => activeRoot.uiIdentity;
  const go = (address: string) => activeRoot.layout.go(address);
  const at = () => activeRoot.layout.panelInfo.getSnapshot();
  const title = () => frame.box.querySelector(".v2bar h1")?.textContent;
  return { root: activeRoot, frame, row, identity, go, at, title, box: frame.box };
}

const held = (rotation = true) => ({
  did: "did:zu:bc57kuynij5us2z5llvflxqm",
  secret: randomSecretKey(),
  ...(rotation ? { rotation: { curve: "p256" as const, secret: randomRotationSecret("p256") } } : {}),
});

test("the identity row contributes home controls and removes them on unload", async () => {
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  const { root, row, go, box, at } = await page();
  const button = (name: string) => box.querySelector<HTMLButtonElement>(`#desk .${name}`);
  go("/");
  await vi.waitFor(() => expect(button("login-btn")?.textContent).toBe("登录"));
  button("login-btn")?.click();
  await vi.waitFor(() => expect(at().path).toBe("/receive"));
  go("/");
  await vi.waitFor(() => expect(button("signup-btn")?.textContent).toBe("注册"));
  button("signup-btn")?.click();
  await vi.waitFor(() => expect(at().path).toBe("/new"));
  go("/");
  await vi.waitFor(() => expect(button("login-btn")).not.toBeNull());
  await row.dispose();
  await vi.waitFor(() => expect(box.querySelector("#desk button")).toBeNull());
  expect(box.querySelector("#desk")).not.toBeNull();
  await root.use(client, { directory: "https://directory.test", dev: false, host: "https://city.test" });
  await vi.waitFor(() => expect(box.querySelectorAll("#desk button")).toHaveLength(2));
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
  expect(root?.slots.entriesOfSlot("main").some((e) => String(e.options.key).startsWith("shell.new"))).toBe(false);
  expect(root?.layout.pages().some((p) => p.key === "shell.receive")).toBe(false);
  expect(root?.slots.entriesOfSlot("shell.overlay").some((e) => String(e.options.id).startsWith("identity."))).toBe(false);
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
  root?.layout.page({ key: "test.event", exact: ["/event"], title: () => "活动" });
  root?.slots.register({ name: "main", key: "test.event" }, () => createElement("p", { id: "event" }, "活动"));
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
  if (!root) throw new Error("missing root");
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
    await root?.fiber.dispose();
    root = undefined;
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
    await root?.fiber.dispose();
    root = undefined;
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

test("poisoned 'empty' hint + degraded boot 1 keeps probing and recovers account on boot 2", async () => {
  const ernestDid = "did:zu:ernest";
  const kvMap = new Map<string, Uint8Array>([
    ["current", encode(ernestDid)],
    ["account:did:zu:ernest", encodeHeld({ did: ernestDid, secret: randomSecretKey(), saved: 100, used: 100 })],
  ]);

  let degraded = true;
  let kvReads = 0;
  const kv: KeyringKv & { degraded(): boolean } = {
    degraded: () => degraded,
    get: async (k) => {
      kvReads += 1;
      return degraded ? undefined : kvMap.get(k);
    },
    entries: async () => {
      kvReads += 1;
      return degraded ? [] : [...kvMap.entries()];
    },
    put: async () => {},
    delete: async () => {},
    close: () => {},
  };

  const prevStorage = Object.entries(globalThis.localStorage);
  globalThis.localStorage.clear();
  try {
    globalThis.localStorage.setItem("pol.keyring.hint", "empty");
    const boot1 = await activeAccount({ storage: globalThis.localStorage, kv });
    expect(boot1).toBeUndefined();
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("empty");

    degraded = false;
    kvReads = 0;

    const boot2 = await activeAccount({ storage: globalThis.localStorage, kv });
    expect({ boot2, kvReads, hint: globalThis.localStorage.getItem("pol.keyring.hint") }).toEqual({
      boot2: ernestDid,
      kvReads: 2,
      hint: "active",
    });
  } finally {
    globalThis.localStorage.clear();
    for (const [k, v] of prevStorage) globalThis.localStorage.setItem(k, v);
  }
});

test("watchPodAccountChanges reloads on cross-tab sign-out after in-SPA visitor upgrade and on cross-tab switch back to bootDid", async () => {
  const reloads = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  vi.stubGlobal("indexedDB", {});

  const kvMap1 = new Map<string, Uint8Array>();
  const kv1: KeyringKv = {
    get: async (k) => kvMap1.get(k),
    entries: async () => [...kvMap1.entries()],
    put: async (k, v) => void kvMap1.set(k, new Uint8Array(v)),
    delete: async (k) => void kvMap1.delete(k),
    close: () => {},
  };

  const ernestHeld = {
    did: "did:zu:ernest",
    secret: randomSecretKey(),
    rotation: { curve: "p256" as const, secret: randomRotationSecret("p256") },
    saved: 100,
  };
  try {
    olds.list = [{ id: "old-ernest" }];
    let upgradeKeep: ((h: unknown) => Promise<void>) | undefined;
    const visitor = await page({
      upgrade: true,
      keyring: kv1,
      onUpgradeKeep: (fn) => {
        upgradeKeep = fn;
      },
    });
    expect(visitor.identity().bootedDid()).toBeUndefined();

    await upgradeKeep?.(ernestHeld);
    expect(visitor.identity().person.person.getSnapshot()?.did).toBe(ernestHeld.did);

    broadcastPodAccountChange({ activeDid: null, purgedDid: ernestHeld.did });
    await vi.waitFor(() => expect(reloads).toHaveBeenCalledTimes(1));

    await root?.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();
    reloads.mockClear();
    globalThis.localStorage.removeItem("pol.keyring.hint");
    globalThis.localStorage.removeItem("pol.keyring.did");

    const alice = { did: "did:zu:alice", secret: randomSecretKey(), saved: 100, used: 100 };
    const bob = { did: "did:zu:bob", secret: randomSecretKey(), saved: 200, used: 200 };
    const kvMap2 = new Map<string, Uint8Array>([
      ["current", encode(alice.did)],
      [`account:${alice.did}`, encodeHeld(alice)],
    ]);
    const kv2: KeyringKv = {
      get: async (k) => kvMap2.get(k),
      entries: async () => [...kvMap2.entries()],
      put: async (k, v) => void kvMap2.set(k, new Uint8Array(v)),
      delete: async (k) => void kvMap2.delete(k),
      close: () => {},
    };

    const booted = await page({ keyring: kv2 });
    expect(booted.identity().bootedDid()).toBe(alice.did);
    await keysHere(kv2).save(bob);
    await booted.identity().person.readKeys();
    expect(booted.identity().person.person.getSnapshot()?.did).toBe(bob.did);

    broadcastPodAccountChange({ activeDid: alice.did });
    await vi.waitFor(() => expect(reloads).toHaveBeenCalledTimes(1));
  } finally {
    history.replaceState(null, "", "/");
    globalThis.localStorage.removeItem("pol.keyring.hint");
    globalThis.localStorage.removeItem(`pol.pod.anchor:${ernestHeld.did}`);
    globalThis.localStorage.removeItem("pol.pod.anchor:did:zu:alice");
  }
});

test("permanent Safari OPFS error ('too old for opfs-sahpool') redirects V0.2 device to /upgrade with 1 worker across 2 boots", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    let workerSpawns = 0;
    const base = world.auxEnv(new Page());
    const makePermFailKv = () =>
      openKeyringKv("auto", "pol-keys-perm", {
        opfs: {
          ...base,
          createWorker: () => {
            workerSpawns += 1;
            return {
              onmessage: null,
              onerror: null,
              postMessage() {
                queueMicrotask(() => {
                  this.onmessage?.(
                    new MessageEvent<AuxWorkerResponse>("message", {
                      data: {
                        kind: "init-error",
                        reason: "failed",
                        message: "Error: The local OPFS API is too old for opfs-sahpool",
                      },
                    }),
                  );
                });
              },
              terminate() {},
            };
          },
        },
      });

    const prevStorage = Object.entries(globalThis.localStorage);
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem("sibian-os:langs", '["zh-Hans"]');
    olds.list = [{ id: "old-ernest" }];
    history.replaceState(null, "", "/");

    try {
      const kv1 = makePermFailKv();
      await activeAccount({ storage: globalThis.localStorage, kv: kv1 });
      const boot1 = await page({ upgrade: true, keyring: kv1 });
      const pathAfterBoot1 = boot1.at().path;
      const hintAfterBoot1 = globalThis.localStorage.getItem("pol.keyring.hint");
      const degradedAfterBoot1 = kv1.degraded();
      await kv1.closeAsync();

      const kv2 = makePermFailKv();
      await activeAccount({ storage: globalThis.localStorage, kv: kv2 });
      await kv2.closeAsync();

      expect({
        degradedAfterBoot1,
        hintAfterBoot1,
        pathAfterBoot1,
        workerSpawnsAfterTwoBoots: workerSpawns,
      }).toEqual({
        degradedAfterBoot1: false,
        hintAfterBoot1: "none",
        pathAfterBoot1: "/upgrade",
        workerSpawnsAfterTwoBoots: 1,
      });
    } finally {
      globalThis.localStorage.clear();
      for (const [k, v] of prevStorage) globalThis.localStorage.setItem(k, v);
    }
  } finally {
    history.replaceState(null, "", "/");
    world.dispose();
  }
});

test("removing last V0.3 account while signed out and degraded writes reconcile hint so recovery boot clears OPFS", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const ernestDid = "did:zu:ernest";
    const ernestHeld = { did: ernestDid, secret: randomSecretKey(), saved: 100, used: 100 };

    const primary = openKeyringKv("auto", "pol-keys", { opfs: world.auxEnv(new Page()) });
    await primary.batch?.([[`account:${ernestDid}`, encodeHeld(ernestHeld)]], []);
    await primary.closeAsync();

    let releaseFrozen!: () => void;
    void world.locks.request(
      "pol-opfs-lock:pol-keys",
      {},
      () =>
        new Promise<void>((r) => {
          releaseFrozen = r;
        }),
    );
    await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-keys")).toBe(true));

    const prevStorage = Object.entries(globalThis.localStorage);
    globalThis.localStorage.clear();
    globalThis.localStorage.setItem("sibian-os:langs", '["zh-Hans"]');
    try {
      const degradedKv = openKeyringKv("auto", "pol-keys", {
        opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
      });

      globalThis.localStorage.setItem("pol.keyring.hint", "signed-out");
      const signedOut = await page({ keyring: degradedKv });
      await signedOut.identity().person.readKeys();
      await signedOut.identity().person.removeAccount(ernestDid, true);
      expect(signedOut.identity().person.accounts.getSnapshot()).toEqual([]);

      const hintAfterRemove = globalThis.localStorage.getItem("pol.keyring.hint");
      await root?.fiber.dispose();
      root = undefined;
      await degradedKv.closeAsync();
      releaseFrozen();
      await vi.waitFor(() => expect(world.locks.held("pol-opfs-lock:pol-keys")).toBe(false));

      const recoveredKv = openKeyringKv("auto", "pol-keys", { opfs: world.auxEnv(new Page()) });
      await activeAccount({ storage: globalThis.localStorage, kv: recoveredKv });
      const keysInRecoveredOpfs = (await recoveredKv.entries()).map(([k]) => k);
      const hintAfterRecover = globalThis.localStorage.getItem("pol.keyring.hint");
      await recoveredKv.closeAsync();

      expect({ hintAfterRemove, hintAfterRecover, keysInRecoveredOpfs }).toEqual({
        hintAfterRemove: "reconcile",
        hintAfterRecover: "none",
        keysInRecoveredOpfs: [],
      });
    } finally {
      globalThis.localStorage.clear();
      for (const [k, v] of prevStorage) globalThis.localStorage.setItem(k, v);
    }
  } finally {
    history.replaceState(null, "", "/");
    globalThis.localStorage.removeItem("pol.keyring.hint");
    world.dispose();
  }
});

test("pol.apps:device legacy visitor key does not prevent 0-OPFS-worker boot when pol.keyring.hint is 'none'", () => {
  const storage = memStorage({ "pol.keyring.hint": "none", "pol.apps:device": '{"apps":["health"]}' });
  expect({
    explicit: readExplicitKeyringHint(storage),
    hint: readKeyringHint(storage),
  }).toEqual({
    explicit: "empty",
    hint: "empty",
  });
});

test("stale OPFS leader unfreezing after degraded write reconciles idb_dirty instead of clobbering IDB", async () => {
  const world = await opfsWorld();
  vi.stubGlobal("indexedDB", world.idb);
  try {
    const dbName = "pol-keys-stale";
    const ernestDid = "did:zu:ernest";
    const bobDid = "did:zu:bob";
    const ernestHeld = { did: ernestDid, secret: randomSecretKey(), saved: 100, used: 100 };
    const bobHeld = { did: bobDid, secret: randomSecretKey(), saved: 200, used: 200 };

    const tab1Page = new Page();
    const tab1 = openKeyringKv("auto", dbName, { opfs: world.auxEnv(tab1Page) });
    await tab1.batch?.(
      [
        [`account:${ernestDid}`, encodeHeld(ernestHeld)],
        ["current", encode(ernestDid)],
      ],
      [],
    );

    tab1Page.hidden = true;
    const tab2 = openKeyringKv("auto", dbName, {
      opfs: { ...world.auxEnv(new Page()), startMs: 10_000, helloMs: 60 },
    });
    const seenByTab2 = await tab2.get("current");
    expect(seenByTab2 ? decode(seenByTab2) : undefined).toBe(ernestDid);
    expect(tab2.degraded()).toBe(true);

    await tab2.batch?.(
      [
        [`account:${bobDid}`, encodeHeld(bobHeld)],
        ["current", encode(bobDid)],
      ],
      [],
    );
    await tab2.closeAsync();

    tab1Page.hidden = false;
    await tab1.put(`account:${ernestDid}`, encodeHeld({ ...ernestHeld, used: 300 }));
    await tab1.closeAsync();

    const check = openKeyringKv("auto", dbName, { opfs: world.auxEnv(new Page()) });
    const cur = await check.get("current");
    await check.closeAsync();
    expect(cur ? decode(cur) : undefined).toBe(bobDid);
  } finally {
    world.dispose();
  }
});

test("cached active pol.keyring.did lets UiIdentityService boot synchronously without awaiting keyring I/O and reconciles sign-out", async () => {
  const reloads = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  vi.stubGlobal("indexedDB", {});
  const alice = { did: "did:zu:alice", secret: randomSecretKey(), saved: 100, used: 100 };
  const kvMap = new Map<string, Uint8Array>([
    ["current", encode(alice.did)],
    [`account:${alice.did}`, encodeHeld(alice)],
  ]);

  let releaseKv!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseKv = resolve;
  });
  const delayedKv: KeyringKv = {
    get: async (k) => {
      await gate;
      return kvMap.get(k);
    },
    entries: async () => {
      await gate;
      return [...kvMap.entries()];
    },
    put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
    delete: async (k) => void kvMap.delete(k),
    close: () => {},
  };

  try {
    globalThis.localStorage.setItem("pol.keyring.hint", "active");
    globalThis.localStorage.setItem("pol.keyring.did", alice.did);
    const fast = await page({ keyring: delayedKv });
    expect(fast.identity().bootedDid()).toBe(alice.did);
    expect(fast.identity().hydrating()).toBe(true);
    expect(fast.root.uiCity.city.getSnapshot().loaded).toBe(false);
    expect(fast.identity().person.person.getSnapshot()).toBeUndefined();

    fast.go("/");
    await vi.waitFor(() => expect(fast.box.querySelector("#desk .me-btn")).not.toBeNull());
    expect(fast.box.querySelector("#desk .login-btn")).toBeNull();
    expect(fast.box.querySelector("#desk .signup-btn")).toBeNull();

    fast.frame.open("test.hall");
    await vi.waitFor(() => expect(fast.box.querySelector("#hall .meta")?.textContent).toBe("加载中…"));
    expect(fast.box.querySelector("#hall")?.textContent).not.toContain("这台设备上还没有身份");

    releaseKv();
    await vi.waitFor(() => expect(fast.identity().person.person.getSnapshot()?.did).toBe(alice.did));
    expect(fast.identity().hydrating()).toBe(false);
    expect(fast.root.uiCity.city.getSnapshot().loaded).toBe(true);
    await vi.waitFor(() => expect(fast.box.querySelector("#hall .me-sec")).not.toBeNull());
    expect(reloads).not.toHaveBeenCalled();

    await fast.root.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();

    const signedOutMap = new Map<string, Uint8Array>([[`account:${alice.did}`, encodeHeld(alice)]]);
    const signedOutKv: KeyringKv = {
      get: async (k) => signedOutMap.get(k),
      entries: async () => [...signedOutMap.entries()],
      put: async () => {},
      delete: async () => {},
      close: () => {},
    };
    globalThis.localStorage.setItem("pol.keyring.hint", "active");
    globalThis.localStorage.setItem("pol.keyring.did", alice.did);
    const signedOutBoot = await page({ keyring: signedOutKv });
    await vi.waitFor(() => expect(reloads).toHaveBeenCalledTimes(1));
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("signed-out");
    expect(globalThis.localStorage.getItem("pol.keyring.did")).toBeNull();
    expect(globalThis.sessionStorage.getItem("pol:quiet-boot")).toBe("1");

    await signedOutBoot.root.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();
    reloads.mockClear();
    globalThis.sessionStorage.removeItem("pol:quiet-boot");

    const degradedEmptyKv: KeyringKv & { degraded(): boolean } = {
      degraded: () => true,
      get: async () => undefined,
      entries: async () => [],
      put: async () => {},
      delete: async () => {},
      close: () => {},
    };
    globalThis.localStorage.setItem("pol.keyring.hint", "active");
    globalThis.localStorage.setItem("pol.keyring.did", alice.did);
    const degradedBoot = await page({ keyring: degradedEmptyKv });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(degradedBoot.identity().bootedDid()).toBe(alice.did);
    expect(reloads).not.toHaveBeenCalled();
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    expect(globalThis.localStorage.getItem("pol.keyring.did")).toBe(alice.did);
  } finally {
    globalThis.localStorage.removeItem("pol.keyring.hint");
    globalThis.localStorage.removeItem("pol.keyring.did");
    globalThis.sessionStorage.removeItem("pol:quiet-boot");
  }
});

test("create, /receive/city (acceptKeyBytes), and recover all persist pod anchor, update keyring hint, and broadcast activeDid without reloading current tab", async () => {
  const reloads = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  vi.stubGlobal("indexedDB", {});
  const channel = new BroadcastChannel(POD_ACCOUNT_CHANNEL);
  const broadcasts: unknown[] = [];
  channel.addEventListener("message", (event) => broadcasts.push(event.data));

  const prevStorage = Object.entries(globalThis.localStorage);
  globalThis.localStorage.clear();
  globalThis.localStorage.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));

  try {
    const kvMap = new Map<string, Uint8Array>();
    const kv: KeyringKv = {
      get: async (k) => kvMap.get(k),
      entries: async () => [...kvMap.entries()],
      put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
      delete: async (k) => void kvMap.delete(k),
      close: () => {},
    };

    const otherSecret = randomSecretKey();
    const otherPerson = await createGenesis({
      rotation: rotationKey("p256", randomRotationSecret("p256")),
      zuKeys: [toMultikey(publicKeyOf(otherSecret))],
    });
    const recoverRotationSecret = randomRotationSecret("p256");
    const recoveredSecret = randomSecretKey();
    const recoveredGenesis = await createGenesis({
      rotation: rotationKey("p256", recoverRotationSecret),
      zuKeys: [toMultikey(publicKeyOf(recoveredSecret))],
    });
    const otherCityGenesis = await createGenesis({
      rotation: rotationKey("p256", randomRotationSecret("p256")),
      zuKeys: [toMultikey(publicKeyOf(randomSecretKey()))],
      services: { pol: { type: "city", endpoint: "https://other.test" } },
    });

    const auditLogs = new Map<string, unknown[]>([
      [
        otherPerson.did,
        [
          {
            did: otherPerson.did,
            operation: otherPerson.op,
            cid: operationCid(otherPerson.op),
            nullified: false,
            createdAt: "2026-11-29T00:00:00.000Z",
          },
        ],
      ],
      [
        recoveredGenesis.did,
        [
          {
            did: recoveredGenesis.did,
            operation: recoveredGenesis.op,
            cid: operationCid(recoveredGenesis.op),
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

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "https://city.test/.well-known/zu-recs" && init?.method === "POST") {
        const packet = decode(new Uint8Array(init.body as ArrayBuffer)) as { readonly recs?: readonly unknown[] };
        const header = packet.recs?.[0] as Parameters<typeof recordCid>[0];
        const cid = recordCid(header).toString();
        return new Response(encode({ stat: { [cid]: "ok" } }).slice(), { status: 200 });
      }
      if (url === "https://other.test/.well-known/zu-login") return new Response("https://other.test/login", { status: 200 });
      if (url === "https://other.test/.well-known/pol-city") {
        return new Response(JSON.stringify({ did: otherCityGenesis.did, name: "清迈城" }), { status: 200 });
      }
      if (init?.method === "POST" && url.startsWith("https://directory.test/")) {
        return new Response("", { status: 200 });
      }
      for (const [did, log] of auditLogs) {
        if (url === `https://directory.test/${did}/log/audit`) {
          return new Response(JSON.stringify(log), { status: 200 });
        }
      }
      return new Response("not found", { status: 404 });
    });

    const app = await page({ keyring: kv });
    if (!root) throw new Error("missing root");
    root.provide("store");
    root.set("store", { write: async () => {} } as never);

    expect(await app.identity().create.make("alice")).toBe("/new/key");
    const createdDid = app.identity().person.person.getSnapshot()?.did;
    expect(createdDid).toMatch(/^did:zu:/);
    expect(globalThis.localStorage.getItem(`pol.pod.anchor:${createdDid}`)).toBe(CITY);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    await vi.waitFor(() => expect(broadcasts).toContainEqual({ activeDid: createdDid }));
    expect(reloads).not.toHaveBeenCalled();

    broadcasts.length = 0;
    const popup = { closed: false, postMessage: () => {} };
    vi.stubGlobal("open", () => popup);
    app.go("/receive/city");
    await vi.waitFor(() => expect(app.box.textContent).toContain("从其他城邦登录"));
    const input = app.box.querySelector("input.id-field") as HTMLInputElement;
    input.value = "other.test";
    app.box.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(app.box.textContent).toContain("前往「清迈城」确认登录"));
    [...app.box.querySelectorAll("button")].find((b) => b.textContent === "打开登录窗口")?.click();
    window.dispatchEvent(new MessageEvent("message", { data: READY, origin: "https://other.test", source: popup as never }));
    window.dispatchEvent(
      new MessageEvent("message", {
        data: keyMessage(otherPerson.did, otherSecret, otherCityGenesis.did),
        origin: "https://other.test",
        source: popup as never,
      }),
    );
    await vi.waitFor(() => expect(app.identity().person.person.getSnapshot()?.did).toBe(otherPerson.did));
    expect(globalThis.localStorage.getItem(`pol.pod.anchor:${otherPerson.did}`)).toBe(otherCityGenesis.did);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    await vi.waitFor(() => expect(broadcasts).toContainEqual({ activeDid: otherPerson.did }));
    expect(reloads).not.toHaveBeenCalled();

    broadcasts.length = 0;
    globalThis.localStorage.removeItem("pol.keyring.hint");
    expect(
      await app.identity().recover.recover(recoveredGenesis.did, recoveryText({ curve: "p256", secret: recoverRotationSecret })),
    ).toBeUndefined();
    expect(app.identity().person.person.getSnapshot()?.did).toBe(recoveredGenesis.did);
    expect(globalThis.localStorage.getItem(`pol.pod.anchor:${recoveredGenesis.did}`)).toBe(CITY);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    await vi.waitFor(() => expect(broadcasts).toContainEqual({ activeDid: recoveredGenesis.did }));
    expect(reloads).not.toHaveBeenCalled();

    await root.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();
    broadcasts.length = 0;

    const booted = await page({ keyring: kv });
    expect(booted.identity().bootedDid()).toBe(recoveredGenesis.did);
    expect(await booted.identity().create.make("bob", undefined, true)).toBe("/new/key");
    const bobDid = booted.identity().person.person.getSnapshot()?.did;
    expect(bobDid).toMatch(/^did:zu:/);
    expect(bobDid).not.toBe(recoveredGenesis.did);
    expect(globalThis.localStorage.getItem(`pol.pod.anchor:${bobDid}`)).toBe(CITY);
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    await vi.waitFor(() => expect(broadcasts).toContainEqual({ activeDid: bobDid }));
    expect(reloads).not.toHaveBeenCalled();
  } finally {
    channel.close();
    globalThis.localStorage.clear();
    for (const [k, v] of prevStorage) globalThis.localStorage.setItem(k, v);
  }
});

test("already-upgraded V0.2 sibian-os-keys silently restores same-key identity or stays on / instead of popping up /upgrade", async () => {
  const reloads = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  vi.stubGlobal("indexedDB", {});
  const prevStorage = Object.entries(globalThis.localStorage);
  globalThis.localStorage.clear();
  try {
    const secret = randomSecretKey();
    const did = "did:zu:restored";
    olds.list = [{ id: "old-restored" }];

    const kvMap = new Map<string, Uint8Array>();
    const kv: KeyringKv = {
      get: async (k) => kvMap.get(k),
      entries: async () => [...kvMap.entries()],
      put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
      delete: async (k) => void kvMap.delete(k),
      close: () => {},
    };

    history.replaceState(null, "", "/");
    globalThis.localStorage.setItem("pol.keyring.hint", "active");
    globalThis.localStorage.setItem("pol.keyring.did", did);
    const sameKeyBoot = await page({
      upgrade: true,
      keyring: kv,
      resolveOld: async () => ({ state: "restore", did, secret }),
    });
    await vi.waitFor(() => expect(sameKeyBoot.identity().person.person.getSnapshot()?.did).toBe(did));
    expect(sameKeyBoot.at().path).toBe("/");
    expect(globalThis.localStorage.getItem("pol.keyring.hint")).toBe("active");
    expect(globalThis.localStorage.getItem("pol.keyring.did")).toBe(did);
    expect(reloads).not.toHaveBeenCalled();

    await sameKeyBoot.root.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();
    kvMap.clear();
    globalThis.localStorage.setItem("pol.keyring.hint", "none");
    globalThis.localStorage.removeItem("pol.keyring.did");

    const takenKv: KeyringKv = {
      get: async (k) => kvMap.get(k),
      entries: async () => [...kvMap.entries()],
      put: async (k, v) => void kvMap.set(k, new Uint8Array(v)),
      delete: async (k) => void kvMap.delete(k),
      close: () => {},
    };
    const takenBoot = await page({
      upgrade: true,
      keyring: takenKv,
      resolveOld: async () => ({ state: "upgraded", did: "did:zu:elsewhere" }),
    });
    await new Promise<void>((r) => setTimeout(r, 30));
    expect(takenBoot.at().path).toBe("/");
    expect(takenBoot.identity().person.person.getSnapshot()).toBeUndefined();

    await takenBoot.root.fiber.dispose();
    root = undefined;
    document.body.replaceChildren();
    globalThis.localStorage.setItem("pol.keyring.hint", "none");

    let online = false;
    const offlineThenUp = await page({
      upgrade: true,
      keyring: takenKv,
      resolveOld: async () => (online ? { state: "restore", did, secret } : { state: "unknown" }),
    });
    await new Promise<void>((r) => setTimeout(r, 30));
    expect(offlineThenUp.at().path).toBe("/");
    online = true;
    offlineThenUp.root.emit("link/state", "up", "down", "https://example.test");
    await vi.waitFor(() => expect(offlineThenUp.identity().person.person.getSnapshot()?.did).toBe(did));
    expect(offlineThenUp.at().path).toBe("/");
  } finally {
    history.replaceState(null, "", "/");
    globalThis.localStorage.clear();
    for (const [k, v] of prevStorage) globalThis.localStorage.setItem(k, v);
  }
});
