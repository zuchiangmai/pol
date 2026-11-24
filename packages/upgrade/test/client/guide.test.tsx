// @vitest-environment happy-dom
//
// The upgrade's guide, drawn with a fake of its model (fake.ts): every screen
// and every state a step can be in, in the source words (Simplified Chinese);
// what each button asks of the model or of the shell; and the offline cases
// (zumind 0143): nothing made while the city cannot say, and a step with no
// way to the city saying that it goes on later.

import { Sigil } from "@pol/ui-kit/tree";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { UpgradeGuide } from "../../src/client/guide.tsx";
import type { GuideApi } from "../../src/guide.ts";
import type { Preview } from "../../src/model.ts";
import { fakeGuide, LOGAN, OLD_ID, OTHER_ID, preview, propsOf, steps, UNDER_WAY } from "./fake.ts";

// The words are picked by the person's languages; these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });
};

interface Drawn {
  readonly box: HTMLElement;
  /** Where the guide asked the shell to go, in order. */
  readonly went: string[];
  /** Draws the same guide at another place in itself. */
  at(sub: string): Promise<void>;
}

async function draw(api: GuideApi, sub = ""): Promise<Drawn> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const went: string[] = [];
  const go = (address: string): void => void went.push(address);
  const at = async (where: string): Promise<void> => {
    act(() => root.render(<UpgradeGuide {...propsOf(api)} go={go} sub={where} />));
    await settle();
  };
  await at(sub);
  return { box, went, at };
}

