// 连接新设备 over specs/login.md "Between Devices". The new device shows its
// code as a QR code (receivePanel). A device that holds the identity reads it
// either with the phone's own camera — the code is the relay room's address,
// and the host sends a browser that opens it on to /link (packages/host
// relay.ts; linkPanel) — or with the viewfinder at /give (givePanel). Both pages,
// and the rows that lead to them (设置 → 身份, the avatar's sheet), are called
// 连接新设备: one action, one name.
// Both ask the same question before anything is handed over (confirmGive): the
// new device's city and site (specs/did.md), and one button. Both devices then
// show the same six digits (link-check.ts); the new device takes the key only
// when the person says they match.

import { domain } from "@pol/ui/words";
import { keyMessage, type LoginCode, readKeyMessage, readLoginCode, sealKey, unsealKey } from "@pol/zu";
import { type Child, h, messageOf } from "./dom.ts";
import { checkNumber, epkOf, spaced } from "./link-check.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tHealth = domain("health");

/** V0.2's QR code and viewfinder (packages/ui/src/v02/lib/ui.js), passed in so tests need no camera. */
export interface Kit {
  qr(text: string): Promise<string>;
  lens(box: HTMLElement, onHit: (code: string) => void): () => void;
}

export interface Panel {
  readonly el: HTMLElement;
  /** Closes the camera, stops the countdown and stops waiting; called when the person leaves the page. */
  readonly stop: () => void;
}

/** How long a code lasts: the relay forgets a room 5 minutes after the first request for it (login.md "The Relay"). */
export const CODE_MS = 5 * 60_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const fill = (box: HTMLElement, ...children: Child[]): void =>
  box.replaceChildren(...children.filter((c): c is Node | string => Boolean(c)));

const row = (...buttons: HTMLElement[]): HTMLElement => h("div", { class: "row" }, ...buttons);

const button = (label: string, primary: boolean, onclick?: () => void): HTMLButtonElement =>
  h("button", { class: primary ? "btn primary" : "btn", type: "button", ...(onclick ? { onclick } : {}) }, label);

async function copy(text: string, say: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    say.textContent = tKernel("已复制");
  } catch {
    say.textContent = tHealth("复制失败，请手动复制");
  }
}

export interface ReceiveEnv {
  readonly kit: () => Promise<Pick<Kit, "qr">>;
  readonly newCode: () => Promise<LoginCode>;
  readonly wait: (roomUrl: string, signal: AbortSignal) => Promise<Uint8Array | undefined>;
  /** Checks and keeps a key message (login.md "Receiving the Key"). */
  readonly accept: (bytes: Uint8Array) => Promise<void>;
  /** The identity this device holds now, which taking the key replaces (login.md "Implementation Notes"). */
  readonly current?: () => Promise<string | undefined>;
  /** The city's name, said in the first step. */
  readonly city?: string;
  readonly now?: () => number;
}

