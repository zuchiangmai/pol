// @vitest-environment happy-dom

import { type CardAvatar, cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { Me } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { randomRotationSecret } from "@pol/zu";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { SheetTools } from "../src/client/keeping.tsx";
import type { MakePhase } from "../src/create.ts";
import type { Person, RecoveryCheck } from "../src/model.ts";
import { recoverModel } from "../src/recover.ts";
import { recoveryText, sheetText } from "../src/recovery.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const { IdentityButton } = await import("../src/client/button.tsx");
const { KeyPage } = await import("../src/client/key.tsx");
const { SaveCard } = await import("../src/client/save-card.tsx");
const { VerifyCard } = await import("../src/client/verify.tsx");
const { CreatePage } = await import("../src/client/create.tsx");
const { DonePage, JoinPage } = await import("../src/client/join.tsx");
const { CityLoginPage } = await import("../src/client/city.tsx");
const { ReceivePage } = await import("../src/client/receive.tsx");
const { RecoverPage } = await import("../src/client/recover.tsx");
const { IdentitySection } = await import("../src/client/section.tsx");
const { MeSheet } = await import("../src/client/me.tsx");
const { isEmbeddedBrowser, saveReturnTo, consumeReturnTo } = await import("../src/start.ts");

const t = domain("pol-identity");
const DID = "did:zu:bc57kuynij5us2z5llvflxqm";
const KEY = recoveryText({ curve: "p256", secret: randomRotationSecret("p256") });
const unsaved: Person = {
  did: DID,
  name: "lin",
  handle: null,
  publicKey: "z6Mk",
  recovery: "unsaved",
  due: false,
  snooze: true,
  checked: null,
};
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

test("the home button opens the account sheet with an avatar or a fallback mark", async () => {
  const openMe = vi.fn();
  const avatar: CardAvatar = { file: { hash: "bafkreiavatar", mime: "image/webp", size: 12 } };
  const show = async (picture?: CardAvatar) => {
    const kit = standardKit({
      useMe: hookOf<Me>({ did: DID }),
      useFile: (cid) => (cid ? `blob:${cid}` : undefined),
      useAvatar: ((_did: string, pick?: unknown) => (typeof pick === "function" ? pick(picture) : picture)) as Parameters<
        typeof IdentityButton
      >[0]["useAvatar"],
    });
    return draw(
      <IdentityButton
        useFactorySlot={() => () => null}
        {...kit}
        kernel={words.kernel}
        hall={words.hall}
        login={vi.fn()}
        signup={vi.fn()}
        openMe={openMe}
        t={domain("pol-shell")}
      />,
    );
  };
  const withAvatar = await show(avatar);
  expect(withAvatar.querySelector(".me-btn img.ui-avatar")?.getAttribute("src")).toBe("blob:bafkreiavatar");
  const withSigil = await show();
  expect(withSigil.querySelector(".me-btn img.ui-avatar")).toBeNull();
  expect(withSigil.querySelector(".me-btn svg.sigil")).not.toBeNull();
  const mark = withSigil.querySelector<HTMLButtonElement>(".me-btn");
  expect(mark?.getAttribute("aria-label")).toBe("身份");
  await act(async () => mark?.click());
  expect(openMe).toHaveBeenCalledOnce();
});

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

function tools(read: (file: Blob) => string | undefined = () => undefined) {
  const made: string[] = [];
  const shared: string[] = [];
  const value: SheetTools = {
    site: "city.test",
    make: async (p, key) => {
      made.push(`${p.did} ${key === KEY}`);
      return new Blob(["png"], { type: "image/png" });
    },
    fileName: (p) => `恢复单-${p.name}.png`,
    canShare: () => true,
    share: async (_blob, name) => void shared.push(name),
    read: async (file) => read(file),
  };
  return { value, made, shared };
}

const copier = () => {
  const copied: string[] = [];
  return {
    copied,
    copy: async (text: string) => {
      copied.push(text);
      return true;
    },
  };
};

const choose = async (root: ParentNode): Promise<void> => {
  const input = root.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new Blob(["picture"], { type: "image/png" })], configurable: true });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
  await flush();
};

const keyPage = (
  over: {
    device?: ReturnType<typeof keeping>;
    tools?: SheetTools;
    copy?: (text: string) => Promise<boolean>;
    upgraded?: boolean;
    done?: () => void;
  } = {},
): ReactNode => {
  const device = over.device ?? keeping();
  return (
    <KeyPage
      {...standardKit()}
      {...chrome}
      sub=""
      usePerson={hookOf(unsaved)}
      useReady={hookOf(true)}
      useUpgraded={hookOf(over.upgraded ?? false)}
      useJoining={hookOf(false)}
      recoveryKey={device.recoveryKey}
      confirm={device.confirm}
      done={over.done ?? (() => {})}
      copy={over.copy ?? (async () => true)}
      paste={async () => undefined}
      sheet={over.tools ?? tools().value}
      t={t}
    />
  );
};

