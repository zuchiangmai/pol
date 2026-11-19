// @vitest-environment happy-dom
//
// 设置's 身份 as the device draws it into hall.section: the name card, where
// the recovery key is, connecting a new device, the identity number and
// public key, and signing out in two taps. The recovery key page is one form
// the browser offers to keep in the password manager; the check page takes
// the key filled back. The api stands in for the shell, which holds the keys.

import type { IdentityApi, RecoveryCheck, RecoveryState } from "@pol/app-kit/views/identity";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { standInOs } from "../../src/testing.ts";
import { views } from "../../src/views/identity/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });
};

const KEY = "p256:zb4ZBxwxe1ZtgVA3mGYW9twT7nvqQ3Ec1ifRYQhRcNVt";

function fakeApi(state: RecoveryState, refusal?: string): IdentityApi & { readonly calls: string[]; state: RecoveryState } {
  const calls: string[] = [];
  const listeners = new Set<() => void>();
  const api = {
    calls,
    state,
    me: () => ({ did: "did:zu:abc", name: "试用居民", publicKey: "z6MkPub" }),
    recovery: () => api.state,
    recoveryKey: () => (api.state === "unsaved" ? KEY : undefined),
    confirm: async (typed: string): Promise<RecoveryCheck> => {
      calls.push(`confirm ${typed}`);
      if (typed === "") return "empty";
      if (typed !== KEY.slice(-6)) return "no-match";
      api.state = "saved";
      for (const l of listeners) l();
      return "saved";
    },
    signOutRefusal: () => refusal,
    signOut: async () => {
      calls.push("signOut");
      return undefined;
    },
    watch: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return api;
}

async function draw(api: IdentityApi, owner: Record<string, string>, os = standInOs()): Promise<HTMLElement> {
  const View = await views["identity.section"]?.load();
  if (!View) throw new Error("no identity view");
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<View os={os} api={api as never} sub="" renderSlot={(() => null) as never} {...owner} />));
  await settle();
  return box;
}

const pane = (sub = "") => ({ section: "me", place: "pane", sub, home: "/settings/hall" });

test("身份 draws only in its own pane: nothing in the side list, nothing while another section is open", async () => {
  expect((await draw(fakeApi("saved"), { section: "me", place: "nav", home: "/settings/hall" })).textContent).toBe("");
  expect((await draw(fakeApi("saved"), { section: "data", place: "pane", sub: "", home: "/settings/hall" })).textContent).toBe("");
});

test("the overview has the name, where the recovery key is, connecting a device, and the keys under 高级", async () => {
  const box = await draw(fakeApi("unsaved"), pane());
  expect(box.querySelector(".me-card b")?.textContent).toBe("试用居民");
  const key = box.querySelector('a[href="/settings/hall/me/key"]');
  expect(key?.textContent).toBe("恢复密钥未保存›");
  expect(key?.querySelector(".me-warn")).not.toBeNull();
  expect(box.querySelector('a[href="/give"]')?.textContent).toBe("连接新设备›");
  expect(box.textContent).not.toContain("did:zu:abc");
  const more = [...box.querySelectorAll("button")].find((b) => b.textContent?.startsWith("身份号与公钥")) as HTMLElement;
  act(() => more.click());
  expect([...box.querySelectorAll(".me-key code")].map((c) => c.textContent)).toEqual(["did:zu:abc", "z6MkPub"]);
});

test("退出 asks a second tap, and is refused with the reason while the recovery key is only here", async () => {
  const api = fakeApi("saved");
  const box = await draw(api, pane());
  const out = () => box.querySelector(".me-danger") as HTMLElement;
  expect(out().textContent).toBe("从本机退出…");
  await act(async () => out().click());
  expect(out().textContent).toBe("再点一次：这台设备将不再有这个身份");
  expect(api.calls).toEqual([]);
  await act(async () => out().click());
  expect(api.calls).toEqual(["signOut"]);

  const kept = fakeApi("unsaved", "先保存恢复密钥");
  const here = await draw(kept, pane());
  await act(async () => (here.querySelector(".me-danger") as HTMLElement).click());
  expect(here.querySelector(".hl-foot.me-warn")?.textContent).toBe("先保存恢复密钥");
  expect(kept.calls).toEqual([]);
});

test("the unsaved key's page is one form the password manager can take: the identity number and the key", async () => {
  const box = await draw(fakeApi("unsaved"), pane("key"));
  const form = box.querySelector("form.me-save") as HTMLFormElement;
  expect((form.querySelector('[autocomplete="username"]') as HTMLInputElement).value).toBe("did:zu:abc");
  expect((form.querySelector('[autocomplete="new-password"]') as HTMLInputElement).value).toBe(KEY);
  expect(form.querySelector('button[type="submit"]')?.textContent).toBe("存到密码管理器");
  // The key is shown only when asked; then the second button goes to the check.
  expect(box.querySelector(".me-keytext")).toBeNull();
  act(() => ([...form.querySelectorAll("button")].find((b) => b.textContent === "显示恢复密钥") as HTMLElement).click());
  expect(box.querySelector(".me-keytext code")?.textContent).toBe(KEY);
  expect(form.querySelector('a[href="/settings/hall/me/key/check"]')?.textContent).toBe("我已抄下，去核对");
});

test("the check takes the key filled back; a wrong one is said, the right one turns the page into the saved one", async () => {
  const api = fakeApi("unsaved");
  const box = await draw(api, pane("key/check"));
  const field = box.querySelector(".me-field") as HTMLInputElement;
  const send = async (value: string) => {
    field.value = value;
    await act(async () => (box.querySelector("form") as HTMLFormElement).requestSubmit());
    await settle();
  };
  await send("");
  expect(box.querySelector(".me-warn")?.textContent).toBe("请填入恢复密钥");
  await send("nope");
  expect(box.querySelector(".me-warn")?.textContent).toBe("恢复密钥不匹配");
  await send(KEY.slice(-6));
  expect(api.calls).toEqual(["confirm ", "confirm nope", `confirm ${KEY.slice(-6)}`]);
  expect(box.querySelector(".me-status b")?.textContent).toBe("已保存到密码管理器");
  expect(box.querySelector(".me-field")).toBeNull();
});

test("once saved, or never held here, the key's page says where it is and offers nothing to do", async () => {
  const saved = await draw(fakeApi("saved"), pane("key"));
  expect(saved.querySelector(".me-status b")?.textContent).toBe("已保存到密码管理器");
  expect(saved.querySelector("form")).toBeNull();
  const elsewhere = await draw(fakeApi("elsewhere"), pane("key"));
  expect(elsewhere.querySelector(".me-status b")?.textContent).toBe("本机不保留恢复密钥");
  // The check page has nothing to check once the key is not here.
  const check = await draw(fakeApi("saved"), pane("key/check"));
  expect(check.querySelector(".me-field")).toBeNull();
});
