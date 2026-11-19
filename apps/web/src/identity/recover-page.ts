// 使用恢复密钥登录 (V0.2's words): on a new or wiped device, the person gives
// their account (the DID, or a handle that names it) and the recovery key from
// their password manager. The fields are a username and a password, so the
// password manager fills them; nothing is submitted anywhere and the key never
// goes into an address.

import { domain } from "@pol/ui/words";
import type { Held } from "../keys.ts";
import { h, messageOf } from "./dom.ts";
import { type RecoverEnv, readRecoveryKey, recover } from "./recovery.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

export interface RecoverPageEnv extends RecoverEnv {
  /** The DID a handle names; undefined when it names none. */
  readonly resolveName: (handle: string) => Promise<string | undefined>;
  /** Keeps the keys on this device and unlocks them. */
  readonly keep: (held: Held) => Promise<void>;
  readonly go: (path: string) => void;
}

/** The page's body: the two fields, what happens, and the button. */
export function recoverForm(env: RecoverPageEnv): HTMLElement {
  const account = h("input", {
    type: "text",
    name: "username",
    autocomplete: "username",
    class: "id-field",
    placeholder: tId("账号：身份号（did:zu:…）或句柄"),
    spellcheck: false,
  });
  account.setAttribute("aria-label", tKernel("账号"));
  account.setAttribute("autocapitalize", "off");
  const key = h("input", {
    type: "password",
    name: "password",
    autocomplete: "current-password",
    class: "id-field",
    placeholder: tKernel("恢复密钥"),
    spellcheck: false,
  });
  key.setAttribute("aria-label", tKernel("恢复密钥"));
  key.setAttribute("autocapitalize", "off");
  const status = h("p", { class: "muted id-status" });
  status.setAttribute("aria-live", "polite");
  const button = h("button", { class: "btn primary", type: "submit" }, tKernel("登录"));
  const form = h(
    "form",
    {},
    account,
    key,
    h(
      "p",
      { class: "muted" },
      tId(
        "登录后，这台设备得到一把新的签名钥匙；这个身份在其他设备上的钥匙随即停用，丢了的设备也就不能再以你的名义签名。还在用的设备，之后从这台设备「交给另一台设备」重新连接。",
      ),
    ),
    h("div", { class: "row" }, button),
    status,
  );
  form.onsubmit = async (e: Event) => {
    e.preventDefault();
    const rotation = readRecoveryKey(key.value);
    if (!rotation) {
      status.textContent = key.value.trim() === "" ? tKernel("请填入恢复密钥") : tKernel("恢复密钥有一位字符不正确，请核对");
      return;
    }
    const name = account.value.trim();
    if (name === "") {
      status.textContent = tKernel("请填写账号");
      return;
    }
    button.disabled = true;
    status.textContent = tId("正在登录…");
    try {
      const did = name.startsWith("did:") ? name : await env.resolveName(name.toLowerCase());
      if (!did) throw new Error(tId("找不到这个句柄的身份"));
      const held = await recover(did, rotation, env);
      key.value = "";
      await env.keep(held);
      env.go("/");
    } catch (err) {
      status.textContent = tId("没有登录成功：{why}", { why: messageOf(err) });

      button.disabled = false;
    } finally {
      rotation.secret.fill(0);
    }
  };
  return form;
}