test("保存恢复密钥 through the password manager: two crisp steps (save directly, then verify), no extra lecture screens", async () => {
  const device = keeping();
  const { copied, copy } = copier();
  const toasts: string[] = [];
  let done = 0;
  const box = await draw(
    <KeyPage
      {...standardKit({ toast: (text: string) => void toasts.push(text) })}
      {...chrome}
      sub=""
      usePerson={hookOf(unsaved)}
      useReady={hookOf(true)}
      useUpgraded={hookOf(false)}
      useJoining={hookOf(false)}
      recoveryKey={device.recoveryKey}
      confirm={device.confirm}
      done={() => void done++}
      copy={copy}
      paste={async () => undefined}
      sheet={tools().value}
      t={t}
    />,
  );
  expect(box.textContent).toContain("换设备或设备丢失时，只有它能找回你的账号。");
  const ways = [...box.querySelectorAll(".kp-way")];
  expect(ways.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
    ["密码管理器", "true"],
    ["恢复单图片", "false"],
  ]);
  expect(box.textContent).not.toContain("推荐");
  expect(box.querySelector(".kp-key")?.textContent?.replace(/\s+/g, "")).toBe(KEY);
  expect(box.querySelector(".kp-fill")?.textContent).toContain("city.test");
  expect(box.querySelector(".kp-fill")?.textContent).toContain(`lin · ${DID}`);
  const next = () => [...box.querySelectorAll("button")].find((b) => b.textContent === "我已存好") as HTMLButtonElement;
  expect(next().disabled).toBe(true);
  await press(box, "复制密钥");
  expect(copied).toEqual([KEY]);
  expect(box.textContent).toContain("已复制");
  expect(next().disabled).toBe(false);
  await press(box, "我已存好");
  expect(box.textContent).toContain("确认存好了");
  expect((box.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(`lin · ${DID}`);
  const field = 'input[autocomplete="current-password"]';
  await submit(box);
  expect(box.textContent).toContain("请填入恢复密钥");
  fill(box, field, "sibian-key-1:7Kq2abcdefghijkmnopqrstuvwxyz123456789ABCDEFGH");
  await submit(box);
  expect(box.textContent).toContain("这是原来的恢复密钥，已经不再使用。请用新的那一把（p256 开头）。");
  fill(box, field, KEY.slice(-6));
  await submit(box);
  expect(box.textContent).toContain("恢复密钥不匹配");
  fill(box, field, ` ${KEY.slice(0, 20)}\n${KEY.slice(20)} `);
  await submit(box);
  expect(device.saved()).toBe(1);
  expect(toasts).toEqual(["恢复密钥已确认"]);
  expect(done).toBe(1);
});

test("保存恢复密钥 as a picture: the 恢复单 shown on first screen, saved by the share sheet, then chosen back and its QR code read", async () => {
  const device = keeping();
  let done = 0;
  const sheet = tools((file) => (file.size > 0 ? sheetText(DID, KEY) : undefined));
  const box = await draw(keyPage({ device, tools: sheet.value, done: () => void done++ }));
  await press(box, "恢复单图片");
  expect(box.querySelector(".kp-sheet img")).not.toBeNull();
  expect(sheet.made).toEqual([`${DID} true`]);
  const save = box.querySelector("a.kp-save") as HTMLAnchorElement;
  expect(save.getAttribute("download")).toBe("恢复单-lin.png");
  await act(async () => save.click());
  await flush();
  expect(sheet.shared).toEqual(["恢复单-lin.png"]);
  await press(box, "我已存好");
  expect(box.querySelector('.kp-way[aria-pressed="true"]')?.textContent).toBe("恢复单图片");
  await choose(box);
  expect(device.saved()).toBe(1);
  expect(done).toBe(1);
});

test("a picture that is not this identity's 恢复单 is said to be so", async () => {
  const other = tools(() => sheetText("did:zu:otherotherotherotherot", KEY));
  const box = await draw(keyPage({ tools: other.value }));
  await press(box, "恢复单图片");
  await press(box, "我已长按保存");
  await choose(box);
  expect(box.textContent).toContain("这张恢复单是另一个身份的。");
  const none = tools(() => undefined);
  const box2 = await draw(keyPage({ tools: none.value }));
  await press(box2, "恢复单图片");
  await press(box2, "我已长按保存");
  await choose(box2);
  expect(box2.textContent).toContain("这张图里没有找到恢复单的二维码。");
});

test("after an upgrade the screens speak of the new key, and say the old version's is no longer used", async () => {
  const box = await draw(keyPage({ upgraded: true }));
  expect(box.textContent).toContain("你的新恢复密钥");
  expect(box.textContent).toContain("原来的恢复密钥不再使用");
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
      useJoining={hookOf(false)}
      recoveryKey={() => undefined}
      confirm={async () => "saved"}
      done={() => void done++}
      copy={async () => true}
      paste={async () => undefined}
      sheet={tools().value}
      t={t}
    />,
  );
  await press(box, "继续");
  expect(done).toBe(1);
});