const text = (el: Element | null | undefined): string => el?.textContent ?? "";
const click = async (el: Element | null | undefined): Promise<void> => {
  act(() => (el as HTMLElement).click());
  await settle();
};
const submit = async (form: Element | null): Promise<void> => {
  act(() => void (form as HTMLFormElement).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle();
};
/** The sigil drawn from `value` at `size`, as the page holds it. */
function sigilOf(value: string, size: number): string {
  const box = document.createElement("div");
  const root = createRoot(box);
  act(() => root.render(<Sigil value={value} size={size} />));
  const html = box.innerHTML;
  act(() => root.unmount());
  return html;
}
/** The stand-in the city writes Logan's old identity as, and the did:zu the fake's steps continue it as. */
const OLD_MARK = `did:v02:${OLD_ID}`;
const NEW_MARK = "did:zu:new";
/** The rows of the list of steps: each step's name and how it stands. */
const rows = (box: HTMLElement): string[] =>
  [...box.querySelectorAll("li.upg-row")].map((li) => `${text(li.firstElementChild)}|${text(li.querySelector(".upg-stat"))}`);

// ------------------------------------------------------------ the old key

test("输入旧版的恢复密钥: its words, and one field a password manager fills", async () => {
  const { box } = await draw(fakeGuide(), "key");
  expect(text(box.querySelector(".v2bar h1"))).toBe("登录");
  expect(text(box.querySelector("h2"))).toBe("输入旧版的恢复密钥");
  expect(text(box.querySelector("h2 + p"))).toBe("旧版的恢复密钥以 sibian-key-1: 开头。");
  const fields = box.querySelectorAll("input");
  expect(fields).toHaveLength(1);
  const field = fields[0] as HTMLInputElement;
  expect(field.type).toBe("password");
  expect(field.getAttribute("autocomplete")).toBe("current-password");
  expect(field.getAttribute("aria-label")).toBe("旧版的恢复密钥");
  expect(text(box.querySelector("button[type=submit]"))).toBe("继续");
  expect(text(box.querySelector("[role=alert]"))).toBe("");
});

test("an empty key and a wrong one are said in the product's words, the wrong one shakes; a key that reads goes on, and is wiped from the field", async () => {
  const fake = fakeGuide(
    {},
    { readKey: (typed) => (typed === "" ? { refused: "empty" } : typed === "sibian-key-1:good" ? { id: OLD_ID } : { refused: "wrong" }) },
  );
  const { box, went } = await draw(fake, "key");
  const field = box.querySelector("input") as HTMLInputElement;
  const form = box.querySelector("form");

  await submit(form);
  expect(text(box.querySelector("[role=alert]"))).toBe("请填入恢复密钥");
  expect(box.querySelector(".upg-shake")).toBeNull();
  expect(field.getAttribute("aria-invalid")).toBe("true");

  field.value = "sibian-key-1:goof";
  await submit(form);
  expect(text(box.querySelector("[role=alert]"))).toBe("恢复密钥有一位字符不正确，请核对");
  expect(box.querySelector(".upg-shake")?.contains(field)).toBe(true);
  expect(went).toEqual([]);

  // Typing again takes the sentence away.
  act(() => void field.dispatchEvent(new Event("input", { bubbles: true })));
  expect(text(box.querySelector("[role=alert]"))).toBe("");

  field.value = "sibian-key-1:good";
  await submit(form);
  expect(fake.calls.filter((c) => c.startsWith("readKey"))).toEqual(["readKey ", "readKey sibian-key-1:goof", "readKey sibian-key-1:good"]);
  expect(went).toEqual(["/upgrade"]);
  expect(field.value).toBe("");
});

test("the way back from the key page is 登录; from every other page, the desktop", async () => {
  const key = await draw(fakeGuide(), "key");
  expect(key.box.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("返回");
  await click(key.box.querySelector(".v2bar .sq"));
  expect(key.went).toEqual(["/receive"]);

  const card = await draw(fakeGuide({ found: [LOGAN] }));
  expect(card.box.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("返回桌面");
  await click(card.box.querySelector(".v2bar .sq"));
  expect(card.went).toEqual(["/"]);
});

// ------------------------------------------------------- 升级你的身份

test("one old identity: Zuzalu's emblem, the card with what the city knows, what stays the same, and one button that begins as it", async () => {
  const fake = fakeGuide({ found: [LOGAN] });
  const { box } = await draw(fake);
  expect(text(box.querySelector(".v2bar h1"))).toBe("升级你的身份");
  // The emblem once, as it is: a plain picture.
  const emblems = box.querySelectorAll("img.upg-emb");
  expect(emblems).toHaveLength(1);
  expect(emblems[0]?.getAttribute("alt")).toBe("Zuzalu");
  expect(emblems[0]?.getAttribute("src")).toContain("zuzalu");
  // The person's sigil, the name V0.2 knew, and under it 旧版.
  expect(box.querySelector(".upg-who svg.sigil")).not.toBeNull();
  expect(text(box.querySelector(".upg-name"))).toBe("Logan");
  expect(text(box.querySelector(".upg-sub"))).toBe("旧版");
  expect([...box.querySelectorAll(".upg-card .upg-row")].map((row) => [...row.children].map(text))).toEqual([
    ["名字", "@logan"],
    ["身份", "协调者"],
    ["你的记录", "128 条"],
  ]);
  expect(text(box.querySelector(".upg-card + p"))).toBe("升级后你在新版里还是同一个人。旧版存在这台设备上的数据只读，不改也不删。");
  const buttons = box.querySelectorAll("button.btn");
  expect([...buttons].map(text)).toEqual(["升级到新版"]);
  expect(buttons[0]?.className).toContain("primary");
  // No bar mark yet: nobody is on this device.
  expect(box.querySelector(".v2bar .upg-mark")).toBeNull();

  await click(buttons[0]);
  expect(fake.calls).toContain(`begin ${OLD_ID}`);
});

test("the card shows only what is known: a resident with no short name, someone not on the roster, the city not asked yet", async () => {
  const cards = async (known: Preview | undefined) => {
    const { box } = await draw(fakeGuide({ found: [known ? { id: OLD_ID, preview: known } : { id: OLD_ID }] }));
    return { name: text(box.querySelector(".upg-name")), rows: [...box.querySelectorAll(".upg-card .upg-row")].map(text) };
  };
  // No name known: the start of the identity's number. A resident with no office is 居民.
  expect(await cards(preview({ handle: "", roles: [], records: 3 }))).toEqual({ name: "aaaaaaaa…", rows: ["身份居民", "你的记录3 条"] });
  // The roles in the words the product has for them, the highest one.
  expect((await cards(preview({ handle: "", roles: ["curator", "inviter"], records: 0 }))).rows).toEqual(["身份策展人", "你的记录0 条"]);
  expect((await cards(preview({ handle: "", roles: ["inviter"], records: 1 }))).rows).toEqual(["身份邀请人", "你的记录1 条"]);
  expect((await cards(preview({ handle: "ada", member: false, roles: [], records: 7 }))).rows).toEqual(["名字@ada", "你的记录7 条"]);
  expect((await cards(undefined)).rows).toEqual([]);
});

test("several identities: the sentence that says so, one card each with its own button", async () => {
  const other = { id: OTHER_ID, name: "陈小明", preview: preview({ id: OTHER_ID, handle: "", member: false, roles: [], records: 4 }) };
  const fake = fakeGuide({ found: [LOGAN, other] });
  const { box } = await draw(fake);
  expect(box.textContent).toContain(
    "这台设备上有 2 个旧版的身份。选一个继续：一台设备一次只有一个身份，其余的可以在别的设备上升级，或者在这里退出后再来。",
  );
  const sections = [...box.querySelectorAll("section[data-old]")];
  expect(sections.map((s) => s.getAttribute("data-old"))).toEqual([OLD_ID, OTHER_ID]);
  expect(sections.map((s) => text(s.querySelector(".upg-name")))).toEqual(["Logan", "陈小明"]);
  expect(sections.map((s) => text(s.querySelector("button")))).toEqual(["升级到新版", "升级到新版"]);
  expect(box.querySelectorAll("img.upg-emb")).toHaveLength(1);
  // What stays the same is said once, after the cards.
  expect(box.textContent?.match(/升级后你在新版里还是同一个人。/g)).toHaveLength(1);

  await click(sections[1]?.querySelector("button"));
  expect(fake.calls).toContain(`begin ${OTHER_ID}`);
});

test("an identity read from an old recovery key is the one shown, whatever else is here, and the way back is the key page", async () => {
  const typed = { id: OTHER_ID, typed: true } as const;
  // Another identity's upgrade stopped here before (taken): the key just read speaks for its own.
  const fake = fakeGuide({
    found: [LOGAN, typed],
    old: UNDER_WAY,
    outcome: "taken",
    steps: [{ id: "identity", state: "failed", detail: { why: "other-key" }, at: 1 }],
  });
  const { box, went } = await draw(fake);
  expect([...box.querySelectorAll("section[data-old]")].map((s) => s.getAttribute("data-old"))).toEqual([OTHER_ID]);
  expect(text(box.querySelector(".upg-name"))).toBe("bbbbbbbb…");
  expect(box.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("返回");
  await click(box.querySelector(".v2bar .sq"));
  expect(went).toEqual(["/upgrade/key"]);
});

test("with nothing of V0.2 in this browser the page asks for the old recovery key; until the keyring is read it draws no screen", async () => {
  const fake = fakeGuide({ found: undefined });
  const { box } = await draw(fake);
  expect(text(box.querySelector(".v2bar h1"))).toBe("升级你的身份");
  expect(text(box.querySelector(".body"))).toBe("");

  act(() => fake.set({ found: [] }));
  await settle();
  expect(text(box.querySelector("h2"))).toBe("输入旧版的恢复密钥");
  expect(box.querySelector(".v2bar .sq")?.getAttribute("aria-label")).toBe("返回桌面");
});

test("an upgrade that stopped for want of the old key, which is never kept, asks for it again; once read, the steps are back", async () => {
  // The page was loaded again: the identity is made, its link is not signed yet, and the typed key is gone.
  const stopped = steps({ identity: { state: "waiting", detail: { why: "old-key" } }, records: { state: "waiting" } });
  const fake = fakeGuide(
    { found: [], old: UNDER_WAY, outcome: "new", steps: stopped },
    {
      readKey: (_typed) => {
        // The model goes on with the key by itself (guide.ts); the view only sees the snapshot change.
        fake.set({ found: [{ id: OLD_ID, typed: true }], steps: steps({ records: { state: "running" } }) });
        return { id: OLD_ID };
      },
    },
  );
  const { box, went } = await draw(fake);
  expect(text(box.querySelector(".v2bar h1"))).toBe("升级你的身份");
  expect(text(box.querySelector("h2"))).toBe("输入旧版的恢复密钥");
  (box.querySelector("input") as HTMLInputElement).value = "sibian-key-1:good";
  await submit(box.querySelector("form"));
  expect(went).toEqual(["/upgrade"]);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
});

test("offline: nothing is made while the city cannot say, and the page says so; a link not checked yet has its own sentence", async () => {
  const fake = fakeGuide(
    { found: [LOGAN] },
    {
      begin: (_id, f) =>
        f.set({ old: UNDER_WAY, outcome: "wait", steps: [{ id: "identity", state: "offline", detail: { why: "offline" }, at: 1 }] }),
    },
  );
  const { box, went } = await draw(fake);
  await click(box.querySelector("button.btn.primary"));
  expect(text(box.querySelector(".upg-status"))).toBe(
    "无法连接到本城，还不能确定这个身份是否已在别的设备上升级过。为了不变成两个人，这台设备先不升级。联网后再点一次：那时会先查本城，已经升级过的沿用同一个新身份，没有才新建。",
  );
  // Still the card and its button, which works again; nowhere else to go.
  expect((box.querySelector("button.btn.primary") as HTMLButtonElement).disabled).toBe(false);
  expect(box.querySelector("li.upg-row")).toBeNull();
  expect(went).toEqual([]);

  act(() => fake.set({ steps: [{ id: "identity", state: "waiting", detail: { why: "unchecked" }, at: 2 }] }));
  await settle();
  expect(text(box.querySelector(".upg-status"))).toBe(
    "本城说这个身份已在别的设备上升级过，但这台设备还没核对上。稍后再点一次，会沿用那个身份，不会新建第二个。",
  );
});

test("while the city is asked the buttons wait and the page says what it is doing; a failure is said, and the button works again", async () => {
  let fail: (err: Error) => void = () => {};
  const begin = (): Promise<void> =>
    new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
  const fake = fakeGuide({ found: [LOGAN] }, { begin });
  const { box } = await draw(fake);
  const button = box.querySelector("button.btn.primary") as HTMLButtonElement;
  await click(button);
  expect(button.disabled).toBe(true);
  expect(text(box.querySelector(".upg-status"))).toBe("正在查本城有没有这个身份的升级记录…");

  await act(async () => fail(new Error("这台设备上已经有别的身份。请先退出这个身份，再用旧版的身份升级。")));
  await settle();
  expect(text(box.querySelector(".upg-status"))).toBe("没有升级成功：这台设备上已经有别的身份。请先退出这个身份，再用旧版的身份升级。");
  expect(button.disabled).toBe(false);
});

test("a did:zu made while the page is open leads to the recovery key's three screens, once; one made before does not", async () => {
  const made = steps({ identity: { detail: { made: true } }, records: { state: "running" } });
  const fake = fakeGuide({ found: [LOGAN] }, { begin: (_id, f) => f.set({ old: UNDER_WAY, outcome: "new", steps: made }) });
  const first = await draw(fake);
  await click(first.box.querySelector("button.btn.primary"));
  expect(first.went).toEqual(["/new/key"]);
  // The steps go on meanwhile, and the page does not ask again.
  act(() => fake.set({ steps: steps({ identity: { detail: { made: true } } }) }));
  await settle();
  expect(first.went).toEqual(["/new/key"]);

  // Back from the key's screens, or on a later day: the page opens on the steps.
  const later = await draw(fake);
  expect(later.went).toEqual([]);
  expect(text(later.box.querySelector("h2"))).toBe("迁移完成");
});

// ------------------------------------------------------------------ 名字

test("someone the city asks for a name gets the field 新建身份 takes a handle with; what the city refuses is said under it", async () => {
  const asks = steps({
    name: { state: "waiting", detail: { why: "none" } },
    standing: { state: "waiting" },
    records: { state: "waiting" },
  });
  const fake = fakeGuide(
    { found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: asks },
    {
      setName: (name, f) => {
        if (name === "lin") throw new Error("这个句柄已被使用，请换一个。");
        f.set({ steps: steps({ name: { state: "running", detail: { name } } }) });
      },
    },
  );
  const { box } = await draw(fake);
  const field = box.querySelector("input") as HTMLInputElement;
  expect(text(box.querySelector(`label[for="${field.id}"]`))).toBe("名字");
  expect(text(box.querySelector(".id-name-field span"))).toBe("@");
  expect(text(box.querySelector(".id-name-field + p"))).toBe("别人可以用句柄找到你。");
  expect(text(box.querySelector("button[type=submit]"))).toBe("继续");
  // The person is on this device now: their mark is at the end of the bar.
  expect(box.querySelector(".v2bar .upg-mark-bar svg.sigil")).not.toBeNull();
  expect(box.querySelector("li.upg-row")).toBeNull();

  field.value = "lin";
  await submit(box.querySelector("form"));
  expect(fake.calls).toContain("setName lin");
  expect(text(box.querySelector(".id-name-field + p"))).toBe("这个句柄已被使用，请换一个。");
  expect(field.getAttribute("aria-invalid")).toBe("true");

  field.value = "linlin";
  await submit(box.querySelector("form"));
  // Asked for: the steps are next.
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
  expect(box.querySelector("input")).toBeNull();
});

test("a name the city turned down, or one somebody else took, is asked for again; a name that only waits for the city is not", async () => {
  const screen = async (why: "taken" | "bad" | "link"): Promise<string> => {
    const list = steps({ name: { state: "waiting", detail: { why } } });
    const { box } = await draw(fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: list }));
    return box.querySelector("input") ? "name" : "steps";
  };
  expect(await screen("taken")).toBe("name");
  expect(await screen("bad")).toBe("name");
  expect(await screen("link")).toBe("steps");
});

test("while a submitted name is checked with the city, the name screen stays mounted so a refusal is shown instead of flashing 正在迁移", async () => {
  const asks = steps({
    name: { state: "waiting", detail: { why: "none" } },
    standing: { state: "done" },
    records: { state: "done" },
  });
  let sawMigrate = false;
  const fake = fakeGuide(
    { found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: asks },
    {
      setName: async (name, f) => {
        // Mirrors model.ts: name enters "running" with `why` preserved while awaiting the host.
        f.set({ steps: steps({ name: { state: "running", detail: { name, why: "none" } } }) });
        await new Promise<void>((resolve) => setTimeout(resolve, 20));
        if (name === "taken-name") {
          f.set({ steps: steps({ name: { state: "waiting", detail: { why: "taken", tried: name } } }) });
          throw new Error("这个句柄已被使用，请换一个。");
        }
        f.set({ steps: steps({ name: { state: "done", detail: { name } } }) });
      },
    },
  );
  const { box } = await draw(fake);
  const observer = new MutationObserver(() => {
    if (text(box.querySelector("h2")) === "正在迁移") sawMigrate = true;
  });
  observer.observe(box, { subtree: true, childList: true, characterData: true });
  try {
    const field = box.querySelector("input") as HTMLInputElement;
    field.value = "taken-name";
    await submit(box.querySelector("form"));
    expect(sawMigrate).toBe(false);
    // Same input stays mounted with the typed handle and the refusal right under it.
    expect(box.querySelector("input")).toBe(field);
    expect(field.value).toBe("taken-name");
    expect(text(box.querySelector(".id-name-field + p"))).toBe("这个句柄已被使用，请换一个。");
    expect(field.getAttribute("aria-invalid")).toBe("true");

    field.value = "free-name";
    await submit(box.querySelector("form"));
    expect(text(box.querySelector("h2"))).toBe("迁移完成");
    expect(box.querySelector("input")).toBeNull();
  } finally {
    observer.disconnect();
  }
});

test("name screen shows prior refusal after reload and checks availability as the person types", async () => {
  const afterRefusal = steps({ name: { state: "waiting", detail: { why: "taken", tried: "taken-name" } } });
  const fake = fakeGuide(
    { found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: afterRefusal },
    {
      checkName: (name) => (name === "taken-name" ? "taken" : name === "x" ? "bad" : "free"),
    },
  );
  const { box } = await draw(fake);
  const field = box.querySelector("input") as HTMLInputElement;
  expect(field.value).toBe("taken-name");
  expect(text(box.querySelector(".id-name-field + p"))).toBe("这个句柄已被使用，请换一个。");
  expect(field.getAttribute("aria-invalid")).toBe("true");

  // Typing a free name checks availability after the debounce and shows 可以使用.
  field.value = "fresh-name";
  act(() => void field.dispatchEvent(new Event("input", { bubbles: true })));
  expect(text(box.querySelector(".id-name-field + p"))).toBe("别人可以用句柄找到你。");
  await vi.waitFor(() => expect(text(box.querySelector(".id-name-field + p"))).toBe("可以使用"), { timeout: 2000 });
  expect(fake.calls).toContain("checkName fresh-name");
  expect(field.getAttribute("aria-invalid")).toBe("false");
});

// -------------------------------------------------------------- 正在迁移

test("正在迁移: one row a step, each as it stands, the progress, and 进入桌面 always there", async () => {
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({
      standing: { state: "waiting", detail: { resident: false, roles: [] } },
      records: { state: "running", detail: { written: 86, total: 128, waiting: 0 } },
      intake: { state: "waiting" },
    }),
  });
  const { box, went } = await draw(fake);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
  expect(rows(box)).toEqual([
    "身份号签名用的钥匙没有变|✓已建立",
    "名字|✓@logan",
    "身份|等待本城确认",
    "你的记录|正在重签 86 / 128",
    "自动收入|等待中",
  ]);
  expect(text(box.querySelector('li[data-step="identity"] small'))).toBe("签名用的钥匙没有变");
  // A step done has the tick's colours; the one running turns its wheel.
  expect(box.querySelector('li[data-step="name"] .upg-pill.ok')).not.toBeNull();
  expect(box.querySelector('li[data-step="standing"] .upg-pill.ok')).toBeNull();
  expect(box.querySelector('li[data-step="records"] .upg-spin')).not.toBeNull();
  expect(box.querySelector('li[data-step="intake"] .upg-spin')).toBeNull();
  // The progress: one part a row; the running step's part is as far as its records.
  const bar = box.querySelector("[role=progressbar]");
  expect(bar?.getAttribute("aria-label")).toBe("迁移进度");
  expect(bar?.querySelectorAll(".upg-seg")).toHaveLength(5);
  expect(bar?.querySelectorAll(".upg-seg.live")).toHaveLength(1);
  expect(bar?.getAttribute("aria-valuenow")).toBe(String(Math.round((100 * (2 + 86 / 128)) / 5)));
  expect(text(box.querySelector(".upg-note"))).toBe("可以离开此页，迁移会在后台继续。");
  // No emblem while it runs; the button is a plain one, and works.
  expect(box.querySelector("img.upg-emb")).toBeNull();
  const desk = box.querySelector("button.btn") as HTMLButtonElement;
  expect(text(desk)).toBe("进入桌面");
  expect(desk.className).not.toContain("primary");
  expect(desk.disabled).toBe(false);
  await click(desk);
  expect(went).toEqual(["/"]);

  // The city confirms; a row changes by itself.
  act(() =>
    fake.set({
      steps: steps({ records: { state: "running", detail: { written: 86, total: 128, waiting: 0 } }, intake: { state: "waiting" } }),
    }),
  );
  await settle();
  expect(rows(box)[2]).toBe("身份|✓协调者");
  // A status that came after the list was drawn shows that it changed.
  expect(box.querySelector('li[data-step="standing"] .upg-pill.ok')?.className).toContain("upg-pop");
  expect(box.querySelector('li[data-step="name"] .upg-pill.ok')?.className).not.toContain("upg-pop");
});

