// The identity pages, moved as they were out of apps/web main.ts (P1b) and
// drawn by hand until P2 rewrites them as components: 新建身份 (with the
// recovery key after it), 登录 (with a device that holds the identity, or the
// recovery key), 连接新设备 from either side, the login page another origin
// opens, the welcome under the desktop, and the sheet under the avatar. Each
// is given its box through the shell's transitional component
// (@pol/ui/dom-page: `page.show`, `page.hold`), where main.ts had `show(token)`.

import { SITE_NAME } from "@pol/app-kit/views/garden";
import { identityOf, type RecordClient } from "@pol/device";
import type { UiService } from "@pol/ui";
import type { Page } from "@pol/ui/dom-page";
import { domain } from "@pol/ui/words";
import type { UiCityService } from "@pol/ui-city";
import { sigilOf, sprite } from "@pol/ui-city/chrome";
import type { LayoutService } from "@pol/ui-layout";
import { listOld } from "@pol/upgrade/device";
import {
  type AuditEntry,
  authorize,
  createGenesis,
  type DidResolver,
  keyBelongs,
  keyMessage,
  newLoginCode,
  postSealed,
  publicKeyOf,
  READY,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  readLoginRequest,
  resolveHandle,
  rotationKey,
  secretKeySigner,
  submitOperation,
  toMultikey,
  waitForSealed,
} from "@pol/zu";
import type { Context } from "cordis";
import { h } from "./dom.ts";
import { keyFlow } from "./key-flow.ts";
import type { Held, Keys } from "./keys.ts";
import { loadKit } from "./kit.ts";
import { type GiveEnv, givePanel, linkPanel, receivePanel } from "./link-pages.ts";
import { recoverForm } from "./recover-page.ts";
import { saveCard } from "./save-card.ts";
import type { identityApi } from "./settings-api.ts";

const tShell = domain("pol-shell");
const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tIdentity = domain("identity");
const tHall = domain("hall");
const tKiln = domain("kiln");

/** 新建身份 takes the person's name in the city (garden/name), a type its row is granted alone (packages/bundle-page). */
export const NAME_TYPE = "garden/name";

/** Where the page's identity side reaches. */
export interface IdentityConfig {
  /** The did:zu directory. */
  readonly directory: string;
  /** Plain HTTP and did:web:localhost are allowed in development. */
  readonly dev: boolean;
  /** The page's own host: its own origin, whose /.well-known/ is the host's. */
  readonly host: string;
}

/** What the identity pages are given (index.ts). */
export interface IdentityEnv {
  /** The identity row's own context: it is granted the person's name (NAME_TYPE) and nothing else. */
  readonly ctx: Context;
  readonly layout: LayoutService;
  readonly city: UiCityService;
  readonly config: IdentityConfig;
  readonly person: ReturnType<typeof identityApi>;
  readonly resolver: DidResolver;
  /** Where the keys are kept (keys.ts). */
  readonly keys: Keys;
}

/** The pages, by their key in `main`. */
export interface IdentityPages {
  readonly create: (page: Page) => Promise<void>;
  readonly keyPage: (page: Page) => Promise<void>;
  readonly receive: (page: Page) => Promise<void>;
  readonly receiveScan: (page: Page) => Promise<void>;
  readonly recoverPage: (page: Page) => Promise<void>;
  readonly give: (page: Page) => Promise<void>;
  readonly linkPage: (page: Page) => Promise<void>;
  readonly loginPage: (page: Page) => Promise<void>;
  /** The welcome under the desktop with the ways in; undefined when the person was taken to the upgrade's page instead. */
  readonly welcome: () => Promise<HTMLElement | undefined>;
  /** The sheet under the avatar. */
  readonly meSheet: (did: string) => void;
  /** The card at the bottom of the desktop until the recovery key is saved; `done` once it is. */
  readonly saveRemind: (held: Held, done: () => void) => HTMLElement | undefined;
}