test("the card over the desktop: while the key is not shown kept, 保存恢复密钥 opens its screens; not on another page, not once kept", async () => {
  const at = { app: null, rest: "", missing: null, path: "/", search: "", hash: "", from: undefined, move: 1, moved: true, y: 0 };
  let opened = 0;
  const card = (page = "shell.home", person: Person | undefined = unsaved): ReactNode => (
    <SaveCard
      {...standardKit()}
      words={words}
      usePanelInfo={hookOf({ ...at, activePanelId: page })}
      usePerson={hookOf(person)}
      save={() => void opened++}
      t={t}
    />
  );
  expect((await draw(card("shell.notes"))).querySelector(".save-remind")).toBeNull();
  expect((await draw(card("shell.home", { ...unsaved, recovery: "kept" }))).querySelector(".save-remind")).toBeNull();
  const box = await draw(card());
  expect(box.textContent).not.toContain(KEY);
  await press(box, "保存恢复密钥");
  expect(opened).toBe(1);
});

test("验证你的恢复密钥, after Signal's: the card asks; the sheet brings the key back from the password manager or the picture; 忘记密钥？ keeps it again", async () => {
  const due: Person = { ...unsaved, handle: "lin.city.test", recovery: "kept", due: true };
  const device = keeping();
  const sheet = tools(() => sheetText(DID, KEY));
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
        paste={async () => undefined}
        sheet={sheet.value}
        site="city.test"
        t={t}
      />
    );
  };
  expect((await draw(verify({ ...due, due: false }))).querySelector(".verify-card")).toBeNull();
  expect((await draw(verify(due, "shell.notes"))).querySelector(".verify-card")).toBeNull();
  expect((await draw(verify({ ...unsaved, due: true }))).querySelector(".verify-card")).toBeNull();

  const box = await draw(verify(due));
  expect(box.querySelector(".verify-card")?.textContent).toBe("验证你的恢复密钥我们偶尔会请你验证一次，确保你还能找到它。稍后再说验证");
  await press(box, "稍后再说");
  expect(device.later()).toBe(1);
  expect(toasts).toEqual(["我们会在一周后再问你。"]);
  const again = await draw(verify({ ...due, snooze: false }));
  expect([...again.querySelectorAll(".verify-card button")].map((b) => b.textContent)).toEqual(["验证"]);

  await press(box, "验证");
  const sheetBox = document.querySelector(".verify-sheet") as HTMLElement;
  expect(sheetBox.querySelector(".ui-sheet-title")?.textContent).toBe("输入你的恢复密钥");
  expect(sheetBox.querySelector(".verify-who")?.textContent).toBe("lin.city.testzu://lin.city.test");
  await press(sheetBox, "密码管理器");
  expect((sheetBox.querySelector('input[autocomplete="username"]') as HTMLInputElement).value).toBe(`lin.city.test · ${DID}`);
  await press(sheetBox, "忘记密钥？");
  const lost = document.querySelector(".verify-sheet") as HTMLElement;
  expect(lost.querySelector(".ui-sheet-title")?.textContent).toBe("这台设备上还有一份");
  expect(lost.querySelector(".kp-key")?.textContent?.replace(/\s+/g, "")).toBe(KEY);
  await press(lost, "存好了，去验证");
  const back = document.querySelector(".verify-sheet") as HTMLElement;
  await press(back, "恢复单图片");
  await choose(back);
  expect(device.saved()).toBe(1);
  expect(toasts.at(-1)).toBe("恢复密钥正确。请妥善保管。");
  expect(document.querySelector(".verify-sheet")).toBeNull();
});

test("新建身份 asks the city whether the handle is free, makes it only then, ticks off each part, and says why it was not made", async () => {
  const asked: string[] = [];
  const made: string[] = [];
  const went: string[] = [];
  let answer: "free" | "taken" | "unknown" = "unknown";
  let make: (name: string, progress?: (phase: MakePhase) => void) => Promise<string> = async (name, progress) => {
    made.push(name);
    progress?.("keys");
    progress?.("directory");
    progress?.("name");
    return "/new/key";
  };
  const open = async () => {
    const box = await draw(
      <CreatePage
        {...standardKit({ go: (to: string) => void went.push(to) })}
        {...chrome}
        sub=""
        usePerson={hookOf(undefined)}
        useReady={hookOf(true)}
        useReserved={hookOf("")}
        useReservedCard={hookOf("")}
        isHandle={(name: string) => /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/.test(name)}
        check={async (name: string) => {
          asked.push(name);
          return answer;
        }}
        make={(name: string, progress?: (phase: MakePhase) => void) => make(name, progress)}
        t={t}
      />,
    );
    const field = (): HTMLInputElement => box.querySelector("input") as HTMLInputElement;
    const button = (): HTMLButtonElement => box.querySelector('button[type="submit"]') as HTMLButtonElement;
    const type = async (value: string): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), value);
        field().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
      await flush();
    };
    return { box, field, button, type };
  };
  let { box, field, button, type } = await open();
  expect([...box.querySelectorAll(".jr-names li")].map((li) => li.textContent)).toEqual(["名字", "创建", "恢复密钥", "入城"]);
  await type("A!");
  expect(box.textContent).toContain("2 到 32 位：小写字母、数字、-");
  expect(asked).toEqual([]);
  await type("Lin ");
  expect(asked).toEqual(["lin"]);
  expect(button().disabled).toBe(true);
  const firstSigil = box.querySelector(".jr-mark svg")?.outerHTML;
  expect(box.querySelector(".jr-name")?.textContent).toBe("lin");
  await submit(box);
  expect(made).toEqual([]);
  answer = "taken";
  await type("lin2");
  expect(box.querySelector(".jr-mark svg")?.outerHTML).toBe(firstSigil);
  expect(box.textContent).toContain("这个名字已被使用，请换一个。");
  expect(button().disabled).toBe(true);
  answer = "free";
  await type("lin3");
  expect(box.textContent).toContain("可以使用");
  expect(button().disabled).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), "lin34");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(box.textContent).toContain("正在检查…");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field(), "lin3");
    field().dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button().disabled).toBe(false);
  expect(box.textContent).toContain("可以使用");
  await submit(box);
  expect(made).toEqual(["lin3"]);
  expect(box.textContent).toContain("正在创建你的账号");
  expect([...box.querySelectorAll(".jr-row")].map((r) => r.getAttribute("data-state"))).toEqual(["done", "done", "done"]);
  expect(box.textContent).toContain("@lin3");
  await vi.waitFor(() => expect(went).toEqual(["/new/key"]));

  ({ box, field, button, type } = await open());
  make = async () => Promise.reject(Object.assign(new Error("Failed to fetch"), { made: false, word: undefined, why: "Failed to fetch" }));
  await type("lin4");
  await submit(box);
  expect(box.textContent).toContain("没有建成：Failed to fetch");
  expect(field().disabled).toBe(false);
  expect(button().textContent).toBe("继续");
  make = async () => Promise.reject(Object.assign(new Error("deny"), { made: true, word: "deny", why: "deny" }));
  await type("lin5");
  await submit(box);
  expect(box.textContent).toContain("这个名字已被使用，请换一个。");
  expect(button().textContent).toBe("继续");
});

