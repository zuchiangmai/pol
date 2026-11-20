// @vitest-environment happy-dom
//
// Each identity screen as the hand-drawn pages draw it now, under the made-up
// data in screens/data.ts, kept in screens/ before the pages are rewritten
// after DeepSeek Harness, so the rewrite can be held to the same pages. A
// screen is kept as its title and the page's body (the bar above it is the
// city's, ui-city's); a sheet or a card as itself. Numbers both devices
// compare are random here and kept as data.NUMBER.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { IdentityApi } from "@pol/app-kit/views/identity";
import type { Page } from "@pol/ui/dom-page";
import { keyMessage, loginRequest, newLoginCode, sealKey } from "@pol/zu";
import type { Context } from "cordis";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { h } from "../src/dom.ts";
import { keyFlow } from "../src/key-flow.ts";
import type { Held, Keys } from "../src/keys.ts";
import { givePanel, linkPanel, receivePanel } from "../src/link-pages.ts";
import { identityPages } from "../src/pages.ts";
import { saveCard } from "../src/save-card.ts";
import { identityApi } from "../src/settings-api.ts";
import * as data from "./screens/data.ts";

// 设置's 身份 as @pol/ui's view draws it now (that package has its own type settings, so it is loaded by its path).
const VIEW = new URL("../../../ui/src/views/identity/view.tsx", import.meta.url).pathname;
const { IdentitySection } = (await import(/* @vite-ignore */ VIEW)) as {
  IdentitySection: (props: Record<string, unknown>) => ReactNode;
};

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
/** The numbers both devices compare, which are random here. */
const numbered = (html: string): string => html.replace(/<p class="id-code">\d{3} \d{3}<\/p>/g, `<p class="id-code">${data.NUMBER}</p>`);
const flush = async (n = 20): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const press = (root: ParentNode, label: string): void => {
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`no button ${label}`);
  button.click();
};
const submit = (form: HTMLFormElement | null): void => {
  form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
};
const typeInto = (input: HTMLInputElement | null, value: string): void => {
  if (!input) throw new Error("no field");
  input.value = value;
  input.dispatchEvent(new Event("input"));
};

/** A page of the shell as kept: its title and its body. */
const pageOf = (title: string, ...children: (Node | string | false | undefined)[]): HTMLElement =>
  h("section", { class: "v2page" }, h("h1", {}, title), h("div", { class: "body" }, ...children));

function memoryKeys(start: Held | undefined): Keys {
  let held = start;
  return {
    load: async () => held,
    save: async (next) => {
      held = next;
    },
    forget: async () => {
      held = undefined;
    },
  };
}

interface Shape {
  readonly held?: Held;
  /** Who holds a name in the city; null when the city cannot be asked. */
  readonly find?: (name: string) => Promise<string | undefined | null>;
  readonly named?: boolean;
  readonly write?: () => Promise<void>;
  readonly upgrade?: boolean;
}

/** The identity pages on a stand-in for the row's context, drawing into a box in the body. */
async function pages(shape: Shape) {
  const keys = memoryKeys(shape.held);
  const person = identityApi({ ...keys, name: async () => (shape.named ? data.NAME : null), left: () => {} });
  await person.refresh();
  const services: Record<string, unknown> = {
    garden: {
      find: shape.find ?? (async () => undefined),
      mine: async () => ({ name: shape.named ? data.NAME : null }),
      forget: () => {},
    },
    store: { write: shape.write ?? (async () => {}) },
    keys: { load: () => {} },
    ui: { has: (name: string) => name === "upgrade" && shape.upgrade === true },
  };
  const ctx = { get: (name: string) => services[name] } as unknown as Context;
  const went: string[] = [];
  const layout = {
    go: (path: string) => void went.push(path),
    panelInfo: { getSnapshot: () => ({ from: undefined, search: "", hash: "" }) },
  };
  const city = {
    page: (title: string, _art: string, ...children: (Node | string | false | undefined)[]) => pageOf(title, ...children),
    label: () => data.CITY_NAME,
    shown: () => data.CITY_NAME,
    did: data.CITY,
  };
  const all = identityPages({
    ctx,
    layout: layout as never,
    city: city as never,
    config: { directory: "http://directory.test", dev: false, host: data.HOST },
    person,
    resolver: { isCurrentKey: async () => true } as never,
    keys,
  });
  const box = h("div", {});
  document.body.append(box);
  const page: Page = {
    live: true,
    show: (...children) => box.replaceChildren(...children.filter((c): c is Node => Boolean(c))),
    hold: () => {},
    again: () => {},
  };
  return { all, page, box, went, person };
}

