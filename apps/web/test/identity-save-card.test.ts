// @vitest-environment happy-dom
// V0.2's 保存恢复密钥 card (identity/save-card.ts): 我已保存 asks for the key
// back, and the device lets it go only when it matches. A made-up key.

import { randomRotationSecret } from "@pol/zu";
import { expect, test } from "vitest";
import { recoveryText } from "../src/identity/recovery.ts";
import { saveCard } from "../src/identity/save-card.ts";

const rotation = { curve: "p256" as const, secret: randomRotationSecret("p256") };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("no card without a recovery key on this device", () => {
  expect(saveCard({ did: "did:zu:x" }, async () => {})).toBeUndefined();
});

test("我已保存 lets the key go only when it is typed back", async () => {
  let saved = 0;
  const card = saveCard({ did: "did:zu:x", rotation }, async () => {
    saved++;
  }) as HTMLElement;
  document.body.replaceChildren(card);
  const button = (text: string) => [...card.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;
  const form = card.querySelector("form") as HTMLFormElement;
  const field = card.querySelector<HTMLInputElement>('input[type="password"]') as HTMLInputElement;
  const submit = async (value: string) => {
    field.value = value;
    form.dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
  };

  expect(card.textContent).not.toContain(recoveryText(rotation));
  button("显示").click();
  expect(card.textContent).toContain(recoveryText(rotation));
  expect(card.textContent).toContain("did:zu:x");

  button("我已保存").click();
  expect(form.hidden).toBe(false);
  await submit("abcdef");
  expect(card.textContent).toContain("恢复密钥不匹配");
  expect(saved).toBe(0);
  await submit(recoveryText(rotation).slice(-6));
  expect(card.textContent).toContain("恢复密钥不匹配");
  expect(saved).toBe(0);
  expect(field.placeholder).toBe("粘贴或输入完整的恢复密钥");
  await submit(` ${recoveryText(rotation)}\n`);
  expect(saved).toBe(1);
});