test("the row for 自动收入 is there only for someone who has that step; steps not begun wait", async () => {
  const waiting = steps({
    identity: { state: "running", detail: {} },
    name: { state: "waiting", detail: {} },
    standing: { state: "running", detail: { resident: false, roles: [] } },
    records: { state: "running", detail: { written: 0, total: 0, waiting: 0 } },
  });
  const { box } = await draw(fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: waiting }));
  expect(rows(box)).toEqual(["身份号签名用的钥匙没有变|等待中", "名字|等待中", "身份|等待本城确认", "你的记录|等待中"]);
  expect(box.querySelectorAll(".upg-seg")).toHaveLength(4);
  expect(box.querySelectorAll("li .upg-spin")).toHaveLength(3);
});

test("a resident with no office is 居民; someone the roster does not list has no row for 身份, as on the card", async () => {
  const resident = await draw(
    fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: steps({ standing: { detail: { resident: true, roles: [] } } }) }),
  );
  expect(rows(resident.box)[2]).toBe("身份|✓居民");
  const visitor = await draw(
    fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: steps({ standing: { detail: { resident: false, roles: [] } } }) }),
  );
  expect(rows(visitor.box).map((row) => row.split("|")[0])).toEqual(["身份号签名用的钥匙没有变", "名字", "你的记录"]);
  // All the same, everything is done.
  expect(text(visitor.box.querySelector("h2"))).toBe("迁移完成");
});