test("CreatePage shows an explicit offline notice while disconnected and re-checks the typed handle automatically once link returns up", async () => {
  const { cell } = await import("@pol/app-kit/source");
  const linkCell = cell<"up" | "retrying" | "down">("down");

  const checked: string[] = [];
  const box = await draw(
    <CreatePage
      {...standardKit({ useLink: hookOf(linkCell) })}
      {...chrome}
      sub=""
      usePerson={hookOf(undefined)}
      useReady={hookOf(true)}
      useReserved={hookOf("")}
      useReservedCard={hookOf("")}
      isHandle={(name: string) => /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/.test(name)}
      check={async (name: string) => {
        checked.push(name);
        return linkCell.getSnapshot() === "down" ? "unknown" : "free";
      }}
      make={async () => "/new/key"}
      t={t}
    />,
  );
  const field = box.querySelector("input") as HTMLInputElement;
  const button = box.querySelector('button[type="submit"]') as HTMLButtonElement;

  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "vis01");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 400)));
  await flush();

  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe("继续 · 要联网");
  expect(box.textContent).toContain("暂时连不上本城，联网后将自动检查");

  await act(async () => {
    linkCell.set("up");
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  await flush();

  expect(checked).toContain("vis01");
  expect(box.textContent).toContain("可以使用");
  expect(button.disabled).toBe(false);
  expect(button.textContent).toBe("继续");
});

test("用恢复密钥登录 says what is missing before it asks anything, shows whose identity it is with what happens to the other devices, and ends with 欢迎回来", async () => {
  const calls: string[] = [];
  const went: string[] = [];
  const model = recoverModel({ log: async () => [], submit: async () => {}, resolveName: async () => undefined, keep: async () => {} });
  const box = await draw(
    <RecoverPage
      {...standardKit({ go: (to: string) => void went.push(to) })}
      {...chrome}
      sub=""
      check={model.check}
      find={model.find}
      recover={async (account: string, key: string) => void calls.push(`${account} ${key === KEY}`)}
      readSheet={async () => sheetText(DID, KEY)}
      t={t}
    />,
  );
  await submit(box);
  expect(box.textContent).toContain("请填入恢复密钥");
  fill(box, 'input[type="password"]', "p256:wrong");
  await submit(box);
  expect(box.textContent).toContain("恢复密钥有一位字符不正确，请核对");
  fill(box, 'input[type="password"]', KEY);
  await submit(box);
  expect(box.textContent).toContain("请填写账号");
  fill(box, 'input[type="text"]', "nobody");
  await submit(box);
  await vi.waitFor(() => expect(box.textContent).toContain("找不到这个句柄的身份"));
  expect(calls).toEqual([]);
  fill(box, 'input[type="text"]', DID);
  await submit(box);
  await vi.waitFor(() => expect(box.textContent).toContain("登录这个身份？"));
  expect(box.textContent).toContain("将为这台设备添加一把新钥匙，你已登录的其他设备不受影响。");
  expect(box.textContent).not.toContain("其他设备上的登录会退出");
  expect(calls).toEqual([]);
  const login = [...box.querySelectorAll("button")].find((b) => b.textContent === "是我，登录") as HTMLButtonElement;
  await act(async () => login.click());
  await flush();
  expect(calls).toEqual([`${DID} true`]);
  await vi.waitFor(() => expect(box.textContent).toContain("欢迎回来"));
  expect([...box.querySelectorAll(".jr-row")].map((r) => r.getAttribute("data-row"))).toEqual(["identity", "city"]);
  expect(box.textContent).toContain("你已登录的其他设备照常可以用。");
  const enter = [...box.querySelectorAll("button")].find((b) => b.textContent === "进入桌面") as HTMLButtonElement;
  act(() => enter.click());
  expect(went).toEqual(["/"]);
});

