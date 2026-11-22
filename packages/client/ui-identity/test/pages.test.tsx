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
const { VerifyCard } = await import("../src/client/verify.tsx");
const { SAVE_ASKED } = await import("../src/client/remember.tsx");
const { CreatePage } = await import("../src/client/create.tsx");
const { RecoverPage } = await import("../src/client/recover.tsx");
const { IdentitySection } = await import("../src/client/section.tsx");

const t = domain("pol-identity");
const DID = "did:zu:bc57kuynij5us2z5llvflxqm";
const KEY = recoveryText({ curve: "p256", secret: randomRotationSecret("p256") });
const unsaved: Person = { did: DID, name: "lin", handle: null, publicKey: "z6Mk", recovery: "unsaved", due: false, snooze: true };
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

/** A device keeping the key, saved once it is typed back whole (person.ts confirm, without the keys). */
function keeping() {
  let saved = 0;
  let later = 0;
  const typed: string[] = [];
  return {
    typed,
    saved: () => saved,
    later: () => later,
    recoveryKey: () => KEY,
    confirm: async (text: string): Promise<RecoveryCheck> => {
      typed.push(text);
      if (text.trim() === "") return "empty";
      if (text.replace(/\s+/g, "") !== KEY) return "no-match";
      saved++;
      return "saved";
    },
    putOff: async (): Promise<void> => void later++,
  };
}

/** Chrome's way to be asked to keep a password (remember.tsx), for as long as `run` takes; what it was asked. */
async function inChrome(run: () => Promise<void>): Promise<{ id: string; password: string; name?: string }[]> {
  const asked: { id: string; password: string; name?: string }[] = [];
  class PasswordCredential {
    readonly data: { id: string; password: string; name?: string };
    constructor(data: { id: string; password: string; name?: string }) {
      this.data = data;
    }
  }
  const store = async (c: PasswordCredential) => void asked.push(c.data);
  Object.assign(globalThis, { PasswordCredential });
  Object.defineProperty(navigator, "credentials", { value: { store }, configurable: true });
  try {
    await run();
  } finally {
    delete (globalThis as { PasswordCredential?: unknown }).PasswordCredential;
    delete (navigator as { credentials?: unknown }).credentials;
  }
  return asked;
}

/** Presses a form's submit button as a person does: whether the page kept the form from being sent. */
const send = async (form: HTMLFormElement): Promise<boolean> => {
  const event = new Event("submit", { bubbles: true, cancelable: true });
  await act(async () => void form.dispatchEvent(event));
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 400))));
  await flush();
  return event.defaultPrevented;
};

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
      useUpgraded={hookOf(false)}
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
  expect(box.textContent).toContain(`账号 lin · ${DID}`);
  // What a password manager saves from: the DID and the key, in fields it reads (not read-only). Safari has no way to
  // be asked: the form really goes, to about:blank in its own hidden frame, so the page stays; then the next step,
  // and nothing says it was saved.
  const form = box.querySelector("form") as HTMLFormElement;
  expect((form.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(`lin · ${DID}`);
  const pw = form.querySelector('input[type="password"][autocomplete="new-password"]') as HTMLInputElement;
  expect(pw.value).toBe(KEY);
  expect(pw.readOnly).toBe(false);
  expect(form.method).toBe("post");
  expect(form.getAttribute("action")).toBe("about:blank");
  expect(form.querySelector(`iframe[name="${form.target}"]`)).not.toBeNull();
  expect(await send(form)).toBe(false);
  // It stays, and takes no focus, so the browser's question stays open (Chrome folds it away when the page moves on);
  // it says what to do, and what to do when no question came. 下一步 goes on.
  expect(box.textContent).toContain("保存你的恢复密钥");
  expect(box.querySelector(".id-status")?.textContent).toBe(SAVE_ASKED);
  expect(box.textContent).not.toContain("已保存到密码管理器");
  await press(box, "下一步");
  expect(box.textContent).toContain("确认你的恢复密钥");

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
  // The old version's key, from the same password manager: said as such.
  fill(box, check, "sibian-key-1:7Kq2abcdefghijkmnopqrstuvwxyz123456789ABCDEFGH");
  await submit(box);
  expect(box.textContent).toContain("这是原来的恢复密钥，已经不再使用。请填新的那一把（p256 开头）。");
  fill(box, check, ` ${KEY.slice(0, 20)}\n${KEY.slice(20)} `);
  await submit(box);
  expect(device.saved()).toBe(1);
  // Saved: how to keep it, then 完成 ends it.
  expect(box.textContent).toContain("恢复密钥已保存");
  expect(box.textContent).toContain("任何人问你要，都不要给");
  expect(done).toBe(0);
  await press(box, "完成");
  expect(done).toBe(1);
});