const kept = (box: Element): string => lines(numbered(box.innerHTML));

// ---- 新建身份 (/new)

async function creating(shape: Shape, then?: (box: HTMLElement) => Promise<void>): Promise<string> {
  const { all, page, box } = await pages(shape);
  await all.create(page);
  if (then) await then(box);
  return kept(box);
}
const typed =
  (name: string) =>
  async (box: HTMLElement): Promise<void> => {
    typeInto(box.querySelector("input"), name);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await flush();
  };
const sent =
  (name: string) =>
  async (box: HTMLElement): Promise<void> => {
    await typed(name)(box);
    submit(box.querySelector("form"));
    await flush(60);
  };

// ---- 恢复密钥 (/new/key)

function keyScreens(): HTMLElement {
  const box = keyFlow({
    key: () => data.KEY,
    account: data.DID,
    confirm: async (text) => (text.trim() === "" ? "empty" : "no-match"),
    done: () => {},
  });
  const page = pageOf("恢复密钥", box);
  document.body.append(page);
  return page;
}

// ---- 扫码登录 (/receive/scan)

const FIXED_CODE = {
  url: data.CODE,
  roomUrl: `${data.HOST}/.well-known/zu-relay/${data.ROOM}`,
  privateKey: undefined as unknown as CryptoKey,
  publicKey: new Uint8Array(65),
};

async function scanning(
  wait: (code: Awaited<ReturnType<typeof newLoginCode>>) => Promise<Uint8Array | undefined>,
  options: { current?: string; real?: boolean; accept?: () => Promise<void>; after?: (box: HTMLElement) => void } = {},
): Promise<string> {
  const code = options.real ? await newLoginCode(data.HOST) : FIXED_CODE;
  const status = h("p", { class: "muted" });
  const panel = receivePanel({
    kit: async () => ({ qr: async () => '<svg data-qr=""></svg>' }),
    newCode: async () => code,
    wait: () => wait(code),
    accept: options.accept ?? (async () => {}),
    current: async () => options.current,
    city: data.CITY_NAME,
    now: () => Date.UTC(2026, 10, 18),
  });
  const page = pageOf("登录", panel.el, status);
  document.body.append(page);
  await flush(60);
  options.after?.(page);
  await flush(20);
  panel.stop();
  return kept(page.parentElement as HTMLElement);
}
const sealedFor = async (code: { url: string }, did = data.DID): Promise<Uint8Array> =>
  (await sealKey(code.url, keyMessage(did, data.SECRET))).sealed;

// ---- 连接新设备 (/give, /link)

const giveEnv = (post: () => Promise<void>, plain = false) => ({
  did: data.DID,
  secret: data.SECRET,
  post: async () => post(),
  name: async () => (plain ? undefined : data.NAME),
  cityOf: async (origin: string) => (plain ? undefined : origin === data.HOST ? data.CITY_NAME : undefined),
  done: () => {},
});

async function giving(
  hits: readonly string[],
  options: { post?: () => Promise<void>; plain?: boolean; after?: (box: HTMLElement) => void } = {},
): Promise<string> {
  let hit: (code: string) => void = () => {};
  const panel = givePanel({
    kit: async () => ({
      lens: (_box: HTMLElement, onHit: (code: string) => void) => {
        hit = onHit;
        return () => {};
      },
    }),
    ...giveEnv(options.post ?? (async () => {}), options.plain),
  });
  const page = pageOf("连接新设备", panel.el);
  document.body.append(page);
  await flush();
  for (const code of hits) {
    hit(code);
    await flush(60);
  }
  options.after?.(page);
  await flush(60);
  return kept(page.parentElement as HTMLElement);
}

async function linking(code: string, give: boolean, then?: (box: HTMLElement) => void): Promise<string> {
  const panel = linkPanel({
    code,
    give: give ? giveEnv(async () => {}) : undefined,
    city: data.CITY_NAME,
    appName: data.CITY_NAME,
  });
  const page = pageOf("连接新设备", panel.el);
  document.body.append(page);
  await flush(60);
  then?.(page);
  return kept(page.parentElement as HTMLElement);
}

// ---- 登录的弹出页 (/login)

