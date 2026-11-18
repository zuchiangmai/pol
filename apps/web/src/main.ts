// The person's pages: make an identity, keep its keys, write and read
// records, and log in elsewhere (specs/login.md). Plain DOM for now; the
// choice of a UI framework is still open.
//
// The page locks itself down first (zumind 0132), then starts the device
// kernel from the shipped device profile, with a layer for this page's own
// origin. Apps draw through slots; the settings page shows settings.pages.

import { boot } from "@pol/boot";
import { hardenPage } from "@pol/boot/sandbox/page";
import { profiles } from "@pol/cli";
import { deviceModules, renderView } from "@pol/device";
import {
  authorize,
  bodyCid,
  bodyMatches,
  confirmHandle,
  createGenesis,
  DidResolver,
  decode,
  encode,
  type Header,
  keyBelongs,
  keyMessage,
  loginRequest,
  newLoginCode,
  nextAt,
  postSealed,
  publicKeyOf,
  READY,
  randomKey,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  readLoginCode,
  readLoginRequest,
  recordCid,
  rotationKey,
  sealKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  toMultikey,
  unsealKey,
  type ValueMap,
  verifyRecord,
  waitForSealed,
} from "@pol/zu";
import { CITY, DEV, DIRECTORY, HOST, NOTE_TYPE } from "./config.ts";
import { forget, load, save } from "./keys.ts";

hardenPage();
const device = await boot(
  profiles.device,
  [{ source: "page", patches: [{ op: "config", id: "host", config: { origin: HOST, city: CITY } }] }],
  {
    modules: { ...deviceModules, "@pol/app-services": () => import("@pol/app-services") },
  },
);

const app = document.getElementById("app") as HTMLElement;
const resolver = new DidResolver({ directory: DIRECTORY, dev: DEV, refreshMs: 0 });

type Child = Node | string | false | undefined;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  ...children: Child[]
) {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) el.className = cls;
  Object.assign(el, rest);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Each route gets a number; a page that finishes after the person has moved on draws nothing. */
let current = 0;

function show(token: number, ...children: Child[]): void {
  if (token !== current) return;
  app.replaceChildren(...children.filter((c): c is Node | string => Boolean(c)));
}

function go(hash: string): void {
  location.hash = hash;
}