test("用恢复密钥登录 with the 恢复单 picture: the account and the key come from its QR code", async () => {
  const calls: string[] = [];
  const model = recoverModel({ log: async () => [], submit: async () => {}, resolveName: async () => undefined, keep: async () => {} });
  const box = await draw(
    <RecoverPage
      {...standardKit()}
      {...chrome}
      sub=""
      check={model.check}
      find={model.find}
      recover={async (account: string, key: string) => void calls.push(`${account} ${key === KEY}`)}
      readSheet={async () => sheetText(DID, KEY)}
      t={t}
    />,
  );
  const way = [...box.querySelectorAll(".kp-ways button")].find((b) => b.textContent === "恢复单图片") as HTMLButtonElement;
  act(() => way.click());
  const go = box.querySelector('button[type="submit"]') as HTMLButtonElement;
  expect(go.disabled).toBe(true);
  const input = box.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new Blob(["picture"])], configurable: true });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await flush();
  expect(box.textContent).toContain("已从恢复单读出账号和恢复密钥。");
  await submit(box);
  await vi.waitFor(() => expect(box.textContent).toContain("登录这个身份？"));
  const login = [...box.querySelectorAll("button")].find((b) => b.textContent === "是我，登录") as HTMLButtonElement;
  await act(async () => login.click());
  await flush();
  expect(calls).toEqual([`${DID} true`]);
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
      signOut={async () => undefined}
      removeAccount={async () => undefined}
      copy={async () => true}
      paste={async () => undefined}
      sheet={tools().value}
      words={words}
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

test("设置's 恢复密钥 and account actions: key hidden once kept, 退出登录 needs no recovery key, 从本机移除此账户 confirms without re-entering a saved key", async () => {
  const kept: Person = { ...unsaved, recovery: "kept", checked: Date.UTC(2026, 10, 22) };
  const went: string[] = [];
  const { copied, copy } = copier();
  const sheet = tools(() => sheetText(DID, KEY));
  const toasts: string[] = [];
  const actions: string[] = [];
  const page = (sub: string, person: Person = kept): ReactNode => (
    <IdentitySection
      {...standardKit({ go: (to: string) => void went.push(to), toast: (text: string) => void toasts.push(text) })}
      usePerson={hookOf(person)}
      useRegistration={hookOf({ state: "registered" as const })}
      need={() => {}}
      recoveryKey={() => KEY}
      confirm={async (text: string) => (text.replace(/\s+/g, "") === KEY ? "saved" : "no-match")}
      signOut={async () => {
        actions.push("signOut");
        return undefined;
      }}
      removeAccount={async (force) => {
        actions.push(`remove:${Boolean(force)}`);
        return undefined;
      }}
      copy={copy}
      paste={async () => undefined}
      sheet={sheet.value}
      words={words}
      section="me"
      place="pane"
      sub={sub}
      home="/settings/hall"
      t={t}
    />
  );
  const key = await draw(page("key"));
  expect(key.querySelector(".kp-state")?.textContent).toContain("你拿得回这把密钥");
  expect(key.querySelector(".kp-state")?.textContent).toContain("上次确认：");
  expect(key.querySelector(".kp-key")?.textContent).not.toContain(KEY.slice(6, 20));
  await press(key, "显示");
  expect(key.querySelector(".kp-key")?.textContent?.replace(/\s+/g, "")).toBe(KEY);
  expect([...key.querySelectorAll(".kp-way-card h4")].map((h) => h.textContent)).toEqual(["存进密码管理器", "保存恢复单图片"]);
  expect(key.querySelector(".kp-way-card.main h4")?.textContent).toBe("存进密码管理器");
  await press(key, "复制密钥");
  expect(copied).toEqual([KEY]);
  expect(key.querySelector("a.kp-save")).not.toBeNull();
  await press(key, "再确认一次");
  expect(went).toEqual(["/settings/hall/me/key/check"]);
  const unsavedPage = await draw(page("key", unsaved));
  expect(unsavedPage.querySelector(".kp-state")?.textContent).toContain("还没确认存好");
  expect(unsavedPage.querySelector(".kp-key")?.textContent?.replace(/\s+/g, "")).toBe(KEY);
  const check = await draw(page("key/check"));
  await press(check, "恢复单图片");
  await choose(check);
  expect(toasts.at(-1)).toBe("确认好了：你拿得回这把密钥。");
  expect(went.at(-1)).toBe("/settings/hall/me/key");
  const overview = await draw(page("", kept));
  await press(overview, "退出登录");
  expect(actions).toEqual(["signOut"]);
  await press(overview, "从本机移除此账户…");
  expect(overview.textContent).not.toContain("核对恢复密钥");
  await press(overview, "确认从本机移除");
  expect(actions).toEqual(["signOut", "remove:false"]);
  const unsavedOverview = await draw(page("", unsaved));
  await press(unsavedOverview, "从本机移除此账户…");
  expect(unsavedOverview.querySelector('.me-confirm a[href="/settings/hall/me/key"]')?.textContent).toBe("先去保存恢复密钥");
  await press(unsavedOverview, "放弃这个身份，直接移除");
  expect(actions).toEqual(["signOut", "remove:false", "remove:true"]);
});