async function login(shape: Shape, opener: boolean, ask: boolean): Promise<string> {
  const from = { postMessage: vi.fn() };
  vi.stubGlobal("opener", opener ? from : null);
  const { all, page, box } = await pages(shape);
  await all.loginPage(page);
  if (ask) {
    window.dispatchEvent(new MessageEvent("message", { data: loginRequest(), origin: data.OTHER_SITE, source: from as never }));
    await flush();
  }
  return kept(box);
}

// ---- 「我」的弹纸

async function meSheet(shape: Shape): Promise<string> {
  const { all } = await pages(shape);
  all.meSheet(data.DID);
  return lines((document.querySelector(".me-sheet-wrap") as HTMLElement).outerHTML);
}

// ---- 保存恢复密钥的卡片

function card(then?: (box: HTMLElement) => void): string {
  const box = saveCard(data.UNSAVED, async () => {}) as HTMLElement;
  document.body.append(box);
  then?.(box);
  return lines(box.outerHTML);
}

// ---- 设置里的「身份」

async function section(held: Held | undefined, sub: string, then?: (box: HTMLElement) => Promise<void> | void): Promise<string> {
  const keys = memoryKeys(held);
  const api: IdentityApi & { refresh(): Promise<void> } = identityApi({
    ...keys,
    name: async () => data.NAME,
    left: () => {},
  });
  await api.refresh();
  const box = h("div", {});
  document.body.append(box);
  const root = createRoot(box);
  const os = { go: () => {}, toast: () => {} } as never;
  await act(async () => root.render(<IdentitySection os={os} api={api} section="me" place="pane" sub={sub} home="/settings/hall" />));
  if (then) await act(async () => then(box));
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // 新建身份
  new: () => creating({}),
  "new-continue": () => creating({ held: data.UNSAVED }),
  "new-bad": () => creating({}, typed("A!")),
  "new-taken": () => creating({ find: async () => data.OTHER_DID }, typed(data.NAME)),
  "new-free": () => creating({}, typed(data.NAME)),
  "new-making": () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    return creating({}, sent(data.NAME));
  },
  "new-failed": () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError(data.WHY)));
    return creating({}, sent(data.NAME));
  },
  "new-refused": () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 200 }));
    return creating(
      {
        write: async () => Promise.reject(Object.assign(new Error("taken"), { word: "deny" })),
      },
      sent(data.NAME),
    );
  },
  // 恢复密钥
  "key-learn": async () => kept(keyScreens().parentElement as HTMLElement),
  "key-record": async () => {
    const page = keyScreens();
    press(page, "查看恢复密钥");
    return kept(page.parentElement as HTMLElement);
  },
  "key-copied": async () => {
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: async () => {} } });
    const page = keyScreens();
    press(page, "查看恢复密钥");
    press(page, "复制到剪贴板");
    await flush();
    return kept(page.parentElement as HTMLElement);
  },
  "key-check": async () => {
    const page = keyScreens();
    press(page, "查看恢复密钥");
    press(page, "下一步");
    return kept(page.parentElement as HTMLElement);
  },
  "key-check-empty": async () => {
    const page = keyScreens();
    press(page, "查看恢复密钥");
    press(page, "下一步");
    submit(page.querySelector("form"));
    await flush();
    return kept(page.parentElement as HTMLElement);
  },
  "key-check-wrong": async () => {
    const page = keyScreens();
    press(page, "查看恢复密钥");
    press(page, "下一步");
    (page.querySelector('input[type="password"]') as HTMLInputElement).value = "p256:wrong";
    submit(page.querySelector("form"));
    await flush();
    return kept(page.parentElement as HTMLElement);
  },
  // 登录
  receive: async () => {
    const { all, page, box } = await pages({ upgrade: true });
    await all.receive(page);
    return kept(box);
  },
  "receive-plain": async () => {
    const { all, page, box } = await pages({});
    await all.receive(page);
    return kept(box);
  },
  // 扫码登录
  scan: () => scanning(() => new Promise(() => {})),
  "scan-expired": () => scanning(async () => undefined),
  "scan-unreadable": () => scanning(async () => sealedFor(await newLoginCode(data.HOST)), { real: true }),
  "scan-compare": () => scanning(async (code) => sealedFor(code), { real: true, current: data.OTHER_DID }),
  "scan-compare-same": () => scanning(async (code) => sealedFor(code), { real: true, current: data.DID }),
  "scan-cancelled": () => scanning(async (code) => sealedFor(code), { real: true, after: (page) => press(page, "不一致") }),
  "scan-failed": () =>
    scanning(async (code) => sealedFor(code), {
      real: true,
      accept: async () => Promise.reject(new Error(data.WHY)),
      after: (page) => press(page, "一致，登录"),
    }),
  // 用恢复密钥登录
  recover: async () => {
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    return kept(box);
  },
  "recover-no-key": async () => {
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    submit(box.querySelector("form"));
    return kept(box);
  },
  "recover-bad-key": async () => {
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    (box.querySelector('input[type="password"]') as HTMLInputElement).value = "p256:wrong";
    submit(box.querySelector("form"));
    return kept(box);
  },
  "recover-no-account": async () => {
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    (box.querySelector('input[type="password"]') as HTMLInputElement).value = data.KEY;
    submit(box.querySelector("form"));
    return kept(box);
  },
  "recover-busy": async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    (box.querySelector('input[type="text"]') as HTMLInputElement).value = data.DID;
    (box.querySelector('input[type="password"]') as HTMLInputElement).value = data.KEY;
    submit(box.querySelector("form"));
    await flush();
    return kept(box);
  },
  "recover-failed": async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError(data.WHY)));
    const { all, page, box } = await pages({});
    await all.recoverPage(page);
    (box.querySelector('input[type="text"]') as HTMLInputElement).value = data.DID;
    (box.querySelector('input[type="password"]') as HTMLInputElement).value = data.KEY;
    submit(box.querySelector("form"));
    await flush();
    return kept(box);
  },
  // 连接新设备：取景框
  give: () => giving([]),
  "give-invalid": () => giving([`${data.HOST}/somewhere`]),
  "give-confirm": () => giving([data.CODE]),
  "give-confirm-plain": () => giving([data.CODE], { plain: true }),
  "give-sent": () => giving([data.CODE], { after: (page) => press(page, "允许") }),
  "give-used": () =>
    giving([data.CODE], {
      post: async () => Promise.reject(new Error("this code was used already")),
      after: (page) => press(page, "允许"),
    }),
  "give-failed": () => giving([data.CODE], { post: async () => Promise.reject(new Error(data.WHY)), after: (page) => press(page, "允许") }),
  // 连接新设备：手机相机打开的 /link
  "link-cut": () => linking(`${data.HOST}/.well-known/zu-relay/abc`, false),
  "link-none": () => linking(data.CODE, false),
  "link-confirm": () => linking(data.CODE, true),
  // 登录的弹出页
  "login-alone": () => login({ held: data.SAVED }, false, false),
  "login-none": () => login({}, true, false),
  "login-waiting": () => login({ held: data.SAVED }, true, false),
  "login-asked": () => login({ held: data.SAVED }, true, true),
  // 「我」的弹纸
  me: () => meSheet({ held: data.SAVED, named: true }),
  "me-unsaved": () => meSheet({ held: data.UNSAVED, named: true }),
  "me-unnamed": () => meSheet({ held: data.SAVED }),
  // 保存恢复密钥的卡片
  card: async () => card(),
  "card-shown": async () => card((box) => press(box, "显示")),
  "card-back": async () => card((box) => press(box, "我已保存")),
  "card-wrong": async () =>
    card((box) => {
      press(box, "我已保存");
      (box.querySelector('input[type="password"]') as HTMLInputElement).value = "abcdef";
      submit(box.querySelector("form"));
    }),
  // 设置里的「身份」
  section: () => section(data.UNSAVED, ""),
  "section-saved": () => section(data.SAVED, ""),
  "section-elsewhere": () => section(data.ELSEWHERE, ""),
  "section-none": () => section(undefined, ""),
  "section-numbers": () => section(data.SAVED, "", (box) => press(box, "身份号与公钥›")),
  "section-leaving": () => section(data.SAVED, "", (box) => press(box, "从本机退出…")),
  "section-refused": () => section(data.UNSAVED, "", (box) => press(box, "从本机退出…")),
  "section-key": () => section(data.UNSAVED, "key"),
  "section-key-shown": () => section(data.UNSAVED, "key", (box) => press(box, "显示恢复密钥")),
  "section-key-saved": () => section(data.SAVED, "key"),
  "section-key-elsewhere": () => section(data.ELSEWHERE, "key"),
  "section-check": () => section(data.UNSAVED, "key/check"),
  "section-check-wrong": () =>
    section(data.UNSAVED, "key/check", async (box) => {
      (box.querySelector('input[type="password"]') as HTMLInputElement).value = "p256:wrong";
      submit(box.querySelector("form"));
      await flush();
    }),
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`the identity screen ${name} is as kept`, async () => {
    expect(await draw()).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}
