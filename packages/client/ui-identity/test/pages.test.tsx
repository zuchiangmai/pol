// @vitest-environment happy-dom
//
// The identity pages' components given stand-in sources and actions: what
// each does when pressed. 保存恢复密钥 in Signal's order (what the key is, the
// key with the ways to keep it, the whole key filled back), where only the
// right key ends it; the card over the desktop, which lets the key go only
// when it is typed back whole; 新建身份, which makes nothing until the city
// says the handle is free and says what went wrong; 用恢复密钥登录, which
// says what is missing before it asks anything; and 设置's 身份, which says
// PLC 注册 · 未注册 only while the directory lacks the identity and asks for
// the recovery key when pressed.

import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
import { randomRotationSecret } from "@pol/zu";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Person, RecoveryCheck } from "../src/model.ts";
import { recoverModel } from "../src/recover.ts";
import { recoveryText } from "../src/recovery.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const { KeyPage } = await import("../src/client/key.tsx");
const { SaveCard } = await import("../src/client/save-card.tsx");
const { CreatePage } = await import("../src/client/create.tsx");
const { RecoverPage } = await import("../src/client/recover.tsx");
const { IdentitySection } = await import("../src/client/section.tsx");

const t = domain("pol-identity");
const DID = "did:zu:bc57kuynij5us2z5llvflxqm";
const KEY = recoveryText({ curve: "p256", secret: randomRotationSecret("p256") });
const unsaved: Person = { did: DID, name: "lin", publicKey: "z6Mk", recovery: "unsaved" };
/** V0.2's domains the pages say beside their own, as the row binds them (client/index.ts). */
const words = {
  kernel: domain("kernel"),
  identity: domain("identity"),
  hall: domain("hall"),
  kiln: domain("kiln"),
  health: domain("health"),
  "pol-shell": domain("pol-shell"),
};
const chrome = { back: () => {}, words, need: () => {}, useRegistration: hookOf({ state: "registered" as const }) };

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const flush = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
};
async function draw(node: ReactNode): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () => root.render(node));
  await flush();
  return box;
}
const press = async (root: ParentNode, label: string): Promise<void> => {
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`no button ${label}: ${root.textContent}`);
  await act(async () => button.click());
  await flush();
};
const submit = async (root: ParentNode): Promise<void> => {
  await act(async () => root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await flush();
};
const fill = (root: ParentNode, selector: string, value: string): void => {
  (root.querySelector(selector) as HTMLInputElement).value = value;
};

/** A device holding the key until it is typed back whole (person.ts confirm, without the keys). */
function keeping() {
  let held: string | undefined = KEY;
  const typed: string[] = [];
  return {
    typed,
    held: () => held,
    recoveryKey: () => held,
    confirm: async (text: string): Promise<RecoveryCheck> => {
      typed.push(text);
      if (held === undefined) return "saved";
      if (text.trim() === "") return "empty";
      if (text.replace(/\s+/g, "") !== held) return "no-match";
      held = undefined;
      return "saved";
    },
  };
}

test("保存恢复密钥: what it is, then the key under the person's DID, then the whole key back; only the right key ends it", async () => {
  const device = keeping();
  let done = 0;
  const box = await draw(
    <KeyPage
      {...standardKit()}
      {...chrome}
      sub=""
      usePerson={hookOf(unsaved)}
      useReady={hookOf(true)}
      recoveryKey={device.recoveryKey}
      confirm={device.confirm}
      done={() => void done++}
      copy={async () => true}
      paste={async () => undefined}
      t={t}
    />,
  );
  // First what losing it means; the key is not on the page yet.
  expect(box.textContent).toContain("如果密钥丢失，你将无法恢复你的身份。");
  expect(box.textContent).not.toContain(KEY);
  await press(box, "查看恢复密钥");
  expect(box.querySelector(".id-key")?.textContent).toBe(KEY);
  expect(box.textContent).toContain(`账号 ${DID}`);
  // What a password manager saves from: the DID and the key in the form that is sent; sending it moves on, and
  // nothing says it was saved.
  const form = box.querySelector("form") as HTMLFormElement;
  expect((form.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(DID);
  expect((form.querySelector('input[type="password"][autocomplete="new-password"]') as HTMLInputElement).value).toBe(KEY);
  await submit(box);
  expect(box.textContent).toContain("确认你的恢复密钥");
  expect(box.textContent).not.toContain("已保存到密码管理器");

  const check = 'input[type="password"][autocomplete="current-password"]';
  await submit(box);
  expect(box.textContent).toContain("请填入恢复密钥");
  fill(box, check, KEY.slice(-6));
  await submit(box);
  expect(box.textContent).toContain("恢复密钥不匹配");
  expect(done).toBe(0);
  // Back to the key, and the same check after.
  await press(box, "再次查看密钥");
  expect(box.querySelector(".id-key")?.textContent).toBe(KEY);
  await press(box, "下一步");
  fill(box, check, ` ${KEY.slice(0, 20)}\n${KEY.slice(20)} `);
  await submit(box);
  expect(done).toBe(1);
  expect(device.held()).toBeUndefined();
});

test("a device that no longer holds the key goes straight on from the first screen", async () => {
  let done = 0;
  const box = await draw(
    <KeyPage
      {...standardKit()}
      {...chrome}
      sub=""
      usePerson={hookOf(unsaved)}
      useReady={hookOf(true)}
      recoveryKey={() => undefined}
      confirm={async () => "saved"}
      done={() => void done++}
      copy={async () => true}
      paste={async () => undefined}
      t={t}
    />,
  );
  await press(box, "查看恢复密钥");
  expect(done).toBe(1);
});

const card = (device: ReturnType<typeof keeping>, page = "shell.home", person: Person | undefined = unsaved): ReactNode => {
  const at = { app: null, rest: "", missing: null, path: "/", search: "", hash: "", from: undefined, move: 1, moved: true, y: 0 };
  return (
    <SaveCard
      {...standardKit()}
      words={words}
      usePanelInfo={hookOf({ ...at, activePanelId: page })}
      usePerson={hookOf(person)}
      recoveryKey={device.recoveryKey}
      confirm={device.confirm}
      t={t}
    />
  );
};

test("the card over the desktop: 我已保存 lets the key go only when it is typed back whole; not on another page, not once saved", async () => {
  expect((await draw(card(keeping(), "shell.notes"))).querySelector(".save-remind")).toBeNull();
  expect((await draw(card(keeping(), "shell.home", { ...unsaved, recovery: "saved" }))).querySelector(".save-remind")).toBeNull();

  const device = keeping();
  const box = await draw(card(device));
  expect(box.textContent).not.toContain(KEY);
  await press(box, "显示");
  expect(box.textContent).toContain(KEY);
  expect(box.textContent).toContain(DID);
  await press(box, "我已保存");
  const form = box.querySelector("form") as HTMLFormElement;
  expect(form.hidden).toBe(false);
  expect((form.querySelector('input[type="password"]') as HTMLInputElement).placeholder).toBe("粘贴或输入完整的恢复密钥");
  for (const wrong of ["abcdef", KEY.slice(-6)]) {
    fill(box, 'input[type="password"]', wrong);
    await submit(box);
    expect(box.textContent).toContain("恢复密钥不匹配");
  }
  expect(device.held()).toBe(KEY);
  fill(box, 'input[type="password"]', ` ${KEY}\n`);
  await submit(box);
  expect(device.held()).toBeUndefined();
  // 未找到恢复密钥？ is a way back to the key, shown again.
  const again = await draw(card(keeping()));
  await press(again, "我已保存");
  await press(again, "未找到恢复密钥？");
  expect(again.textContent).toContain(KEY);
  expect((again.querySelector("form") as HTMLFormElement).hidden).toBe(true);
});

test("新建身份 asks the city whether the handle is free, makes it only then, and says why it was not made", async () => {
  const asked: string[] = [];
  const made: string[] = [];
  const went: string[] = [];
  let answer: "free" | "taken" | "unknown" = "unknown";
  let make: (name: string) => Promise<string> = async (name) => {
    made.push(name);
    return "/new/key";
  };
  const box = await draw(
    <CreatePage
      {...standardKit({ go: (to: string) => void went.push(to) })}
      {...chrome}
      sub=""
      usePerson={hookOf(undefined)}
      useReady={hookOf(true)}
      isHandle={(name: string) => /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/.test(name)}
      check={async (name: string) => {
        asked.push(name);
        return answer;
      }}
      make={(name: string) => make(name)}
      t={t}
    />,
  );
  const field = box.querySelector("input") as HTMLInputElement;
  const button = box.querySelector('button[type="submit"]') as HTMLButtonElement;
  const type = async (value: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
    await flush();
  };
  // Not a handle: said at once, the city is not asked.
  await type("A!");
  expect(box.textContent).toContain("2 到 32 位：小写字母、数字、-");
  expect(asked).toEqual([]);
  // The city cannot be asked: nothing can be made (the button says 要联网 then).
  await type("Lin ");
  expect(asked).toEqual(["lin"]);
  expect(button.disabled).toBe(true);
  await submit(box);
  expect(made).toEqual([]);
  answer = "taken";
  await type("lin2");
  expect(box.textContent).toContain("这个句柄已被使用，请换一个。");
  expect(button.disabled).toBe(true);
  answer = "free";
  await type("lin3");
  expect(box.textContent).toContain("可以使用");
  expect(button.disabled).toBe(false);
  await submit(box);
  expect(made).toEqual(["lin3"]);
  expect(went).toEqual(["/new/key"]);

  // Not made: why, and the field can be changed again.
  make = async () => Promise.reject(Object.assign(new Error("Failed to fetch"), { made: false, word: undefined, why: "Failed to fetch" }));
  await type("lin4");
  await submit(box);
  expect(box.textContent).toContain("没有建成：Failed to fetch");
  expect(field.disabled).toBe(false);
  expect(button.textContent).toBe("新建");
  // Made, but the name went to someone else first: 继续 takes another.
  make = async () => Promise.reject(Object.assign(new Error("deny"), { made: true, word: "deny", why: "deny" }));
  await type("lin5");
  await submit(box);
  expect(box.textContent).toContain("这个句柄已被使用，请换一个。");
  expect(button.textContent).toBe("继续");
});

test("用恢复密钥登录 says what is missing before it asks anything, empties the key's field once used, and goes to the desktop", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const model = recoverModel({ log: async () => [], submit: async () => {}, resolveName: async () => undefined, keep: async () => {} });
  const box = await draw(
    <RecoverPage
      {...standardKit({ go: (to: string) => void went.push(to) })}
      {...chrome}
      sub=""
      check={model.check}
      recover={async (account: string, key: string) => void calls.push(`${account} ${key === KEY}`)}
      t={t}
    />,
  );
  // The consequence for the other devices is said before the button.
  expect(box.textContent).toContain("用恢复密钥登录后，这个身份在其他设备上会停用，之后从这台设备重新连接。");
  await submit(box);
  expect(box.textContent).toContain("请填入恢复密钥");
  fill(box, 'input[type="password"]', "p256:wrong");
  await submit(box);
  expect(box.textContent).toContain("恢复密钥有一位字符不正确，请核对");
  fill(box, 'input[type="password"]', KEY);
  await submit(box);
  expect(box.textContent).toContain("请填写账号");
  expect(calls).toEqual([]);
  fill(box, 'input[type="text"]', DID);
  await submit(box);
  expect(calls).toEqual([`${DID} true`]);
  expect((box.querySelector('input[type="password"]') as HTMLInputElement).value).toBe("");
  expect(went).toEqual(["/"]);
});

test("设置's 身份 says PLC 注册 · 未注册 only while the directory lacks the identity, and asks for the recovery key when pressed", async () => {
  const saved: Person = { ...unsaved, recovery: "saved" };
  const section = (state: "registered" | "unregistered", need: () => void): ReactNode => (
    <IdentitySection
      {...standardKit()}
      usePerson={hookOf(saved)}
      useRegistration={hookOf({ state })}
      need={need}
      recoveryKey={() => undefined}
      confirm={async () => "no-match"}
      signOutRefusal={() => undefined}
      signOut={async () => undefined}
      copy={async () => true}
      remember={() => {}}
      garden={() => {}}
      section="me"
      place="pane"
      sub=""
      home="/settings/hall"
      t={t}
    />
  );
  const plc = (box: HTMLElement) => [...box.querySelectorAll("button")].find((b) => b.textContent?.startsWith("PLC 注册"));
  expect(plc(await draw(section("registered", () => {})))).toBeUndefined();
  const need = vi.fn();
  const row = plc(await draw(section("unregistered", need)));
  expect(row?.textContent).toBe("PLC 注册未注册›");
  act(() => row?.click());
  expect(need).toHaveBeenCalledTimes(1);
});