/** The new device: its code at once with the time it has left, then the number to compare and the identity it becomes. */
export function receivePanel(env: ReceiveEnv): Panel {
  const now = env.now ?? Date.now;
  const box = h("div", { class: "id-link" });
  const status = h("p", { class: "muted id-status" });
  status.setAttribute("aria-live", "polite");
  let ctrl = new AbortController();
  let ticking: ReturnType<typeof setInterval> | undefined;
  const stopTicking = (): void => {
    if (ticking !== undefined) clearInterval(ticking);
    ticking = undefined;
  };
  const again = (): HTMLElement => row(button(tKernel("重新生成"), true, () => void begin()));

  const start = async (): Promise<void> => {
    ctrl.abort();
    stopTicking();
    const mine = new AbortController();
    ctrl = mine;
    status.textContent = "";
    const code = await env.newCode();
    const until = now() + CODE_MS;
    const qrBox = h("div", { class: "id-qr" });
    const bar = h("i", {});
    const left = h("span", {});
    const show = (): void => {
      const ms = until - now();
      left.textContent = tId("{time} 后失效", { time: clock(ms) });
      bar.style.width = `${Math.max(0, Math.min(100, (ms / CODE_MS) * 100))}%`;
    };
    show();
    ticking = setInterval(show, 1000);
    const copied = h("p", { class: "muted" });
    fill(
      box,
      h("h2", {}, tId("用手机扫码登录")),
      qrBox,
      // Three steps, as Signal's QuickRestoreQRScreen says them.
      h(
        "ol",
        { class: "id-steps" },
        h("li", {}, env.city ? tId("在已登录的设备上打开「{city}」", { city: env.city }) : tId("在已登录的设备上打开本城")),
        h("li", {}, tId("点头像，再点「连接新设备」；或者用手机相机")),
        h("li", {}, tId("扫描此二维码")),
      ),
      h("p", { class: "id-left" }, h("span", { class: "id-bar" }, bar), left),
      row(button(tId("复制链接"), false, () => void copy(code.url, copied))),
      copied,
    );
    void env
      .kit()
      .then((kit) => kit.qr(code.url))
      .then(
        (svg) => {
          qrBox.innerHTML = svg; // markup the page's own QR encoder made from the page's own code
        },
        () => {
          qrBox.hidden = true;
        },
      );
    const sealed = await env.wait(code.roomUrl, mine.signal).catch(() => undefined);
    if (mine.signal.aborted) return;
    stopTicking();
    if (!sealed) return fill(box, h("h2", {}, tId("码已过期")), again());
    const opened = await unsealKey(code, sealed);
    const epk = epkOf(sealed);
    const msg = opened && readKeyMessage(opened);
    if (!opened || !epk || !msg) {
      return fill(box, h("h2", {}, tId("无法登录")), h("p", { class: "muted" }, tId("收到的信息无法验证。请重新扫码。")), again());
    }
    const number = spaced(checkNumber(code.publicKey, epk));
    const here = await env.current?.().catch(() => undefined);
    const yes = button(tId("一致，登录"), true);
    const no = button(tKernel("不一致"), false);
    fill(
      box,
      h("h2", {}, tId("登录这台设备")),
      h("p", { class: "muted" }, tId("已登录的设备上显示的也是这串数字吗？")),
      h("p", { class: "id-code" }, number),
      h("p", { class: "muted" }, tId("以这个身份登录：")),
      h("p", { class: "mono" }, msg.did),
      here !== undefined && here !== msg.did && h("p", { class: "id-warn" }, tId("这台设备上现在的身份会被替换。")),
      row(no, yes),
    );
    no.onclick = () => {
      opened.fill(0);
      fill(box, h("h2", {}, tId("为安全起见，已取消登录")), h("p", { class: "muted" }, tId("数字不一致。请重新生成码再试。")), again());
    };
    yes.onclick = async () => {
      yes.disabled = true;
      no.disabled = true;
      try {
        await env.accept(opened);
      } catch (err) {
        status.textContent = messageOf(err);
      }
    };
  };
  const begin = (): Promise<void> =>
    start().catch((err: unknown) => {
      status.textContent = messageOf(err);
    });

  void begin();
  return {
    el: h("div", {}, box, status),
    stop: () => {
      ctrl.abort();
      stopTicking();
    },
  };
}

export interface GiveEnv {
  readonly did: string;
  readonly secret: Uint8Array;
  readonly post: (roomUrl: string, sealed: Uint8Array) => Promise<void>;
  /** The person's name in the city, when it can be read. */
  readonly name: () => Promise<string | undefined>;
  /** The name of the city a site belongs to, said with the site the key goes to (did.md "Login"). */
  readonly cityOf: (origin: string) => Promise<string | undefined>;
  /** Back to where the person came from, once done or cancelled. */
  readonly done: () => void;
}

/**
 * Asks before the key leaves (did.md: opening a page or scanning a code hands nothing over): which city and site the
 * new device logs in at, then one button. 允许 sends the sealed key and shows the number the new device should show.
 */