test("offline: a step with no way to the city says it goes on later, and what was signed here is not said to be done", async () => {
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({
      name: { state: "offline", detail: {} },
      standing: { state: "offline", detail: { resident: false, roles: [] } },
      records: { state: "offline", detail: { written: 128, total: 128, waiting: 0 } },
    }),
  });
  const { box } = await draw(fake);
  expect(rows(box)).toEqual([
    "身份号签名用的钥匙没有变|✓已建立",
    "名字|离线，联网后继续",
    "身份|离线，联网后继续",
    "你的记录|离线，联网后继续",
  ]);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
  expect(box.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("25");
  // The page is not held: the desktop is one press away.
  expect((box.querySelector("button.btn") as HTMLButtonElement).disabled).toBe(false);

  // Back in reach of the city, the steps go on by themselves and the rows follow.
  act(() => fake.set({ steps: steps() }));
  await settle();
  expect(rows(box)).toEqual(["身份号签名用的钥匙没有变|✓已建立", "名字|✓@logan", "身份|✓协调者", "你的记录|✓已重签 128 条"]);
});

test("a step that failed says the model's sentence; a link the city refused has the sentence that says what to do, with its code", async () => {
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({
      name: { state: "failed", detail: {} },
      standing: { state: "failed", detail: { resident: false, roles: [], error: "本城的主机没有及时回答。" } },
      records: { state: "failed", detail: { written: 0, total: 0, waiting: 0, refused: "no-did-log" } },
    }),
  });
  const { box } = await draw(fake);
  const failed = [...box.querySelectorAll("li.upg-row.failed")];
  expect(failed.map((li) => li.getAttribute("data-step"))).toEqual(["name", "standing", "records"]);
  expect(failed.map((li) => text(li.querySelector(".upg-bad")))).toEqual([
    "出错",
    "本城的主机没有及时回答。",
    "本城从旧版带过来的数据里找不到这个身份的身份日志，所以没能把新身份和旧身份连上，旧版的记录没有重签。新身份已经建好；请把这个代码告诉本城的协调者：no-did-log",
  ]);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
});

