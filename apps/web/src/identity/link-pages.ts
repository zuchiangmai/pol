// 连接新设备 (V0.2's words) over specs/login.md "Between Devices": the new
// device shows its code as a QR code and as text to copy; the device that holds
// the identity scans it with the camera, or takes the pasted text. Both then
// show the same six digits (link-check.ts): the giving device before it hands
// the key over, the new device before it takes the key. A different number on
// the new device means someone else's identity arrived: it is not taken.

import { domain } from "@pol/ui/words";
import { keyMessage, type LoginCode, readKeyMessage, readLoginCode, sealKey, unsealKey } from "@pol/zu";
import { h, messageOf } from "./dom.ts";
import { checkNumber, epkOf, spaced } from "./link-check.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tHealth = domain("health");
const tIdentity = domain("identity");
const tOs = domain("os");

/** V0.2's QR code and viewfinder (packages/ui/src/v02/lib/ui.js), passed in so tests need no camera. */
export interface Kit {
  qr(text: string): Promise<string>;
  lens(box: HTMLElement, onHit: (code: string) => void): () => void;
}

export interface Panel {
  readonly el: HTMLElement;
  /** Closes the camera and stops waiting; called when the person leaves the page. */
  readonly stop: () => void;
}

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
}

/** The new device: 显示码, then the number to compare and the identity it would become. */
export function receivePanel(env: ReceiveEnv): Panel {
  const box = h("div", { class: "id-link" });
  const status = h("p", { class: "muted id-status" });
  status.setAttribute("aria-live", "polite");
  let ctrl = new AbortController();

  const start = async (): Promise<void> => {
    ctrl.abort();
    const mine = new AbortController();
    ctrl = mine;
    status.textContent = "";
    const code = await env.newCode();
    const qrBox = h("div", { class: "id-qr" });
    const text = h("p", { class: "mono" }, code.url);
    const copied = h("p", { class: "muted" });
    box.replaceChildren(
      h("h2", {}, tKernel("用已登录的设备扫描此码")),
      qrBox,
      h(
        "ol",
        {},
        h("li", {}, tId("在已登录的设备上打开「身份」")),
        h("li", {}, tId("点「交给另一台设备」，扫这个码；没有相机的，复制下面这段码粘过去")),
      ),
      text,
      h(
        "div",
        { class: "row" },
        h("button", { class: "btn", type: "button", onclick: () => void copy(code.url, copied) }, tKernel("复制码")),
      ),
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
    if (!sealed) {
      box.replaceChildren(
        h("h2", {}, tKernel("此码已失效")),
        h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => void start() }, tKernel("重新生成"))),
      );
      return;
    }
    const opened = await unsealKey(code, sealed);
    const epk = epkOf(sealed);
    const msg = opened && readKeyMessage(opened);
    if (!opened || !epk || !msg) {
      box.replaceChildren(
        h("h2", {}, tKernel("解密失败，请重试")),
        h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => void start() }, tKernel("重新生成"))),
      );
      return;
    }
    const number = spaced(checkNumber(code.publicKey, epk));
    const yes = h("button", { class: "btn primary" }, tId("一致，登录"));
    const no = h("button", { class: "btn" }, tKernel("不一致"));
    box.replaceChildren(
      h("h2", {}, tKernel("请核对两台设备上的数字是否一致")),
      h("p", { class: "id-code" }, number),
      h("p", { class: "muted" }, tId("将以这个身份登录：")),
      h("p", { class: "mono" }, msg.did),
      h("div", { class: "row" }, no, yes),
    );
    no.onclick = () => {
      opened.fill(0);
      box.replaceChildren(
        h("h2", {}, tKernel("数字不一致，已取消移交")),
        h("p", { class: "muted" }, tId("收到的身份没有用。可能有人拍下了这个码抢先连上；请重新生成一个码，在身边扫。")),
        h("div", { class: "row" }, h("button", { class: "btn primary", onclick: () => void start() }, tKernel("重新生成"))),
      );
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

  box.append(h("div", { class: "row" }, h("button", { class: "btn", onclick: () => void start() }, tId("显示码"))));
  return { el: h("div", {}, box, status), stop: () => ctrl.abort() };
}

export interface GiveEnv {
  readonly kit: () => Promise<Pick<Kit, "lens">>;
  readonly did: string;
  readonly secret: Uint8Array;
  readonly post: (roomUrl: string, sealed: Uint8Array) => Promise<void>;
}

/** The device that holds the identity: scan or paste the new device's code, see who receives it and the number, hand over. */
export function givePanel(env: GiveEnv): Panel {
  let closeCamera: (() => void) | undefined;
  let taken = false;
  const cam = h("div", { class: "id-cam" });
  const paste = h("textarea", { rows: 3, placeholder: tOs("粘贴码") });
  const status = h("p", { class: "muted id-status" });
  status.setAttribute("aria-live", "polite");
  const next = h("button", { class: "btn primary" }, tKernel("下一步"));
  const box = h("div", { class: "id-link" }, h("h2", {}, tIdentity("扫描新设备上的码")), cam, paste, h("div", { class: "row" }, next));

  const take = async (code: string): Promise<void> => {
    if (taken) return;
    let origin: string;
    try {
      origin = readLoginCode(code).origin;
    } catch {
      status.textContent = tKernel("此码无效");
      return;
    }
    taken = true;
    closeCamera?.();
    status.textContent = "";
    const codeKey = readLoginCode(code).publicKey;
    const { roomUrl, sealed } = await sealKey(code, keyMessage(env.did, env.secret));
    const epk = epkOf(sealed);
    if (!epk) throw new Error("sealing gave no public key");
    const number = spaced(checkNumber(codeKey, epk));
    const give = h("button", { class: "btn primary" }, tId("交出"));
    const cancel = h("button", { class: "btn" }, tKernel("取消"));
    box.replaceChildren(
      h("h2", {}, tId("把这个身份交给 {origin}？", { origin })),
      h("p", { class: "muted" }, tId("交出后，新设备上会显示下面的数字。一致，才在新设备上点「一致，登录」；不一致就点「不一致」。")),
      h("p", { class: "id-code" }, number),
      h("p", { class: "muted" }, tKernel("移交后，该设备可以你的身份签名")),
      h("div", { class: "row" }, cancel, give),
    );
    cancel.onclick = () => {
      sealed.fill(0);
      box.replaceChildren(h("h2", {}, tId("已取消，没有交出")));
    };
    give.onclick = async () => {
      give.disabled = true;
      cancel.disabled = true;
      try {
        await env.post(roomUrl, sealed);
        box.replaceChildren(
          h("h2", {}, tId("已交出")),
          h("p", {}, tKernel("请核对两台设备上的数字是否一致")),
          h("p", { class: "id-code" }, number),
        );
      } catch (err) {
        const why = messageOf(err);
        status.textContent = /409|used already/.test(why) ? tId("这个码已经用过了，请在新设备上重新生成") : tId("移交失败：{why}", { why });

        give.disabled = false;
        cancel.disabled = false;
      }
    };
  };

  next.onclick = () => void take(paste.value.trim()).catch((err: unknown) => (status.textContent = messageOf(err)));
  void env.kit().then(
    (kit) => {
      if (taken) return;
      closeCamera = kit.lens(cam, (code) => void take(code.trim()).catch((err: unknown) => (status.textContent = messageOf(err))));
    },
    () => {
      cam.hidden = true;
    },
  );
  return { el: h("div", {}, box, status), stop: () => closeCamera?.() };
}
