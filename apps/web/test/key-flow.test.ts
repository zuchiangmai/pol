// @vitest-environment happy-dom
// 保存恢复密钥 after 新建身份 (identity/key-flow.ts), in Signal's order: what
// the key is, the key with the ways to keep it, the whole key filled back.
// A key that is not the one is refused and the flow stays; the right one ends
// it. A stand-in for the shell's identity: no keys, no network.

import { expect, test } from "vitest";
import { keyFlow } from "../src/identity/key-flow.ts";

const KEY = "p256:Q7vT2mXe9KdL0sPaR4uWnB8cYhF3jZgE1oVxAtMq6iN";
const DID = "did:zu:bc57kuynij5us2z5llvflxqm";

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const press = (root: HTMLElement, label: string): void => {
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`no button ${label}: ${root.textContent}`);
  button.click();
};

test("what it is, then the key under the person's name, then the whole key back; only the right key ends it", async () => {
  let held: string | undefined = KEY;
  let done = 0;
  const box = keyFlow({
    key: () => held,
    account: DID,
    confirm: async (typed) => {
      if (typed.trim() === "") return "empty";
      if (typed.replace(/\s+/g, "") !== held) return "no-match";
      held = undefined;
      return "saved";
    },
    done: () => done++,
  });
  document.body.replaceChildren(box);

  // First what losing it means; the key is not on the page yet.
  expect(box.textContent).toContain("如果密钥丢失，你将无法恢复你的身份。");
  expect(box.textContent).not.toContain(KEY);
  press(box, "查看恢复密钥");
  expect(box.querySelector(".id-key")?.textContent).toBe(KEY);
  expect(box.textContent).toContain(`账号 ${DID}`);
  press(box, "下一步");

  const form = box.querySelector("form") as HTMLFormElement;
  const typed = form.querySelector('input[type="password"]') as HTMLInputElement;
  expect((form.querySelector('input[name="username"]') as HTMLInputElement).value).toBe(DID);
  form.requestSubmit();
  await flush();
  expect(box.textContent).toContain("请填入恢复密钥");
  typed.value = "p256:wrong";
  form.requestSubmit();
  await flush();
  expect(box.textContent).toContain("恢复密钥不匹配");
  expect(done).toBe(0);
  // Back to the key, and the same check after.
  press(box, "再次查看密钥");
  expect(box.querySelector(".id-key")?.textContent).toBe(KEY);
  press(box, "下一步");
  const again = box.querySelector("form") as HTMLFormElement;
  (again.querySelector('input[type="password"]') as HTMLInputElement).value = ` ${KEY.slice(0, 20)}\n${KEY.slice(20)} `;
  again.requestSubmit();
  await flush();
  expect(done).toBe(1);
});

test("a device that no longer holds the key goes straight on", () => {
  let done = 0;
  const box = keyFlow({ key: () => undefined, account: DID, confirm: async () => "saved", done: () => done++ });
  press(box, "查看恢复密钥");
  expect(done).toBe(1);
});

test("保存到密码管理器 sends a form with the DID and the key, then goes on to the check; it never says it saved", () => {
  const box = keyFlow({ key: () => KEY, account: DID, confirm: async () => "saved", done: () => {} });
  document.body.replaceChildren(box);
  press(box, "查看恢复密钥");
  const form = box.querySelector("form") as HTMLFormElement;
  // What a password manager saves from: a username and a new password, in the form that is sent.
  expect((form.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(DID);
  expect((form.querySelector('input[type="password"][autocomplete="new-password"]') as HTMLInputElement).value).toBe(KEY);
  const save = [...form.querySelectorAll("button")].find((b) => b.textContent === "保存到密码管理器") as HTMLButtonElement;
  expect(save.type).toBe("submit");
  save.click();
  // The form left the page, which is when the browser offers to save; the check fills the key back.
  expect(box.textContent).toContain("确认你的恢复密钥");
  expect(box.textContent).not.toContain("已保存到密码管理器");
});