test("every step done: 迁移完成 on the same page, the emblem, the main button, and what waits for others", async () => {
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({ records: { state: "running", detail: { written: 100, total: 128, waiting: 3 } }, intake: { state: "waiting" } }),
  });
  const { box } = await draw(fake);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
  expect(box.querySelector(".upg-tick")).toBeNull();

  act(() => fake.set({ steps: steps({ records: { detail: { written: 125, total: 128, waiting: 3 } }, intake: { state: "done" } }) }));
  await vi.waitFor(() => expect(rows(box)[3]).toBe("你的记录|✓已重签 125 条"));
  expect(text(box.querySelector("h2"))).toBe("迁移完成");
  expect(box.querySelector("h2 .upg-tick")).not.toBeNull();
  expect(rows(box)[4]).toBe("自动收入|✓已恢复");
  expect(box.querySelectorAll("img.upg-emb")).toHaveLength(1);
  expect(box.querySelector(".upg-segs")?.className).toContain("done");
  expect(box.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("100");
  expect(text(box.querySelector(".upg-note"))).toBe("还有 3 条要等相关的人也升级后才能补上，以后每次打开会自动补。");
  const desk = box.querySelector("button.btn") as HTMLButtonElement;
  expect(text(desk)).toBe("进入桌面");
  expect(desk.className).toContain("primary");

  // Nothing waits for anyone: nothing more is said.
  const all = await draw(fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: steps() }));
  expect(text(all.box.querySelector(".upg-note"))).toBe("");
});