test("设置's 身份 and MeSheet separate 昵称, 句柄 (@handle), and 头像: inline edit without navigating to garden, live handle check, and avatar upload/reset", async () => {
  const personSrc = cell<Person | undefined>({
    ...unsaved,
    nickname: null,
    avatar: null,
    name: "lin",
    recovery: "kept",
    checked: Date.UTC(2026, 10, 22),
  });
  const went: string[] = [];
  const toasts: string[] = [];
  const savedHandles: string[] = [];
  const setInputValue = async (input: HTMLInputElement, value: string): Promise<void> => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    await act(async () => {
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await flush();
  };

  const overview = await draw(
    <IdentitySection
      {...standardKit({
        go: (to: string) => void went.push(to),
        toast: (text: string) => void toasts.push(text),
        useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
      })}
      usePerson={hookOf(personSrc)}
      useRegistration={hookOf({ state: "registered" as const })}
      need={() => {}}
      recoveryKey={() => KEY}
      confirm={async () => "saved"}
      signOut={async () => undefined}
      removeAccount={async () => undefined}
      copy={async () => true}
      paste={async () => undefined}
      sheet={tools().value}
      words={words}
      saveNickname={async (nickname: string) => {
        const cur = personSrc.getSnapshot() as Person;
        personSrc.set({ ...cur, nickname: nickname.trim() || null });
      }}
      saveAvatar={async (bytes: Uint8Array, mime: string) => {
        const cur = personSrc.getSnapshot() as Person;
        personSrc.set({ ...cur, avatar: { file: { hash: `cid-${bytes.length}`, mime, size: bytes.length } } });
      }}
      clearAvatar={async () => {
        const cur = personSrc.getSnapshot() as Person;
        personSrc.set({ ...cur, avatar: null });
      }}
      checkHandle={async (want: string) => (want === "taken" ? "taken" : "free")}
      saveHandle={async (want: string) => {
        savedHandles.push(want);
        const cur = personSrc.getSnapshot() as Person;
        personSrc.set({ ...cur, name: want });
      }}
      section="me"
      place="pane"
      sub=""
      home="/settings/hall"
      t={t}
    />,
  );

  expect(overview.querySelector(".me-nickname")?.textContent).toBe("点击设置昵称");
  expect(overview.querySelector(".me-handle-text")?.textContent).toBe("@lin");

  await press(overview, "点击设置昵称");
  expect(went).toEqual([]);
  const nickIn = overview.querySelector('input[aria-label="昵称"]') as HTMLInputElement;
  expect(nickIn).not.toBeNull();
  await setInputValue(nickIn, "林夏");
  await submit(overview);
  expect(overview.querySelector(".me-nickname")?.textContent).toBe("林夏");
  expect(overview.querySelector(".me-handle-text")?.textContent).toBe("@lin");
  expect(went).toEqual([]);

  await press(overview, "修改");
  const handleIn = overview.querySelector('input[aria-label="句柄"]') as HTMLInputElement;
  expect(handleIn.value).toBe("lin");
  await setInputValue(handleIn, "taken");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(overview.querySelector(".me-handle-hint")?.textContent).toBe("这个句柄已被使用，请换一个。");

  await setInputValue(handleIn, "lin-xia");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 350));
  });
  expect(overview.querySelector(".me-handle-hint")?.textContent).toBe("可以使用");
  await submit(overview);
  expect(savedHandles).toEqual(["lin-xia"]);
  expect(overview.querySelector(".me-handle-text")?.textContent).toBe("@lin-xia");

  const fileInput = overview.querySelector('.me-card input[type="file"]') as HTMLInputElement;
  Object.defineProperty(fileInput, "files", {
    value: [new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" })],
    configurable: true,
  });
  await act(async () => {
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await flush();
  expect(overview.querySelector(".me-avatar-btn img.ui-avatar")?.getAttribute("src")).toBe("blob:cid-4");

  const sheetBox = await draw(
    <MeSheet
      {...standardKit({ useFile: (cid: string) => (cid ? `blob:${cid}` : undefined) })}
      usePerson={hookOf(personSrc)}
      useAccounts={hookOf([])}
      useOpen={hookOf(true)}
      useRegistration={hookOf({ state: "registered" as const })}
      close={() => {}}
      words={words}
      t={t}
    />,
  );
  expect(document.querySelector(".me-sheet-card b")?.textContent).toBe("林夏");
  expect(document.querySelector(".me-sheet-card span span")?.textContent).toBe("@lin-xia · 找回方式、设备");
  expect(document.querySelector(".me-sheet-card img.ui-avatar")?.getAttribute("src")).toBe("blob:cid-4");
  void sheetBox;

  await press(overview, "恢复默认");
  expect(overview.querySelector(".me-avatar-btn img.ui-avatar")).toBeNull();
  expect(overview.querySelector(".me-avatar-btn svg.sigil")).not.toBeNull();
  expect(toasts).toContain("已保存昵称");
  expect(toasts).toContain("已更新句柄");
  expect(toasts).toContain("已更换头像");
  expect(toasts).toContain("已恢复默认头像");
});

test("入城 (/new/join) adapts to held invitations, open cities, manual-review notes, offline fallback, and embedded WebView warnings", async () => {
  expect(isEmbeddedBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0.50")).toBe(true);
  expect(isEmbeddedBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15")).toBe(false);

  saveReturnTo("/events/123?tab=info");
  expect(consumeReturnTo()).toBe("/events/123?tab=info");
  expect(consumeReturnTo()).toBeUndefined();

  const embeddedReceive = await draw(
    <ReceivePage {...standardKit()} {...chrome} embedded sub="" useUpgradable={hookOf(false)} useAccounts={hookOf([])} t={t} />,
  );
  expect(embeddedReceive.textContent).toContain("建议在系统浏览器中打开");

  const actions: string[] = [];
  const went: string[] = [];
  const invited = await draw(
    <JoinPage
      {...standardKit({
        go: (to: string) => void went.push(to),
        useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: false, roles: [] }),
      })}
      {...chrome}
      sub=""
      usePerson={hookOf({ ...unsaved, recovery: "kept" })}
      useReady={hookOf(true)}
      useStanding={hookOf("visitor")}
      useHeldInvite={hookOf({ city: "did:zu:city", inviter: "周屿" })}
      useAdmitMode={hookOf("manual")}
      ask={async () => {
        actions.push("ask");
        return "waiting";
      }}
      claimHeld={async () => {
        actions.push("claimHeld");
        return "resident";
      }}
      invite="/passport"
      leave={() => void actions.push("leave")}
      t={t}
    />,
  );
  expect(invited.textContent).toContain("周屿 邀请你加入本城");
  await press(invited, "接受邀请，立即入城");
  expect(actions).toEqual(["claimHeld"]);
  expect(went).toEqual(["/new/done"]);

  const notes: (string | undefined)[] = [];
  const manual = await draw(
    <JoinPage
      {...standardKit({
        go: (to: string) => void went.push(to),
        useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: false, roles: [] }),
      })}
      {...chrome}
      sub=""
      usePerson={hookOf({ ...unsaved, recovery: "kept" })}
      useReady={hookOf(true)}
      useStanding={hookOf("visitor")}
      useHeldInvite={hookOf(null)}
      useAdmitMode={hookOf("manual")}
      ask={async (note?: string) => {
        notes.push(note);
        return "waiting";
      }}
      invite="/passport"
      leave={() => void actions.push("leave")}
      t={t}
    />,
  );
  const intro = manual.querySelector<HTMLInputElement>('input[aria-label="自我介绍"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(intro, "你好，我是林");
  await act(async () => void intro.dispatchEvent(new Event("input", { bubbles: true })));
  await press(manual, "发送申请");
  expect(notes).toEqual(["你好，我是林"]);

  const offline = await draw(
    <JoinPage
      {...standardKit({
        useLink: hookOf("down"),
        go: (to: string) => void went.push(to),
        useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: false, roles: [] }),
      })}
      {...chrome}
      sub=""
      usePerson={hookOf({ ...unsaved, recovery: "kept" })}
      useReady={hookOf(true)}
      useStanding={hookOf("visitor")}
      useHeldInvite={hookOf(null)}
      useAdmitMode={hookOf("open")}
      ask={async () => "resident"}
      invite="/passport"
      leave={() => void actions.push("leave")}
      t={t}
    />,
  );
  const joinBtn = offline.querySelector<HTMLButtonElement>("button.btn.primary") as HTMLButtonElement;
  expect(joinBtn.disabled).toBe(true);
  expect(joinBtn.textContent).toContain("要联网");
  await press(offline, "先逛逛，以后再加入");
  expect(went.at(-1)).toBe("/new/done");
});

