// 保存恢复密钥 in three screens, in the order of Signal's recovery key
// (MessageBackupsKeyEducationScreen, MessageBackupsKeyRecordScreen, then the
// key typed back): what it is and what losing it means, the key with the
// ways to keep it, and the whole key filled back before this device lets its
// copy go. Shown when this device holds a recovery key it has not seen saved:
// right after 新建身份 (main.ts `create`). A device that was linked from
// another holds no recovery key, and one signed in with the key has just
// used it, so neither comes here; the card at the foot of the desktop stays
// for whoever leaves before the end.

import type { RecoveryCheck } from "@pol/app-kit/views/identity";
import { domain } from "@pol/ui/words";
import { h } from "./dom.ts";
import { NO_MATCH } from "./recovery.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface KeyFlowEnv {
  /** The recovery key as the person saves it; undefined once this device no longer holds it. */
  readonly key: () => string | undefined;
  /** What the password manager files the key under, and what 登录 asks for with it: the DID. */
  readonly account: string;
  /** Checks the key filled back and, when it is the one, lets this device's copy go. */
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** After the key is confirmed. */
  readonly done: () => void;
}

/**
 * The fields a password manager saves from: the DID as the username, the key as a new password. Out of sight but
 * not display:none, which some managers skip. They are filled in, never typed, so they take no focus.
 */
function credentialFields(account: string, key: string | undefined): HTMLElement[] {
  const user = h("input", {
    type: "text",
    name: "username",
    autocomplete: "username",
    value: account,
    readOnly: true,
    tabIndex: -1,
    class: "visually-hidden",
  });
  user.setAttribute("aria-hidden", "true");
  if (key === undefined) return [user];
  const pass = h("input", {
    type: "password",
    name: "password",
    autocomplete: "new-password",
    value: key,
    readOnly: true,
    tabIndex: -1,
    class: "visually-hidden",
  });
  pass.setAttribute("aria-hidden", "true");
  return [user, pass];
}

export function keyFlow(env: KeyFlowEnv): HTMLElement {
  const box = h("div", { class: "id-stack" });
  const fill = (...children: (Node | string)[]): void => box.replaceChildren(...children);

  const learn = (): void =>
    fill(
      h("p", {}, tId("恢复密钥是一串字符，用于在新设备上恢复你的身份。")),
      h("p", { class: "muted" }, tId("请将恢复密钥保存在密码管理器等安全的地方，不要与任何人共享。")),
      h("p", { class: "muted" }, tId("如果密钥丢失，你将无法恢复你的身份。")),
      h("button", { class: "btn primary", type: "button", onclick: record }, tId("查看恢复密钥")),
    );

  const record = (): void => {
    const key = env.key();
    if (key === undefined) {
      env.done();
      return;
    }
    const said = h("p", { class: "muted id-status" });
    said.setAttribute("aria-live", "polite");
    const copy = async (): Promise<void> => {
      try {
        await navigator.clipboard.writeText(key);
        said.textContent = tKernel("已复制");
      } catch {
        said.textContent = tId("无法复制，请手动选择密钥。");
      }
    };
    // 保存到密码管理器 sends a form with the DID and the key and moves on: a browser offers to save a password when a
    // form holding one is sent and leaves the page (Safari, Chrome, Firefox, and the managers that fill them alike).
    // Nothing on the page can tell whether the person saved it, so nothing says it was; the check after does.
    const form = h(
      "form",
      { class: "id-stack" },
      h("h2", {}, tId("保存你的恢复密钥")),
      h("p", { class: "muted" }, tId("这是恢复身份时所需的密钥，请保存在安全的地方。")),
      h("p", { class: "muted" }, tId("账号 {account}", { account: env.account })),
      ...credentialFields(env.account, key),
      h("p", { class: "id-key" }, key),
      h("button", { class: "btn", type: "button", onclick: () => void copy() }, tId("复制到剪贴板")),
      h("button", { class: "btn", type: "submit" }, tId("保存到密码管理器")),
      said,
      h("button", { class: "btn primary", type: "button", onclick: check }, tKernel("下一步")),
    );
    form.onsubmit = (e: Event) => {
      e.preventDefault();
      check();
    };
    fill(form);
  };

  const check = (): void => {
    // A username the password manager can match, and the key as a password, so it fills the key back.
    const [user] = credentialFields(env.account, undefined);
    const typed = h("input", {
      type: "password",
      name: "password",
      autocomplete: "current-password",
      class: "id-field",
      placeholder: tId("粘贴或输入完整的恢复密钥"),
      spellcheck: false,
    });
    typed.setAttribute("aria-label", tKernel("恢复密钥"));
    typed.setAttribute("autocapitalize", "off");
    const say = h("p", { class: "id-warn" });
    say.setAttribute("aria-live", "polite");
    const paste = h("button", { class: "btn", type: "button" }, tId("粘贴"));
    paste.onclick = async () => {
      try {
        typed.value = await navigator.clipboard.readText();
      } catch {
        typed.focus();
      }
    };
    const ok = h("button", { class: "btn primary", type: "submit" }, tKernel("确认"));
    const form = h(
      "form",
      { class: "id-stack" },
      h("h2", {}, tId("确认你的恢复密钥")),
      h("p", { class: "muted" }, tId("请输入你刚刚保存的恢复密钥。")),
      user,
      typed,
      paste,
      say,
      ok,
      h("button", { class: "link", type: "button", onclick: record }, tId("再次查看密钥")),
    );
    form.onsubmit = async (e: Event) => {
      e.preventDefault();
      ok.disabled = true;
      const result = await env.confirm(typed.value);
      ok.disabled = false;
      if (result === "saved") {
        typed.value = "";
        env.done();
        return;
      }
      say.textContent = result === "empty" ? tKernel("请填入恢复密钥") : tKernel(NO_MATCH);
    };
    fill(form);
    typed.focus();
  };

  learn();
  return box;
}