test("保存到密码管理器 in Chrome asks the browser outright to keep the key under the DID, and the form does not go", async () => {
  const device = keeping();
  let sent: boolean | undefined;
  const asked = await inChrome(async () => {
    const box = await draw(
      <KeyPage
        {...standardKit()}
        {...chrome}
        sub=""
        usePerson={hookOf(unsaved)}
        useReady={hookOf(true)}
        useUpgraded={hookOf(false)}
        recoveryKey={device.recoveryKey}
        confirm={device.confirm}
        done={() => {}}
        copy={async () => true}
        paste={async () => undefined}
        t={t}
      />,
    );
    await press(box, "查看恢复密钥");
    sent = !(await send(box.querySelector("form") as HTMLFormElement));
    expect(box.querySelector(".id-status")?.textContent).toBe(SAVE_ASKED);
  });
  expect(asked).toEqual([{ id: `lin · ${DID}`, password: KEY }]);
  expect(sent).toBe(false);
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
      useUpgraded={hookOf(false)}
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

test("the card over the desktop: 我已保存 counts the key saved only when it is typed back whole; not on another page, not once saved", async () => {
  expect((await draw(card(keeping(), "shell.notes"))).querySelector(".save-remind")).toBeNull();
  expect((await draw(card(keeping(), "shell.home", { ...unsaved, recovery: "saved" }))).querySelector(".save-remind")).toBeNull();
  expect((await draw(card(keeping(), "shell.home", { ...unsaved, recovery: "kept", due: true }))).querySelector(".save-remind")).toBeNull();

  const device = keeping();
  const box = await draw(card(device));
  expect(box.textContent).not.toContain(KEY);
  await press(box, "显示");
  expect(box.textContent).toContain(KEY);
  expect(box.textContent).toContain(DID);
  await press(box, "我已保存");
  const form = box.querySelector("form.id-back") as HTMLFormElement;
  expect(form.hidden).toBe(false);
  expect((form.querySelector('input[type="password"]') as HTMLInputElement).placeholder).toBe("粘贴或输入完整的恢复密钥");
  for (const wrong of ["abcdef", KEY.slice(-6)]) {
    fill(box, 'input[autocomplete="current-password"]', wrong);
    await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    await flush();
    expect(box.textContent).toContain("恢复密钥不匹配");
  }
  expect(device.saved()).toBe(0);
  fill(box, 'input[autocomplete="current-password"]', ` ${KEY}\n`);
  await act(async () => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await flush();
  expect(device.saved()).toBe(1);
  // 未找到恢复密钥？ is a way back to the key, shown again.
  const again = await draw(card(keeping()));
  await press(again, "我已保存");
  await press(again, "未找到恢复密钥？");
  expect(again.textContent).toContain(KEY);
  expect(again.querySelector("form.id-back")).toBeNull();
  // 存到密码管理器 on the card asks Chrome too, under the DID and the person's name.
  const asked = await inChrome(async () => {
    const box3 = await draw(card(keeping()));
    await send(box3.querySelector("form") as HTMLFormElement);
    expect(box3.textContent).toContain(SAVE_ASKED);
    expect(box3.querySelector("form.id-back")).toBeNull();
  });
  expect(asked).toEqual([{ id: `lin · ${DID}`, password: KEY, name: "lin" }]);
});

test("验证你的恢复密钥, after Signal's: the card asks; the sheet says whose key, passes the right key by itself, says a wrong one, and 忘记密钥？ saves the kept copy again", async () => {
  const due: Person = { ...unsaved, handle: "lin.city.test", recovery: "kept", due: true };
  const device = keeping();
  const toasts: string[] = [];
  const verify = (person: Person | undefined, page = "shell.home"): ReactNode => {
    const at = { app: null, rest: "", missing: null, path: "/", search: "", hash: "", from: undefined, move: 1, moved: true, y: 0 };
    return (
      <VerifyCard
        {...standardKit({ toast: (text: string) => void toasts.push(text) })}
        words={words}
        usePanelInfo={hookOf({ ...at, activePanelId: page })}
        usePerson={hookOf(person)}
        recoveryKey={device.recoveryKey}
        confirm={device.confirm}
        later={device.putOff}
        copy={async () => true}
        site="city.test"
        t={t}
      />
    );
  };
  // Only when it is due, on the desktop, on the device that keeps the key.
  expect((await draw(verify({ ...due, due: false }))).querySelector(".verify-card")).toBeNull();
  expect((await draw(verify(due, "shell.notes"))).querySelector(".verify-card")).toBeNull();
  expect((await draw(verify({ ...unsaved, due: true }))).querySelector(".verify-card")).toBeNull();

  const box = await draw(verify(due));
  expect(box.querySelector(".verify-card")?.textContent).toBe("验证你的恢复密钥我们偶尔会请你验证一次，确保你还能找到它。稍后再说验证");
  expect(box.textContent).not.toContain(KEY);
  await press(box, "稍后再说");
  expect(device.later()).toBe(1);
  expect(toasts).toEqual(["我们会在一周后再问你。"]);
  // 稍后再说 once: the next time it asks, 验证 alone.
  const again = await draw(verify({ ...due, snooze: false }));
  expect([...again.querySelectorAll(".verify-card button")].map((b) => b.textContent)).toEqual(["验证"]);

  await press(box, "验证");
  const sheet = document.querySelector(".verify-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("输入你的恢复密钥");
  expect(sheet.textContent).toContain("从密码管理器填入，或者粘贴。");
  // Whose key: the handle in this city, as the Zu protocol writes it.
  expect(sheet.querySelector(".verify-who")?.textContent).toBe("lin.city.testzu://lin.city.test");
  // What the password manager matches by: the handle and the DID.
  expect((sheet.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(`lin.city.test · ${DID}`);
  const field = sheet.querySelector('input[autocomplete="current-password"]') as HTMLInputElement;
  const type = async (text: string): Promise<void> => {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  };
  // Part of it says nothing yet; a wrong one, whole, is said; 验证 on an empty field asks for it.
  await type(KEY.slice(0, 10));
  expect(sheet.querySelector(".verify-said")?.textContent).toBe("");
  await type(`${KEY.slice(0, -1)}x`);
  expect(sheet.querySelector(".verify-said")?.textContent).toBe("恢复密钥不正确");
  expect(device.saved()).toBe(0);

  // 忘记密钥？: the copy kept here, and the way to save it again; then back to fill it in.
  await act(async () => [...sheet.querySelectorAll("button")].find((b) => b.textContent === "忘记密钥？")?.click());
  await flush();
  const lost = document.querySelector(".verify-sheet") as HTMLElement;
  expect(lost.querySelector(".ui-sheet-title")?.textContent).toBe("这台设备上还有一份");
  expect(lost.querySelector(".verify-key")?.textContent).toBe(KEY);
  const asked = await inChrome(async () => {
    await send(lost.querySelector("form") as HTMLFormElement);
  });
  expect(asked).toEqual([{ id: `lin.city.test · ${DID}`, password: KEY, name: "lin" }]);
  // The sheet stays as it is, so the browser's question stays open, and says what to do; then back to fill it in.
  expect(lost.querySelector(".ui-sheet-title")?.textContent).toBe("这台设备上还有一份");
  expect(lost.textContent).toContain(SAVE_ASKED);
  await act(async () => [...lost.querySelectorAll("button")].find((b) => b.textContent === "存好了，去验证")?.click());
  await flush();
  const back = document.querySelector(".verify-sheet") as HTMLElement;
  expect(back.querySelector(".ui-sheet-title")?.textContent).toBe("输入你的恢复密钥");

  // The whole key, pasted or filled in: it passes by itself, and the sheet goes.
  const right = back.querySelector('input[autocomplete="current-password"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(right, KEY);
    right.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
  expect(device.saved()).toBe(1);
  expect(toasts.at(-1)).toBe("恢复密钥正确。请妥善保管。");
  expect(document.querySelector(".verify-sheet")).toBeNull();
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

test("设置's 恢复密钥 on the device that keeps it: 已保存, shown and saved again at will; 退出 asks for it first", async () => {
  const kept: Person = { ...unsaved, recovery: "kept" };
  const went: string[] = [];
  const page = (sub: string, refusal?: string): ReactNode => (
    <IdentitySection
      {...standardKit({ go: (to: string) => void went.push(to) })}
      usePerson={hookOf(kept)}
      useRegistration={hookOf({ state: "registered" as const })}
      need={() => {}}
      recoveryKey={() => KEY}
      confirm={async () => "saved"}
      signOutRefusal={() => refusal}
      signOut={async () => refusal}
      copy={async () => true}
      garden={() => {}}
      section="me"
      place="pane"
      sub={sub}
      home="/settings/hall"
      t={t}
    />
  );
  const key = await draw(page("key"));
  expect(key.textContent).toContain("已保存");
  expect(key.textContent).toContain("本机也留着一份，忘了可以在这里再看、再存。");
  expect(key.textContent).not.toContain(KEY);
  await press(key, "显示恢复密钥");
  expect(key.textContent).toContain(KEY);
  const asked = await inChrome(async () => {
    await send(key.querySelector("form") as HTMLFormElement);
  });
  expect(asked).toEqual([{ id: `lin · ${DID}`, password: KEY, name: "lin" }]);
  expect(went).toEqual([]);
  expect(key.textContent).toContain(SAVE_ASKED);
  // The check is open to a kept key too.
  const check = await draw(page("key/check"));
  expect(check.textContent).toContain("从密码管理器填入刚存的恢复密钥。");
  // 退出: refused until it is filled back, with the way to do so.
  const overview = await draw(page("", "退出前请先核对一次恢复密钥：退出后本机不再留着它"));
  expect(overview.textContent).toContain("已保存");
  await press(overview, "从本机退出…");
  expect(overview.textContent).toContain("退出前请先核对一次恢复密钥：退出后本机不再留着它");
  expect(overview.querySelector('a[href="/settings/hall/me/key/check"]')?.textContent).toBe("核对恢复密钥");
});