test("the records count up to the model's number, and jump to it for someone who asked for less motion", async () => {
  const at = (written: number) => steps({ records: { state: "running", detail: { written, total: 128, waiting: 0 } } });
  const shown = (box: HTMLElement): number => Number(/正在重签 (\d+) \/ 128/.exec(rows(box)[3] ?? "")?.[1]);

  const fake = fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: at(16) });
  const { box } = await draw(fake);
  expect(shown(box)).toBe(16);
  const seen = new Set<number>();
  const watch = new MutationObserver(() => seen.add(shown(box)));
  watch.observe(box, { subtree: true, childList: true, characterData: true });
  act(() => fake.set({ steps: at(128) }));
  await vi.waitFor(() => expect(shown(box)).toBe(128), { timeout: 3000 });
  watch.disconnect();
  // On its way it showed numbers between the two.
  expect([...seen].some((n) => n > 16 && n < 128)).toBe(true);

  vi.spyOn(globalThis, "matchMedia").mockImplementation((query) => ({ matches: query.includes("reduce") }) as MediaQueryList);
  const still = fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: at(16) });
  const calm = await draw(still);
  act(() => still.set({ steps: at(128) }));
  await settle();
  expect(shown(calm.box)).toBe(128);
});

// -------------------------------------------------------- 这个身份已经升级