test("sign-up with a reserved visa says the handle is reserved for you and starts the nickname from the visa's card", async () => {
  const madeCalls: { readonly name: string; readonly nickname: string | undefined }[] = [];
  const box = await draw(
    <CreatePage
      {...standardKit({ useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: false, roles: [] }) })}
      {...chrome}
      sub=""
      usePerson={hookOf(undefined)}
      useReady={hookOf(true)}
      useReserved={hookOf("lin")}
      useReservedCard={hookOf("林")}
      isHandle={(name: string) => /^[a-z0-9]{2,32}$/.test(name)}
      check={async () => "free"}
      make={async (name: string, _progress?: (phase: MakePhase) => void, _adding = false, nickname?: string) => {
        madeCalls.push({ name, nickname });
        return "/new/key";
      }}
      t={t}
    />,
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await flush();
  expect(box.querySelector<HTMLInputElement>("#new-handle")?.value).toBe("lin");
  expect(box.querySelector<HTMLInputElement>("#new-nickname")?.value).toBe("林");
  expect(box.querySelector(".jr-said")?.textContent).toBe("为你预留");
  await submit(box);
  expect(madeCalls).toEqual([{ name: "lin", nickname: "林" }]);
});

test("registration and login onboarding capture display nickname alongside @handle and route to /card from done", async () => {
  const madeCalls: { readonly name: string; readonly adding: boolean; readonly nickname: string | undefined }[] = [];
  const createBox = await draw(
    <CreatePage
      {...standardKit({ useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: false, roles: [] }) })}
      {...chrome}
      sub=""
      usePerson={hookOf(undefined)}
      useReady={hookOf(true)}
      useReserved={hookOf("")}
      useReservedCard={hookOf("")}
      isHandle={(name: string) => /^[a-z0-9]{2,32}$/.test(name)}
      check={async () => "free"}
      make={async (name: string, _progress?: (phase: MakePhase) => void, adding = false, nickname?: string) => {
        madeCalls.push({ name, adding, nickname });
        return "/new/key";
      }}
      t={t}
    />,
  );
  const handleInput = createBox.querySelector<HTMLInputElement>("#new-handle") as HTMLInputElement;
  const nickInput = createBox.querySelector<HTMLInputElement>("#new-nickname") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(handleInput, "mochen");
  await act(async () => void handleInput.dispatchEvent(new Event("input", { bubbles: true })));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nickInput, "陈默");
  await act(async () => void nickInput.dispatchEvent(new Event("input", { bubbles: true })));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  await flush();
  expect(createBox.querySelector(".jr-name")?.textContent).toBe("陈默");
  expect(createBox.querySelector(".jr-sub")?.textContent).toBe("@mochen");
  await submit(createBox);
  expect(madeCalls).toEqual([{ name: "mochen", adding: false, nickname: "陈默" }]);

  const leftTo: (string | undefined)[] = [];
  const doneBox = await draw(
    <DonePage
      {...standardKit({ useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: true, roles: [] }) })}
      {...chrome}
      sub=""
      usePerson={hookOf({ ...unsaved, name: "陈默", recovery: "kept" })}
      useReady={hookOf(true)}
      useStanding={hookOf("resident")}
      useHeldInvite={hookOf(null)}
      useAdmitMode={hookOf("open")}
      ask={async () => "resident"}
      invite="/passport"
      leave={(address?: string) => void leftTo.push(address)}
      t={t}
    />,
  );
  expect(doneBox.textContent).toContain("欢迎，陈默");
  await press(doneBox, "完善个人名片");
  expect(leftTo).toEqual(["/card"]);

  const savedNicks: string[] = [];
  const entered: (string | undefined)[] = [];
  const welcomeBox = await draw(
    <CityLoginPage
      {...standardKit({ useCity: hookOf({ did: "did:zu:city", name: "祖城", loaded: true, resident: true, roles: [] }) })}
      {...chrome}
      sub=""
      useSame={hookOf({
        step: "done" as const,
        did: DID,
        city: { did: "did:zu:other", origin: "https://other.test", site: "other.test", name: "他城" },
      })}
      useSaid={hookOf("")}
      find={async () => {}}
      open={() => {}}
      backToEnter={() => {}}
      enter={(address?: string) => void entered.push(address)}
      saveNickname={async (nick: string) => void savedNicks.push(nick)}
      t={t}
    />,
  );
  const welcomeNick = welcomeBox.querySelector<HTMLInputElement>("#welcome-nickname") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(welcomeNick, "陈默");
  await act(async () => void welcomeNick.dispatchEvent(new Event("input", { bubbles: true })));
  await press(welcomeBox, "进入桌面");
  expect(savedNicks).toEqual(["陈默"]);
  expect(entered).toEqual(["/"]);
});