async function confirmGive(box: HTMLElement, env: GiveEnv, code: string): Promise<void> {
  const { origin, publicKey } = readLoginCode(code);
  const [name, city] = await Promise.all([env.name().catch(() => undefined), env.cityOf(origin).catch(() => undefined)]);
  const { roomUrl, sealed } = await sealKey(code, keyMessage(env.did, env.secret));
  const epk = epkOf(sealed);
  if (!epk) throw new Error("sealing gave no public key");
  const number = spaced(checkNumber(publicKey, epk));
  const allow = button(tId("允许"), true);
  const cancel = button(tKernel("取消"), false);
  const where = h("dl", { class: "id-rows" });
  if (city) where.append(h("dt", {}, tId("城")), h("dd", {}, city));
  where.append(h("dt", {}, tId("网址")), h("dd", {}, new URL(origin).host));
  fill(
    box,
    h("h2", {}, name ? tId("让新设备登录「{name}」？", { name }) : tId("让新设备登录你的身份？")),
    h("p", { class: "muted" }, tId("登录后，那台设备能以你的身份操作。")),
    where,
    row(cancel, allow),
  );
  cancel.onclick = () => {
    sealed.fill(0);
    env.done();
  };
  allow.onclick = async () => {
    allow.disabled = true;
    cancel.disabled = true;
    try {
      await env.post(roomUrl, sealed);
      fill(
        box,
        h("h2", {}, tId("核对数字")),
        h("p", { class: "muted" }, tId("新设备上应显示相同的数字。")),
        h("p", { class: "id-code" }, number),
        row(button(tId("完成"), true, env.done)),
      );
    } catch (err) {
      const why = messageOf(err);
      const used = /409|used already/.test(why);
      fill(
        box,
        h("h2", {}, used ? tId("这个码已用过") : tId("没有交出")),
        h("p", { class: "muted" }, used ? tId("请在新设备上重新生成。") : why),
        row(button(tId("好"), true, env.done)),
      );
    }
  };
}

export interface ScanEnv extends GiveEnv {
  readonly kit: () => Promise<Pick<Kit, "lens">>;
}

/** 连接新设备 at /give: the viewfinder, for a phone whose own camera opens a browser that does not hold the identity. */
export function givePanel(env: ScanEnv): Panel {
  let closeCamera: (() => void) | undefined;
  let taken = false;
  const cam = h("div", { class: "id-cam" });
  const status = h("p", { class: "muted id-status" });
  status.setAttribute("aria-live", "polite");
  const box = h("div", { class: "id-link" }, h("p", { class: "id-lead" }, tId("在新设备上选「用手机扫码登录」，再扫它出的码。")), cam);

  const take = (code: string): void => {
    if (taken) return;
    try {
      readLoginCode(code);
    } catch {
      status.textContent = tKernel("此码无效");
      return;
    }
    taken = true;
    closeCamera?.();
    status.textContent = "";
    void confirmGive(box, env, code).catch((err: unknown) => {
      status.textContent = messageOf(err);
    });
  };

  void env.kit().then(
    (kit) => {
      if (taken) return;
      closeCamera = kit.lens(cam, (code) => take(code.trim()));
    },
    () => {
      cam.hidden = true;
    },
  );
  return { el: h("div", {}, box, status), stop: () => closeCamera?.() };
}

export interface LinkEnv {
  /** The code as the camera read it: the room's address with its key after the #. */
  readonly code: string;
  /** How to hand the identity over; undefined when this browser holds none. */
  readonly give: GiveEnv | undefined;
  /** This city's name, for the line that says which phone to use. */
  readonly city: string;
  /** What the city is called on a home screen (index.html's apple-mobile-web-app-title). */
  readonly appName: string;
}

/** /link: what a phone's own camera opens. The same question as the viewfinder's; without an identity, where it is. */
export function linkPanel(env: LinkEnv): Panel {
  const box = h("div", { class: "id-link" });
  let readable = true;
  try {
    readLoginCode(env.code);
  } catch {
    readable = false;
  }
  if (!readable) {
    fill(box, h("h2", {}, tId("这个链接不完整")), h("p", { class: "muted" }, tId("请在新设备上重新生成码，再扫一次。")));
  } else if (!env.give) {
    fill(
      box,
      h("h2", {}, tId("这台设备还没有登录")),
      h("p", { class: "muted" }, tId("请用已登录 {city} 的手机扫描这个码。", { city: env.city })),
      h(
        "div",
        { class: "id-hint" },
        h("strong", {}, tId("已把「{app}」添加到主屏幕？", { app: env.appName })),
        h(
          "p",
          { class: "muted" },
          tId("身份存在那里。请从主屏幕打开「{app}」，点右上角的头像，再点「连接新设备」。", { app: env.appName }),
        ),
      ),
    );
  } else {
    void confirmGive(box, env.give, env.code).catch((err: unknown) => {
      fill(box, h("h2", {}, tId("没有交出")), h("p", { class: "muted" }, messageOf(err)));
    });
  }
  return { el: box, stop: () => {} };
}