test("这个身份已经升级: the old identity by its name, and 登录's two ways", async () => {
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "taken",
    steps: [{ id: "identity", state: "failed", detail: { did: "did:zu:theirs", why: "other-key" }, at: 1 }],
  });
  const { box, went } = await draw(fake);
  expect(text(box.querySelector("h2"))).toBe("这个身份已经升级");
  expect(text(box.querySelector("h2 + p"))).toBe("旧版的身份「Logan」已在其他设备上升级到新版。请登录新版的身份。");
  const choices = [...box.querySelectorAll("button.id-choice")];
  expect(choices.map((c) => [...c.children].map(text))).toEqual([
    ["我可以用已登录的设备", "用已登录的设备扫描二维码，快速登录"],
    ["我无法用已登录的设备", "使用恢复密钥登录"],
  ]);
  // No card, no button that would make a second identity.
  expect(box.querySelector(".upg-card")).toBeNull();
  expect(box.querySelector("button.btn")).toBeNull();
  await click(choices[0]);
  await click(choices[1]);
  expect(went).toEqual(["/receive/scan", "/recover"]);
  expect(fake.calls.filter((c) => c.startsWith("begin"))).toEqual([]);
});

// ------------------------------------------------------------- the whole

test("the person's mark travels from the card to the end of the bar when the steps take the card's place", async () => {
  // Where the two marks are drawn, as a browser would measure them.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const box = this.classList.contains("upg-mark-card")
      ? [32, 200, 56]
      : this.classList.contains("upg-mark-bar")
        ? [320, 20, 24]
        : [0, 0, 0];
    const [left = 0, top = 0, size = 0] = box;
    return { left, top, width: size, height: size, right: left + size, bottom: top + size, x: left, y: top, toJSON: () => ({}) };
  });
  const fake = fakeGuide({ found: [LOGAN] }, { begin: (_id, f) => f.set({ old: UNDER_WAY, outcome: "same", steps: steps() }) });
  const { box, went } = await draw(fake);
  expect(box.querySelector(".upg-mark-card.upg-fly")).toBeNull();

  await click(box.querySelector("button.btn.primary"));
  // The same did:zu as on another device: no recovery key to save, straight to the steps.
  expect(went).toEqual([]);
  const mark = box.querySelector(".v2bar .upg-mark-bar") as HTMLElement;
  expect(mark.className).toContain("upg-fly");
  expect(mark.style.getPropertyValue("--upg-fx")).toBe("-288px");
  expect(mark.style.getPropertyValue("--upg-fy")).toBe("180px");
  expect(Number(mark.style.getPropertyValue("--upg-fs"))).toBeCloseTo(56 / 24);
  // It lands as the did:zu's mark, the old identity's fading over it until it is there.
  expect(mark.firstElementChild?.outerHTML).toBe(sigilOf(NEW_MARK, 24));
  const was = mark.querySelector(".upg-was") as HTMLElement;
  expect(was.getAttribute("aria-hidden")).toBe("true");
  expect(was.innerHTML).toBe(sigilOf(OLD_MARK, 24));
  act(() => void was.dispatchEvent(new Event("animationend", { bubbles: true })));
  expect(mark.querySelector(".upg-was")).toBeNull();
  expect(mark.innerHTML).toBe(sigilOf(NEW_MARK, 24));

  // Opened on the steps, the mark is simply there.
  const later = await draw(fake);
  expect(later.box.querySelector(".v2bar .upg-mark-bar")?.className).not.toContain("upg-fly");
  expect(later.box.querySelector(".upg-was")).toBeNull();
});

test("the mark is the old identity's on the card, and the did:zu's once the old identity has one: on 正在迁移, 迁移完成 and 名字", async () => {
  expect(sigilOf(NEW_MARK, 24)).not.toBe(sigilOf(OLD_MARK, 24));
  const bar = (box: HTMLElement): string => box.querySelector(".v2bar .upg-mark-bar")?.innerHTML ?? "";

  // Before any did:zu: the card, with the mark the city's pages draw beside what this person wrote in V0.2.
  const card = await draw(fakeGuide({ found: [LOGAN] }));
  expect(card.box.querySelector(".upg-who .upg-mark-card")?.innerHTML).toBe(sigilOf(OLD_MARK, 56));

  const fake = fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: steps({ records: { state: "running" } }) });
  const { box } = await draw(fake);
  expect(text(box.querySelector("h2"))).toBe("正在迁移");
  expect(bar(box)).toBe(sigilOf(NEW_MARK, 24));
  act(() => fake.set({ steps: steps() }));
  expect(text(box.querySelector("h2"))).toBe("迁移完成");
  expect(bar(box)).toBe(sigilOf(NEW_MARK, 24));

  // The did:zu another device made with this key, continued here.
  const same = steps({ identity: { detail: { did: "did:zu:other" } }, name: { state: "waiting", detail: { why: "none" } } });
  const named = await draw(fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "same", steps: same }));
  expect(named.box.querySelector("form.id-stack")).not.toBeNull();
  expect(bar(named.box)).toBe(sigilOf("did:zu:other", 24));

  // The steps are under way and the identity step has no did:zu yet: still the old identity's.
  const early = steps({ standing: { state: "waiting" }, records: { state: "waiting" } }).map((s) =>
    s.id === "identity" ? { ...s, state: "running" as const, detail: {} } : s,
  );
  const before = await draw(fakeGuide({ found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: early }));
  expect(bar(before.box)).toBe(sigilOf(OLD_MARK, 24));
});

