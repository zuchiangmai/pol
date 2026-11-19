// V0.2's card at the bottom of the desktop until the recovery key is saved
// (sibian-os src/system/save-remind.tsx): 保存恢复密钥. The key shows only on
// 显示; 我已保存 asks for it back, the whole key from the password manager or
// its last characters, before this device lets the key go.

import { domain } from "@pol/ui/words";
import { h } from "./dom.ts";
import { NO_MATCH, type Rotation, recoveryText, TAIL, typedBack } from "./recovery.ts";
import "./identity.css";

const tId = domain("pol-identity");
const tKernel = domain("kernel");

/** The card, or nothing when this device holds no recovery key (it was saved, or it came from elsewhere). */
export function saveCard(held: { did: string; rotation?: Rotation }, onSaved: () => Promise<void>): HTMLElement | undefined {
  const rotation = held.rotation;
  if (!rotation) return undefined;
  const key = h("p", { class: "key" });
  key.hidden = true;
  const show = (): void => {
    key.replaceChildren(
      h("span", {}, tId("账号 {did}", { did: held.did })),
      h("br"),
      h("span", {}, tId("恢复密钥 {key}", { key: recoveryText(rotation) })),
    );
    key.hidden = false;
  };

  // Typing it back: a username field the password manager can match, and the key as a password.
  const user = h("input", { type: "text", name: "username", autocomplete: "username", value: held.did, readOnly: true, hidden: true });
  const typed = h("input", {
    type: "password",
    name: "password",
    autocomplete: "current-password",
    class: "id-field",
    placeholder: tId("恢复密钥，或它的最后 {n} 位", { n: TAIL }),
    spellcheck: false,
  });
  typed.setAttribute("aria-label", tKernel("恢复密钥"));
  const say = h("p", { class: "id-warn" });
  const confirm = h("button", { class: "btn primary", type: "submit" }, tId("核对"));
  // Not found: back to the card, the key shown again to be saved.
  const lost = h("button", { class: "btn", type: "button" }, tKernel("未找到恢复密钥？"));
  const form = h(
    "form",
    { class: "id-back" },
    h("p", {}, tId("从密码管理器填入恢复密钥，或者输入它的最后几位，确认已经存好。")),
    user,
    typed,
    say,
    h("div", { class: "save-remind-acts" }, lost, confirm),
  );
  form.hidden = true;
  form.onsubmit = async (e: Event) => {
    e.preventDefault();
    if (!typedBack(typed.value, rotation)) {
      say.textContent = typed.value.trim() === "" ? tKernel("请填入恢复密钥") : tKernel(NO_MATCH);
      return;
    }
    typed.value = "";
    confirm.disabled = true;
    await onSaved();
  };

  const saved = h(
    "button",
    {
      class: "btn primary",
      onclick: () => {
        form.hidden = false;
        acts.hidden = true;
        typed.focus();
      },
    },
    tId("我已保存"),
  );
  const acts = h("div", { class: "save-remind-acts" }, h("button", { class: "btn", onclick: show }, tKernel("显示")), saved);
  lost.onclick = () => {
    form.hidden = true;
    acts.hidden = false;
    say.textContent = "";
    show();
  };
  return h(
    "div",
    { class: "save-remind" },
    h("b", {}, tKernel("保存恢复密钥")),
    h("p", {}, tId("换设备或丢了钥匙时要用它。存进密码管理器：账号填身份号，密码填恢复密钥。")),

    key,
    acts,
    form,
  );
}