export function identityPages(env: IdentityEnv): IdentityPages {
  const { ctx, layout, city, config, person, resolver } = env;
  const { load, save } = env.keys;
  const { directory: DIRECTORY, dev: DEV, host: HOST } = config;
  const go = (path: string): void => layout.go(path);
  const at = () => layout.panelInfo.getSnapshot();
  const v2page = (title: string, art: "seal" | "tholos", ...children: (Node | string | false | undefined | null)[]): HTMLElement =>
    city.page(title, art, ...children.map((c) => c ?? undefined));
  const nameStore = (): RecordClient | undefined => ctx.get("store") as RecordClient | undefined;
  const ui = (): UiService | undefined => ctx.get("ui") as UiService | undefined;

  /** In development, handles under .localhost are served by the page's own server, on its port. */
  function handleOrigin(handle: string): string {
    return DEV && handle.endsWith(".localhost") ? `http://${handle}:${location.port}` : `https://${handle}`;
  }
  const handleFetch: typeof fetch = (input, init) => {
    const url = String(input).replace(/^https?:\/\/([^/]+\.localhost)\//, (_m, host: string) => `${handleOrigin(host)}/`);
    return fetch(url, init);
  };

  /**
   * V0.2's sheet under the avatar (its city.me): the person, a word when the recovery key is not saved, 设置, and
   * 连接新设备 — the viewfinder (/give), for a home-screen app whose phone camera opens a browser that does not hold the
   * identity; called as 设置 → 身份 calls it.
   * This row is the desktop's only way to 设置: it has no tile, as V0.2's hall had none (its manifest's `desktop: false`).
   */
  function meSheet(did: string): void {
    const wrap = h("div", { class: "me-sheet-wrap" });
    const close = (): void => {
      wrap.remove();
      removeEventListener("keydown", onKey);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") close();
    };
    const row = (icon: string, label: string, href: string): HTMLElement =>
      h("a", { class: "me-sheet-row", href, onclick: close }, sprite(icon), h("span", {}, label), h("i", {}, "›"));
    const name = person.me()?.name;
    const panel = h(
      "section",
      { class: "me-sheet" },
      h("i", { class: "grab" }),
      h(
        "a",
        { class: "me-sheet-card", href: "/settings/hall/me", onclick: close },
        sigilOf(did, 56),
        // No name yet: the last six of the DID, as @pol/ui's shortName says it (zumind 0156).
        h("span", {}, h("b", {}, name ?? `…${did.slice(-6)}`), h("span", {}, tId("找回方式、设备"))),
        h("i", {}, "›"),
      ),
      person.recovery() === "unsaved" &&
        h(
          "div",
          { class: "me-sheet-save" },
          h("b", {}, tId("恢复密钥还没保存")),
          h("p", {}, tId("设备丢失后，没有它就找不回身份。")),
          h("a", { class: "btn primary", href: "/settings/hall/me/key", onclick: close }, tId("保存恢复密钥")),
        ),
      h("div", { class: "me-sheet-rows" }, row("i-gear", tKiln("设置"), "/settings"), row("i-scan", tId("连接新设备"), "/give")),
    );
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", tHall("身份"));
    wrap.onclick = (e) => {
      if (e.target === wrap) close();
    };
    wrap.append(panel);
    document.body.append(wrap);
    addEventListener("keydown", onKey);
  }

  /** V0.2's card at the bottom of the desktop until the recovery key is saved (save-card.ts). */
  function saveRemind(held: Held, done: () => void): HTMLElement | undefined {
    return saveCard(held, async () => {
      const { rotation: _r, ...rest } = held;
      await save({ ...rest, saved: Date.now() });
      await person.refresh();
      done();
    });
  }

  /** No identity on this device: under the desktop, V0.2's welcome with the ways in. */
  async function welcome(): Promise<HTMLElement | undefined> {
    // Identities V0.2 left on this origin continue as the same people: the upgrade's own page (packages/upgrade
    // src/client) stands in the welcome's place. The address becomes its address, with no entry of its own, so going
    // back leaves it; someone who came back from that page gets the welcome below, with the other ways in. With the
    // upgrade row unloaded there is no such page, and the welcome below is all there is.
    const olds = await listOld().catch(() => []);
    if (olds.length > 0 && ui()?.has("upgrade") && at().from !== "/upgrade") {
      layout.go("/upgrade", { replace: true });
      return undefined;
    }
    return h(
      "div",
      { class: "welcome" },
      h(
        "div",
        { class: "inner" },
        h("div", { class: "mark" }, sprite("p-seal")),
        h("h2", {}, tShell("欢迎来到本城")),
        h("p", { class: "w-l" }, tShell("这台设备上还没有身份。")),
        h(
          "div",
          { class: "acts" },
          h("button", { class: "btn primary", onclick: () => go("/new") }, tKernel("新建身份")),
          h("button", { class: "btn", onclick: () => go("/receive") }, tKernel("登录")),
        ),
      ),
    );
  }

  /** What the host said of a name the person asked for, in words that say what to do. */
  const nameRefused = (err: unknown): string => {
    const word = (err as { word?: unknown } | null)?.word;
    if (word === "deny") return tId("这个句柄已被使用，请换一个。");
    if (word === "bad") return tId("这个句柄不能使用，请换一个。");
    return tId("没有取到句柄：{why}", { why: err instanceof Error ? err.message : String(err) });
  };

  /**
   * Waits until the city says the name is this person's. A new identity's records can be queued before its link to the
   * city is up, and then `write` returns before the host has its word; a name someone else took first is refused there.
   * Gives up waiting after a few seconds: the record is on its way, and the name shows once it arrives.
   */
  async function nameHeld(name: string, did: string): Promise<void> {
    const garden = ctx.get("garden");
    if (!garden) return;
    for (let i = 0; i < 12; i++) {
      const holder = await garden.find(name).catch(() => undefined);
      if (holder === did) break;
      if (holder !== undefined) throw Object.assign(new Error(tId("这个句柄已被使用，请换一个。")), { word: "deny" });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    // What garden read of this person while the name was on its way is from before.
    garden.forget(did);
  }

  /**
   * 新建身份: a handle, then the identity. The handle is the person's name in this city (garden/name, which anyone may
   * take, zumind 0161), so the identity is readable from its first moment; then the recovery key is saved (/key).
   * A device that already holds an identity with no name, left here part-way, only takes the name.
   */
  async function create(page: Page): Promise<void> {
    const held = await load();
    const named = held
      ? await ctx
          .get("garden")
          ?.mine()
          .catch(() => undefined)
      : undefined;
    if (held && named?.name) return go(person.recovery() === "unsaved" ? "/new/key" : "/");
    const input = h("input", {
      id: "new-handle",
      type: "text",
      name: "username",
      autocomplete: "username",
      autocapitalize: "off",
      spellcheck: false,
      placeholder: tId("例如 lin"),
    });
    input.setAttribute("aria-label", tId("句柄"));
    const hint = tId("别人可以用句柄找到你。");
    const say = h("p", { class: "muted" }, hint);
    say.setAttribute("aria-live", "polite");
    const button = h("button", { class: "btn primary net", type: "submit", disabled: true }, held ? tId("继续") : tIdentity("新建"));
    const free = new Set<string>();
    let asked = 0;
    let typing: ReturnType<typeof setTimeout> | undefined;
    const wanted = (): string => input.value.trim().toLowerCase();
    // Whether the name is free is the city's to say; while it cannot be asked, the host decides when it is taken.
    input.oninput = () => {
      clearTimeout(typing);
      const n = ++asked;
      const name = wanted();
      button.disabled = true;
      say.className = "muted";
      if (name !== "" && !SITE_NAME.test(name)) {
        say.textContent = tId("2 到 32 位：小写字母、数字、-");
        return;
      }
      say.textContent = hint;
      if (name === "") return;
      typing = setTimeout(async () => {
        const holder = await ctx
          .get("garden")
          ?.find(name)
          .catch(() => null);
        if (n !== asked) return;
        if (holder === null) return; // the city cannot be asked: the button says 要联网
        if (holder !== undefined && holder !== held?.did) {
          say.textContent = tId("这个句柄已被使用，请换一个。");
          return;
        }
        free.add(name);
        say.textContent = tId("可以使用");
        say.className = "id-ok";
        button.disabled = false;
      }, 350);
    };
    const form = h(
      "form",
      { class: "id-stack" },
      h("label", { htmlFor: "new-handle" }, tId("句柄")),
      h("div", { class: "id-name-field" }, h("span", {}, "@"), input),
      say,
      button,
    );
    form.onsubmit = async (e: Event) => {
      e.preventDefault();
      const name = wanted();
      if (!free.has(name)) return;
      button.disabled = true;
      input.disabled = true;
      say.className = "muted";
      say.textContent = tId("正在建立…");
      try {
        let me = await load();
        if (!me) {
          const secret = randomSecretKey();
          const rotationSecret = randomRotationSecret("p256");
          const devHandle = `${name}.localhost`;
          const { did, op } = await createGenesis({
            rotation: rotationKey("p256", rotationSecret),
            zuKeys: [toMultikey(publicKeyOf(secret))],
            handles: DEV ? [devHandle] : [],
          });
          await submitOperation(DIRECTORY, did, op);
          if (DEV) {
            // development only: the dev host lets a DID take a .localhost handle on its word
            const url = `${HOST}/.well-known/dev-handle`;
            await fetch(url, {
              method: "POST",
              body: devHandle,
              headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
            });
          }
          me = { did, secret, rotation: { curve: "p256", secret: rotationSecret } };
          await save(me);
          ctx.get("keys")?.load(identityOf(did, secret));
          await person.refresh();
        }
        const store = nameStore();
        if (!store) throw new Error(tId("无法取句柄"));
        // The host's word is waited for: a name someone else took first is refused here, not later.
        await store.write({ type: NAME_TYPE, key: name, to: city.did, body: {}, confirmed: true });
        await nameHeld(name, me.did);
        await person.refresh();
        go(person.recovery() === "unsaved" ? "/new/key" : "/");
      } catch (err) {
        const made = (await load()) !== undefined;
        say.className = "id-warn";
        say.textContent = made ? nameRefused(err) : tId("没有建成：{why}", { why: (err as Error).message });
        button.textContent = made ? tId("继续") : tIdentity("新建");
        input.disabled = false;
        free.delete(name);
        input.focus();
      }
    };
    page.show(v2page(tKernel("新建身份"), "seal", form));
  }

  /** /new/key: 保存恢复密钥 in three screens (key-flow.ts); nothing to do once it is saved or held elsewhere. */
  async function keyPage(page: Page): Promise<void> {
    await person.refresh();
    const held = await load();
    // Opened by the upgrade's page for a did:zu made there: back to it afterwards, where the rest of the upgrade is.
    const after = at().from === "/upgrade" ? "/upgrade" : "/";
    if (!held || person.recovery() !== "unsaved") return go(after);
    page.show(
      v2page(
        tKernel("恢复密钥"),
        "seal",
        keyFlow({
          key: () => person.recoveryKey(),
          // The password manager files the key under the DID, the one name of the person that never changes.
          account: held.did,
          confirm: (typed) => person.confirm(typed),
          done: () => go(after),
        }),
      ),
    );
  }

  /** Keeps a key that arrived, after the checks of login.md "Receiving the Key". */
  async function receiveKey(bytes: Uint8Array, status: HTMLElement): Promise<void> {
    const msg = readKeyMessage(bytes);
    if (!msg || !(await keyBelongs(msg, (did, pub) => resolver.isCurrentKey(did, pub)))) {
      status.textContent = tId("无法登录：收到的信息无法验证。");
      return;
    }
    await save({ did: msg.did, secret: msg.key });
    go("/");
  }

  /**
   * 登录, as Signal's welcome asks it (我可以用旧手机 / 我无法用旧手机): with a device that holds the identity, which
   * stops no device, or with the recovery key, which stops the others. Both are on the page at once; 新建身份 at the foot.
   */
  async function receive(page: Page): Promise<void> {
    const choice = (title: string, line: string, path: string, net: boolean): HTMLElement =>
      h(
        "button",
        { class: net ? "id-choice net" : "id-choice", type: "button", onclick: () => go(path) },
        h("b", {}, title),
        h("span", {}, line),
      );
    page.show(
      v2page(
        tKernel("登录"),
        "seal",
        h(
          "div",
          { class: "id-choices" },
          choice(tId("我可以用已登录的设备"), tId("用已登录的设备扫描二维码，快速登录"), "/receive/scan", true),
          choice(tId("我无法用已登录的设备"), tKernel("使用恢复密钥登录"), "/recover", false),
          // The upgrade's way in for someone whose browser has no V0.2 keyring; there with the upgrade row, gone with it.
          ui()?.has("upgrade") && choice(tId("我有旧版的恢复密钥"), tId("从旧版迁移身份"), "/upgrade/key", false),
        ),
        h(
          "p",
          { class: "id-foot center" },
          tId("还没有身份？"),
          h("button", { class: "link", type: "button", onclick: () => go("/new") }, tKernel("新建身份")),
        ),
      ),
    );
  }

  /** 登录 with a device that holds the identity: this device's code, read by that one (link-pages.ts). */
  async function receiveScan(page: Page): Promise<void> {
    const status = h("p", { class: "muted" });
    const panel = receivePanel({
      kit: loadKit,
      newCode: () => newLoginCode(HOST),
      wait: (roomUrl, signal) => waitForSealed(roomUrl, { signal }),
      accept: (bytes) => receiveKey(bytes, status),
      current: async () => (await load())?.did,
      city: city.label(),
    });
    page.hold(panel.stop);
    page.show(v2page(tKernel("登录"), "seal", panel.el, status));
  }

  /** 登录 with the recovery key, under Signal's words for the screen (EnterAepScreen). */
  async function recoverPage(page: Page): Promise<void> {
    page.show(
      v2page(
        tKernel("登录"),
        "seal",
        h("h2", {}, tId("输入你的恢复密钥")),
        h("p", { class: "muted" }, tId("恢复密钥是恢复身份的必要密钥。")),
        recoverPart(),
      ),
    );
  }

  /** The recovery-key half of 登录: a new signing key for this device, rotated in with the recovery key (recovery.ts). */
  function recoverPart(): HTMLElement {
    return recoverForm({
      log: async (did) => {
        const res = await fetch(`${DIRECTORY.replace(/\/$/, "")}/${did}/log/audit`);
        if (!res.ok) throw new Error(res.status === 404 ? tId("目录里没有这个身份") : tId("目录回答 {status}", { status: res.status }));
        return (await res.json()) as AuditEntry[];
      },
      submit: (did, op) => submitOperation(DIRECTORY, did, op),
      // A name with no dot is a name in this city (garden/name), as 保存恢复密钥 files the key under it; else a handle.
      resolveName: async (handle) =>
        handle.includes(".")
          ? resolveHandle(handle, { fetch: handleFetch, dev: DEV })
          : ((await ctx.get("garden")?.find(handle)) ?? undefined),
      keep: async (held) => {
        await save(held);
        ctx.get("keys")?.load(identityOf(held.did, held.secret));
      },
      go,
    });
  }

  /** What 交出 needs: the key, the person's name, the city of the site the key goes to, and where to go after. */
  function giveEnv(held: Held): GiveEnv {
    return {
      did: held.did,
      secret: held.secret,
      post: (roomUrl, sealed) => postSealed(roomUrl, sealed),
      name: async () => (await ctx.get("garden")?.mine())?.name ?? undefined,
      cityOf: (origin) => (origin === HOST ? Promise.resolve(city.shown() || undefined) : cityAt(origin)),
      done: () => go("/"),
    };
  }

  /** Another city's name, as its host's pol-city says it; undefined when it does not say in time. */
  async function cityAt(origin: string): Promise<string | undefined> {
    const res = await fetch(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(3000) }).catch(() => undefined);
    const body = res?.ok ? ((await res.json().catch(() => undefined)) as { name?: unknown } | undefined) : undefined;
    return typeof body?.name === "string" && body.name !== "" ? body.name : undefined;
  }

  async function give(page: Page): Promise<void> {
    const held = await load();
    if (!held) return go("/");
    // The viewfinder, for a phone whose own camera opens a browser that does not hold the identity (link-pages.ts).
    const panel = givePanel({ kit: loadKit, ...giveEnv(held) });
    page.hold(panel.stop);
    page.show(v2page(tId("连接新设备"), "seal", panel.el));
  }

  /** /link: what a phone's own camera opens. The host sends the code's room address here, the code's key after the #. */
  async function linkPage(page: Page): Promise<void> {
    const room = new URLSearchParams(at().search).get("room") ?? "";
    const held = await load();
    const panel = linkPanel({
      code: `${HOST}/.well-known/zu-relay/${room}${at().hash}`,
      give: held ? giveEnv(held) : undefined,
      city: city.label(),
      appName: document.querySelector('meta[name="apple-mobile-web-app-title"]')?.getAttribute("content") || city.label(),
    });
    page.show(v2page(tId("连接新设备"), "seal", panel.el));
  }

  /** The login page, opened by a receiving page of another origin on this device (login.md "On the Same Device"). */
  async function loginPage(page: Page): Promise<void> {
    const opener = window.opener as Window | null;
    const held = await load();
    if (!opener) return page.show(v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("这一页由要登录的网站打开。"))));
    if (!held) return page.show(v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("这台设备上的这个网站没有身份。"))));
    const onMessage = (e: MessageEvent): void => {
      if (e.source !== opener || !(e.data instanceof Uint8Array) || !readLoginRequest(e.data)) return;
      // the receiving origin is the one the browser reports, never one taken from a message
      const origin = e.origin;
      page.show(
        v2page(
          tKernel("登录"),
          "seal",
          h("p", {}, tId("把这个身份交给 {origin}？", { origin })),
          h("p", { class: "mono" }, held.did),
          h(
            "div",
            { class: "row" },
            h(
              "button",
              {
                onclick: () => {
                  opener.postMessage(keyMessage(held.did, held.secret), origin);
                  window.close();
                },
              },
              tId("交出"),
            ),
            h("button", { class: "btn", onclick: () => window.close() }, tId("不交")),
          ),
        ),
      );
    };
    window.addEventListener("message", onMessage);
    page.hold(() => window.removeEventListener("message", onMessage));
    page.show(v2page(tKernel("登录"), "seal", h("p", { class: "muted" }, tId("等待请求…"))));
    opener.postMessage(READY, "*");
  }

  return { create, keyPage, receive, receiveScan, recoverPage, give, linkPage, loginPage, welcome, meSheet, saveRemind };
}