test("someone who asked for less motion sees the new mark at once, with nothing fading over it", async () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const size = this.classList.contains("upg-mark-card") ? 56 : this.classList.contains("upg-mark-bar") ? 24 : 0;
    const left = this.classList.contains("upg-mark-bar") ? 320 : 32;
    return { left, top: 20, width: size, height: size, right: left + size, bottom: 20 + size, x: left, y: 20, toJSON: () => ({}) };
  });
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query }));
  try {
    const fake = fakeGuide({ found: [LOGAN] }, { begin: (_id, f) => f.set({ old: UNDER_WAY, outcome: "same", steps: steps() }) });
    const { box } = await draw(fake);
    await click(box.querySelector("button.btn.primary"));
    expect(box.querySelector(".upg-was")).toBeNull();
    expect(box.querySelector(".v2bar .upg-mark-bar")?.innerHTML).toBe(sigilOf(NEW_MARK, 24));
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the guide follows its model in one place, asks nothing of it by opening, and lets go when it leaves", async () => {
  const fake = fakeGuide({ found: [LOGAN] });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const go = (): void => {};
  act(() => root.render(<UpgradeGuide {...propsOf(fake)} go={go} sub="" />));
  await settle();
  expect(fake.followers()).toBe(1);
  // Opening the page starts nothing: the steps go on by themselves, whether it is open or not.
  expect(fake.calls).toEqual([]);
  // Moving within the page is the same guide, still following once.
  act(() => root.render(<UpgradeGuide {...propsOf(fake)} go={go} sub="key" />));
  await settle();
  expect(fake.followers()).toBe(1);
  expect(fake.calls).toEqual([]);
  act(() => root.unmount());
  expect(fake.followers()).toBe(0);
});

test("nothing on any screen folds away, and every button and field has a name", async () => {
  const screens: Parameters<typeof fakeGuide>[0][] = [
    { found: [] },
    { found: [LOGAN] },
    { found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: steps({ name: { state: "waiting", detail: { why: "none" } } }) },
    {
      found: [LOGAN],
      old: UNDER_WAY,
      outcome: "new",
      steps: steps({ records: { state: "failed", detail: { written: 0, total: 0, waiting: 0 } } }),
    },
    { found: [LOGAN], old: UNDER_WAY, outcome: "new", steps: steps({ intake: { state: "done" } }) },
    { found: [LOGAN], old: UNDER_WAY, outcome: "taken", steps: [] },
  ];
  for (const first of screens) {
    const { box } = await draw(fakeGuide(first));
    expect(box.querySelector("details, summary, [aria-expanded], [hidden]")).toBeNull();
    for (const control of box.querySelectorAll("button, input")) {
      const named = text(control).trim() !== "" || control.getAttribute("aria-label") || control.id !== "";
      expect(named, control.outerHTML).toBeTruthy();
    }
  }
});

test("while the new did:zu is registered in the PLC directory, the card and the row say so", async () => {
  const begin = (): Promise<void> => new Promise<void>(() => {});
  const fake = fakeGuide({ found: [LOGAN] }, { begin });
  const { box } = await draw(fake);
  await click(box.querySelector("button.btn.primary") as HTMLButtonElement);
  await act(async () => fake.set({ old: UNDER_WAY, steps: steps({ identity: { state: "running", detail: { registering: true } } }) }));
  expect(text(box.querySelector(".upg-status"))).toBe("正在 PLC 注册…");

  const row = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({ identity: { state: "running", detail: { registering: true } } }),
  });
  const drawn = await draw(row);
  expect(rows(drawn.box)[0]).toBe("身份号签名用的钥匙没有变|正在 PLC 注册");
  expect(drawn.box.querySelector('li[data-step="identity"] .upg-spin')).not.toBeNull();
});

test("进入桌面 reloads into persistent storage once migration is done, while mid-migration it navigates without reloading", async () => {
  const entered: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const went: string[] = [];
  const fake = fakeGuide({
    found: [LOGAN],
    old: UNDER_WAY,
    outcome: "new",
    steps: steps({ records: { state: "running", detail: { written: 10, total: 20, waiting: 0 } } }),
  });
  act(() => root.render(<UpgradeGuide {...propsOf(fake)} enter={() => void entered.push("/")} go={(to) => void went.push(to)} sub="" />));
  await settle();
  await click(box.querySelector("button.btn") as HTMLButtonElement);
  expect(went).toEqual(["/"]);
  expect(entered).toEqual([]);

  act(() => fake.set({ steps: steps({ intake: { state: "done" } }) }));
  await settle();
  await click(box.querySelector("button.btn.primary") as HTMLButtonElement);
  expect(entered).toEqual(["/"]);
});