/** In development, handles under .localhost are served by the page's own server, on its port. */
function handleOrigin(handle: string): string {
  return DEV && handle.endsWith(".localhost") ? `http://${handle}:${location.port}` : `https://${handle}`;
}
const handleFetch: typeof fetch = (input, init) => {
  const url = String(input).replace(/^https?:\/\/([^/]+\.localhost)\//, (_m, host: string) => `${handleOrigin(host)}/`);
  return fetch(url, init);
};

// ------------------------------------------------------------------ pages

async function home(token: number): Promise<void> {
  const held = await load();
  if (held) device.ctx.get("keys")?.load({ did: held.did, signer: secretKeySigner(held.secret) });
  if (!held) {
    show(
      token,
      h("h1", {}, "pol"),
      h("p", { class: "muted" }, "这台设备上还没有身份。"),
      h(
        "div",
        { class: "row" },
        h("button", { onclick: () => go("#/new") }, "新建身份"),
        h("button", { class: "quiet", onclick: () => go("#/receive") }, "用已有的身份登录"),
        h("button", { class: "quiet", onclick: () => go("#/settings") }, "设置"),
      ),
    );
    return;
  }
  const signer = secretKeySigner(held.secret);
  const identity = await resolver.identity(held.did).catch(() => undefined);
  const handles = h("p", { class: "muted" }, identity?.handles.length ? "" : "没有句柄");
  for (const handle of identity?.handles ?? []) {
    const line = h("span", {}, `${handle} …`);
    handles.append(line, " ");
    confirmHandle(handle, held.did, identity?.handles ?? [], { fetch: handleFetch, dev: DEV }).then((ok) => {
      line.textContent = `${handle} ${ok ? "✓" : "（未核实）"}`;
    });
  }

  const list = h("ul", { class: "records" });
  const status = h("p", { class: "muted" });
  const text = h("textarea", { rows: 3, placeholder: "写点什么" });
  let last: number | undefined;

  async function refresh(): Promise<void> {
    const res = await fetch(`${HOST}/.well-known/zu-recs?by=${encodeURIComponent(held?.did ?? "")}&type=${NOTE_TYPE}`);
    const answer = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
    const items: HTMLElement[] = [];
    for (const r of answer.recs) {
      // believe nothing the host says: check the signature, the key against the directory, the body against its CID
      const verdict = await verifyRecord(r, { isKeyOf: (by, pub, at) => resolver.isKeyOf(by, pub, at), dev: DEV });
      const body = r.body ? answer.blocks?.[r.body.toString()] : undefined;
      const good = verdict.ok && body !== undefined && bodyMatches(r, encode(body));
      last = last === undefined || Number(r.at) > last ? Number(r.at) : last;
      items.push(
        h(
          "li",
          {},
          h("div", {}, typeof body?.text === "string" ? body.text : "（没有正文）"),
          h(
            "div",
            { class: good ? "muted ok" : "bad" },
            `${new Date(Number(r.at)).toLocaleString()} · ${good ? "已核验" : "核验没有通过"}`,
          ),
        ),
      );
    }
    list.replaceChildren(...items);
  }

  async function send(): Promise<void> {
    const content = text.value.trim();
    if (!content || !held) return;
    const body = { text: content };
    const header = await signRecord(
      { by: held.did, to: CITY, type: NOTE_TYPE, key: randomKey(), at: nextAt(Date.now(), [], last), body: bodyCid(body) },
      signer,
    );
    const res = await fetch(`${HOST}/.well-known/zu-recs`, {
      method: "POST",
      headers: { "content-type": "application/cbor" },
      body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
    });
    const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
    const word = stat[recordCid(header).toString()];
    status.textContent = word === "ok" ? "已送到这座城" : `城没有收下：${word}`;
    if (word === "ok") text.value = "";
    await refresh();
  }

  const rotation = held.rotation;
  const reminder =
    rotation &&
    h(
      "div",
      { class: "card" },
      h("strong", {}, "保存恢复密钥"),
      h("p", { class: "muted" }, "换设备或丢了钥匙时要用它。存进密码管理器。"),
      h(
        "div",
        { class: "row" },
        h(
          "button",
          {
            class: "quiet",
            onclick: (e: MouseEvent) => {
              const secret = btoa(String.fromCharCode(...rotation.secret))
                .replaceAll("+", "-")
                .replaceAll("/", "_")
                .replace(/=+$/, "");
              (e.target as HTMLElement).replaceWith(h("div", { class: "mono" }, `${rotation.curve}:${secret}`));
            },
          },
          "显示",
        ),
        h(
          "button",
          {
            onclick: async () => {
              const { rotation: _r, ...rest } = held;
              await save(rest);
              await route();
            },
          },
          "我已保存",
        ),
      ),
    );

  let confirmLeave = false;
  show(
    token,
    h("h1", {}, "pol"),
    h("p", { class: "mono" }, held.did),
    handles,
    reminder,
    h("h2", {}, "写一条"),
    text,
    h("div", { class: "row" }, h("button", { onclick: send }, "送出")),
    status,
    h("h2", {}, "我写的"),
    list,
    h(
      "div",
      { class: "row" },
      h("button", { class: "quiet", onclick: () => go("#/give") }, "交给另一台设备"),
      h("button", { class: "quiet", onclick: () => go("#/settings") }, "设置"),
      h(
        "button",
        {
          class: "quiet",
          onclick: async (e: MouseEvent) => {
            if (!confirmLeave) {
              confirmLeave = true;
              (e.target as HTMLElement).textContent = "再点一次：这台设备将不再有这个身份";
              return;
            }
            await forget();
            await route();
          },
        },
        "退出",
      ),
    ),
  );
  await refresh();
  // zu-live: an event says a record arrived; read again (specs/sync.md "New Records")
  const live = new EventSource(`${HOST}/.well-known/zu-live?by=${encodeURIComponent(held.did)}&type=${NOTE_TYPE}`);
  live.onmessage = () => void refresh();
  window.addEventListener("hashchange", () => live.close(), { once: true });
}

async function create(token: number): Promise<void> {
  const handle = h("input", { placeholder: DEV ? "句柄，可不填，例如 alice.localhost" : "句柄，可不填" });
  const status = h("p", { class: "muted" });
  const button = h("button", {}, "新建");
  button.onclick = async () => {
    button.disabled = true;
    status.textContent = "正在建立…";
    try {
      const secret = randomSecretKey();
      const rotationSecret = randomRotationSecret("p256");
      const name = handle.value.trim().toLowerCase();
      const { did, op } = await createGenesis({
        rotation: rotationKey("p256", rotationSecret),
        zuKeys: [toMultikey(publicKeyOf(secret))],
        handles: name ? [name] : [],
      });
      await submitOperation(DIRECTORY, did, op);
      if (name && DEV) {
        // development only: the dev host lets a DID take a .localhost handle on its word
        const url = `${HOST}/.well-known/dev-handle`;
        await fetch(url, { method: "POST", body: name, headers: { authorization: await authorize(did, url, secretKeySigner(secret)) } });
      }
      await save({ did, secret, rotation: { curve: "p256", secret: rotationSecret } });
      go("#/");
    } catch (err) {
      status.textContent = `没有建成：${(err as Error).message}`;
      button.disabled = false;
    }
  };
  show(token, h("h1", {}, "新建身份"), handle, h("div", { class: "row" }, button), status);
}

/** Keeps a key that arrived, after the checks of login.md "Receiving the Key". */
async function receiveKey(bytes: Uint8Array, status: HTMLElement): Promise<void> {
  const msg = readKeyMessage(bytes);
  if (!msg || !(await keyBelongs(msg, (did, pub) => resolver.isCurrentKey(did, pub)))) {
    status.textContent = "收到的钥匙不属于这个身份，没有用它。";
    return;
  }
  await save({ did: msg.did, secret: msg.key });
  go("#/");
}

async function receive(token: number): Promise<void> {
  const status = h("p", { class: "muted" });
  const handle = h("input", { placeholder: DEV ? "句柄，例如 alice.localhost" : "句柄" });
  const sameDevice = h("button", {}, "打开登录页");
  sameDevice.onclick = async () => {
    const name = handle.value.trim().toLowerCase();
    const res = await fetch(`${handleOrigin(name)}/.well-known/zu-login`).catch(() => undefined);
    if (!res?.ok) {
      status.textContent = "找不到这个句柄的登录页。";
      return;
    }
    const loginUrl = (await res.text()).trim();
    const loginOrigin = new URL(loginUrl).origin;
    const win = window.open(loginUrl, "zu-login", "popup,width=480,height=640");
    status.textContent = "请在弹出的窗口里确认。";
    const onMessage = async (e: MessageEvent) => {
      if (e.origin !== loginOrigin || e.source !== win) return;
      if (e.data === READY) {
        win?.postMessage(loginRequest(), loginOrigin);
        return;
      }
      if (e.data instanceof Uint8Array) {
        window.removeEventListener("message", onMessage);
        await receiveKey(e.data, status);
      }
    };
    window.addEventListener("message", onMessage);
  };

  const otherDevice = h("button", { class: "quiet" }, "显示代码");
  otherDevice.onclick = async () => {
    const code = await newLoginCode(HOST);
    otherDevice.replaceWith(h("p", { class: "mono" }, code.url));
    status.textContent = "在已有身份的设备上，打开「交给另一台设备」，填入这段代码。";
    const sealed = await waitForSealed(code.roomUrl);
    if (!sealed) {
      status.textContent = "代码过期了，再显示一次。";
      return;
    }
    const opened = await unsealKey(code, sealed);
    if (!opened) {
      status.textContent = "收到的东西打不开。";
      return;
    }
    await receiveKey(opened, status);
  };

  show(
    token,
    h("h1", {}, "用已有的身份登录"),
    h("h2", {}, "这台设备上的另一个网站"),
    handle,
    h("div", { class: "row" }, sameDevice),
    h("h2", {}, "另一台设备"),
    h("div", { class: "row" }, otherDevice),
    status,
  );
}

async function give(token: number): Promise<void> {
  const held = await load();
  if (!held) return go("#/");
  const code = h("textarea", { rows: 3, placeholder: "另一台设备上显示的代码" });
  const status = h("p", { class: "muted" });
  const button = h("button", {}, "下一步");
  button.onclick = async () => {
    let origin: string;
    try {
      origin = readLoginCode(code.value.trim()).origin;
    } catch {
      status.textContent = "这不是登录代码。";
      return;
    }
    // login.md: show who receives the key, and wait for the person's choice
    status.textContent = `把这个身份交给 ${origin}？`;
    button.textContent = "交出";
    button.onclick = async () => {
      const { roomUrl, sealed } = await sealKey(code.value.trim(), keyMessage(held.did, held.secret));
      await postSealed(roomUrl, sealed).then(
        () => {
          status.textContent = "已交出。";
        },
        (err: Error) => {
          status.textContent = err.message;
        },
      );
      button.remove();
    };
  };
  show(token, h("h1", {}, "交给另一台设备"), code, h("div", { class: "row" }, button), status);
}

/** The login page, opened by a receiving page of another origin on this device (login.md "On the Same Device"). */
async function loginPage(token: number): Promise<void> {
  const opener = window.opener as Window | null;
  const held = await load();
  if (!opener) return show(token, h("h1", {}, "登录"), h("p", { class: "muted" }, "这一页由要登录的网站打开。"));
  if (!held) return show(token, h("h1", {}, "登录"), h("p", { class: "muted" }, "这台设备上的这个网站没有身份。"));
  window.addEventListener("message", (e: MessageEvent) => {
    if (e.source !== opener || !(e.data instanceof Uint8Array) || !readLoginRequest(e.data)) return;
    // the receiving origin is the one the browser reports, never one taken from a message
    const origin = e.origin;
    show(
      token,
      h("h1", {}, "登录"),
      h("p", {}, `把这个身份交给 ${origin}？`),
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
          "交出",
        ),
        h("button", { class: "quiet", onclick: () => window.close() }, "不交"),
      ),
    );
  });
  show(token, h("h1", {}, "登录"), h("p", { class: "muted" }, "等待请求…"));
  opener.postMessage(READY, "*");
}

/** What the apps put in settings.pages, drawn by the kernel's renderer and drawn again after each click. */
async function settings(token: number): Promise<void> {
  const box = h("div", {});
  const report = (err: unknown): void => device.ctx.logger("settings").warn(err);
  const draw = (): void => {
    const drawn = device.ctx.get("slots")?.draw("settings.pages") ?? [];
    box.replaceChildren(...drawn.map((d) => renderView(d.view, document, report, redraw)));
  };
  const redraw = (): void => {
    draw();
    void device.ctx.get("services")?.settled().then(draw);
  };
  draw();
  show(token, h("h1", {}, "设置"), h("p", {}, h("a", { href: "#/" }, "← 返回")), box);
}

const routes: Record<string, (token: number) => Promise<void>> = {
  "": home,
  "#/": home,
  "#/new": create,
  "#/receive": receive,
  "#/give": give,
  "#/login": loginPage,
  "#/settings": settings,
};
async function route(): Promise<void> {
  current += 1;
  await (routes[location.hash] ?? home)(current);
}
window.addEventListener("hashchange", () => void route());
void route();