test("IdentityButton and IdentitySection hold avatar and loading states while bootedDid hydrates", async () => {
  const buttonBox = await draw(
    <IdentityButton
      useFactorySlot={() => () => null}
      {...standardKit({ useMe: hookOf<Me>({ did: undefined }) })}
      bootedDid={() => DID}
      kernel={words.kernel}
      hall={words.hall}
      login={vi.fn()}
      signup={vi.fn()}
      openMe={vi.fn()}
      t={domain("pol-shell")}
    />,
  );
  expect(buttonBox.querySelector(".me-btn svg.sigil")).not.toBeNull();
  expect(buttonBox.querySelector(".login-btn")).toBeNull();
  expect(buttonBox.querySelector(".signup-btn")).toBeNull();

  const loadingBox = await draw(
    <IdentitySection
      {...standardKit()}
      {...chrome}
      section="me"
      place="pane"
      usePerson={hookOf(undefined)}
      bootedDid={() => DID}
      recoveryKey={() => undefined}
      confirm={async () => "empty"}
      signOut={async () => undefined}
      copy={async () => true}
      paste={async () => undefined}
      sheet={tools().value}
      t={t}
    />,
  );
  expect(loadingBox.querySelector(".meta")?.textContent).toBe("加载中…");

  const emptyBox = await draw(
    <IdentitySection
      {...standardKit()}
      {...chrome}
      section="me"
      place="pane"
      usePerson={hookOf(undefined)}
      bootedDid={() => undefined}
      recoveryKey={() => undefined}
      confirm={async () => "empty"}
      signOut={async () => undefined}
      copy={async () => true}
      paste={async () => undefined}
      sheet={tools().value}
      t={t}
    />,
  );
  expect(emptyBox.querySelector(".meta")?.textContent).toBe("这台设备上还没有身份。");
});
