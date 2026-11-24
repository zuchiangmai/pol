// @vitest-environment happy-dom
//
// Each identity screen, step and failure as the components draw it, under the
// made-up data in screens/data.ts given as sources and actions: a change to
// how a screen looks shows here, and its kept HTML is changed with it, on
// purpose. A page is kept as its title and its body; a sheet or a card as
// itself. The bar above a page is the city's row's (ui-city's factory
// city.bar, asked with the seal and the page's name, as the last test here
// checks); drawn here as with that row away, the plain bar, kept once
// (page-bar.html). No spelling of the signing key is on any of them.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { RegistrationStatus } from "@pol/device";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { base64Encode, base64urlEncode, toHex } from "@pol/zu";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Standing } from "../src/client/join.tsx";
import type { SheetTools } from "../src/client/keeping.tsx";
import type { MakePhase } from "../src/create.ts";
import type { AccountItem, Asked, Giving, MakeFailure, NameCheck, Person, Receiving, RecoveryCheck } from "../src/model.ts";
import { recoverModel } from "../src/recover.ts";
import { sheetText } from "../src/recovery.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const { CreatePage } = await import("../src/client/create.tsx");
const { KeyPage } = await import("../src/client/key.tsx");
const { AddAccountPage, ReceivePage, ScanPage, WaysPage } = await import("../src/client/receive.tsx");
const { JoinPage, DonePage } = await import("../src/client/join.tsx");
const { RecoverPage } = await import("../src/client/recover.tsx");
const { GivePage, LinkPage } = await import("../src/client/give.tsx");
const { LoginPage } = await import("../src/client/login.tsx");
const { MeSheet } = await import("../src/client/me.tsx");
const { SaveCard } = await import("../src/client/save-card.tsx");
const { VerifyCard } = await import("../src/client/verify.tsx");
const { IdentitySection } = await import("../src/client/section.tsx");

/** What the pages asked of the city's row's factories, in order: each one's name and props. */
const asked: [string, unknown][] = [];

afterEach(() => {
  document.body.replaceChildren();
  asked.length = 0;
});

const t = domain("pol-identity");
const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const flush = async (n = 10): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const never = <T,>(): Promise<T> => new Promise<T>(() => {});
/** The 恢复单 as the screens draw it: still being made (a picture's URL differs at each drawing), and nothing to read. */
const sheetTools: SheetTools = {
  site: "city.test",
  make: never,
  fileName: () => "恢复单.png",
  canShare: () => false,
  share: async () => {},
  read: async () => undefined,
};

const personOf = (
  held: typeof data.UNSAVED | undefined,
  name: string | null = data.NAME,
  due = false,
  handle: string | null = null,
): Person | undefined =>
  held && {
    did: held.did,
    name,
    handle,
    snooze: true,
    checked: held.checked ?? held.saved ?? null,
    publicKey: data.PUBLIC_KEY,
    recovery: held.rotation ? (held.saved === undefined ? "unsaved" : "kept") : held.saved !== undefined ? "saved" : "elsewhere",
    due,
  };

/** The standard kit as the page has it here: this city, the page at a key, opened from the desktop's link; the city reached unless `down`. */
function kit(key: string | null = null, down = false) {
  const standard = standardKit({
    useLink: hookOf(down ? ("down" as const) : ("up" as const)),
    useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident: true, roles: [] }),
    usePanelInfo: hookOf({
      activePanelId: key,
      app: null,
      rest: "",
      missing: null,
      path: "/",
      search: "",
      hash: "",
      from: undefined,
      move: 1,
      moved: true,
      y: 0,
    }),
    // The city's row away: each factory draws its fallback.
    renderFactorySlot: (name, props, options) => {
      asked.push([name, props]);
      return options?.fallback ?? null;
    },
  });
  // What `main` gives a page as its owner: the address after the page's own (none here).
  return { ...standard, sub: "" };
}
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

/** Draws `node` in a box; `then` acts on it; what is kept is `pick` of the box (the page's title and body by default). */
async function draw(
  node: ReactNode,
  then?: ((box: HTMLElement) => Promise<void> | void) | readonly ((box: HTMLElement) => Promise<void> | void)[],
  pick: (box: HTMLElement) => string = page,
): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(node));
  await act(async () => flush());
  // Each step in its own act, so what the one before it changed is drawn before it acts.
  for (const step of then === undefined ? [] : Array.isArray(then) ? then : [then]) {
    await act(async () => step(box));
    await act(async () => flush());
  }
  const html = lines(pick(box));
  act(() => root.unmount());
  return html;
}
/** A page as kept: its title, and its body. */
const page = (box: HTMLElement): string =>
  `<section class="v2page"><h1>${box.querySelector(".v2bar h1")?.textContent ?? ""}</h1><div class="body">${box.querySelector(".body")?.innerHTML ?? ""}</div></section>`;
const bar = (box: HTMLElement): string => box.querySelector(".v2bar")?.outerHTML ?? "";
const sheet = (): string => document.querySelector(".ui-sheet")?.outerHTML ?? "";
const inner = (box: HTMLElement): string => box.innerHTML;

const press = (root: ParentNode, label: string): void => {
  const button = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!button) throw new Error(`no button ${label}`);
  button.click();
};
const submit = (root: ParentNode): void => {
  root.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
};
/** Types into a field React holds, as a person would. */
function typeInto(input: HTMLInputElement | null, value: string): void {
  if (!input) throw new Error("no field");
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
const fill = (root: ParentNode, selector: string, value: string): void => {
  (root.querySelector(selector) as HTMLInputElement).value = value;
};

// ---- the pages

function create(
  over: {
    held?: boolean;
    check?: NameCheck;
    make?: (name: string, progress?: (phase: MakePhase) => void) => Promise<string>;
    down?: boolean;
  } = {},
): ReactNode {
  return (
    <CreatePage
      {...kit(null, over.down)}
      {...chrome}
      usePerson={hookOf(over.held ? personOf(data.UNSAVED, null) : undefined)}
      useReady={hookOf(true)}
      isHandle={(name: string) => /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/.test(name)}
      check={async () => over.check ?? "free"}
      make={over.make ?? (() => never())}
      t={t}
    />
  );
}
const typed = (name: string) => async (box: HTMLElement) => {
  typeInto(box.querySelector("input"), name);
  await new Promise((resolve) => setTimeout(resolve, 400));
  await flush();
};
const sent = (name: string) => async (box: HTMLElement) => {
  await typed(name)(box);
  submit(box);
  await flush();
};
const failed = (failure: MakeFailure) => () => Promise.reject(Object.assign(new Error(failure.why), failure));

function key(
  over: { copy?: boolean; confirm?: (typed: string) => Promise<RecoveryCheck>; upgraded?: boolean; joining?: boolean } = {},
): ReactNode {
  return (
    <KeyPage
      {...kit()}
      {...chrome}
      usePerson={hookOf(personOf(data.UNSAVED))}
      useReady={hookOf(true)}
      useUpgraded={hookOf(over.upgraded ?? false)}
      useJoining={hookOf(over.joining ?? false)}
      recoveryKey={() => data.KEY}
      confirm={over.confirm ?? (async (typed: string) => (typed.trim() === "" ? "empty" : "no-match"))}
      done={() => {}}
      copy={async () => over.copy ?? true}
      paste={async () => undefined}
      sheet={sheetTools}
      t={t}
    />
  );
}

const NOW = Date.UTC(2026, 10, 18);
function scan(at: Receiving, said = ""): ReactNode {
  return (
    <ScanPage
      {...kit()}
      {...chrome}
      useReceiving={hookOf(at)}
      useSaid={hookOf(said)}
      again={() => {}}
      yes={async () => true}
      no={() => {}}
      copy={async () => true}
      now={() => NOW}
      t={t}
    />
  );
}
const compare = (over: Partial<Extract<Receiving, { step: "compare" }>> = {}): Receiving => ({
  step: "compare",
  number: data.NUMBER,
  did: data.DID,
  replaces: false,
  taking: false,
  refused: false,
  ...over,
});

const recover = recoverModel({ log: never, submit: never, resolveName: never, keep: never });
function recovering(then: () => Promise<void>, down = false): ReactNode {
  return (
    <RecoverPage
      {...kit(null, down)}
      {...chrome}
      check={recover.check}
      find={recover.find}
      recover={then}
      readSheet={async () => sheetText(data.DID, data.KEY)}
      t={t}
    />
  );
}
const recoverWith = (account: string, key: string) => async (box: HTMLElement) => {
  press(box, "密码管理器");
  await flush();
  fill(box, 'input[type="text"]', account);
  fill(box, 'input[type="password"]', key);
  submit(box);
};

function giving(
  at: Giving,
  over: { said?: string; take?: (code: string) => boolean; lens?: (onCode: (code: string) => void) => void } = {},
) {
  const face = {
    ...chrome,
    useGiving: hookOf(at),
    useSaid: hookOf(over.said ?? ""),
    useReady: hookOf(true),
    take: over.take ?? (() => true),
    allow: async () => {},
    cancel: () => {},
    lens: (_box: HTMLElement, onCode: (code: string) => void) => {
      over.lens?.(onCode);
      return () => {};
    },
    appName: () => undefined,
    t,
  };
  return { give: <GivePage {...kit()} {...face} />, link: <LinkPage {...kit()} {...face} /> };
}
const confirmAt = (name: string | undefined, city: string | undefined): Giving => ({
  step: "confirm",
  name,
  city,
  site: "city.test",
  sending: false,
});

const login = (at: Asked): ReactNode => <LoginPage {...kit()} {...chrome} useAsked={hookOf(at)} give={() => {}} refuse={() => {}} t={t} />;

// ---- over the page

const NO_ACCOUNTS: readonly AccountItem[] = [];
const TWO_ACCOUNTS: readonly AccountItem[] = [
  { did: data.DID, name: data.NAME, handle: data.HANDLE, recovery: "kept", current: true },
  { did: data.OTHER_DID, name: "kai", handle: null, recovery: "elsewhere", current: false },
];

const me = (
  person: Person | undefined,
  state: RegistrationStatus["state"] = "registered",
  accounts: readonly AccountItem[] = NO_ACCOUNTS,
): ReactNode => (
  <MeSheet
    {...kit()}
    usePerson={hookOf(person)}
    useAccounts={hookOf(accounts)}
    useOpen={hookOf(true)}
    useRegistration={hookOf({ state })}
    switchAccount={async () => true}
    signOut={async () => undefined}
    close={() => {}}
    words={words}
    t={t}
  />
);

const card = (person = personOf(data.UNSAVED)): ReactNode => (
  <SaveCard {...kit("shell.home")} words={words} usePerson={hookOf(person)} save={() => {}} t={t} />
);
const verify = (person = personOf(data.KEPT, data.NAME, true, data.HANDLE)): ReactNode => (
  <VerifyCard
    {...kit("shell.home")}
    words={words}
    usePerson={hookOf(person)}
    recoveryKey={() => data.KEY}
    confirm={async (typed: string) => (typed.trim() === "" ? "empty" : "no-match")}
    later={async () => {}}
    copy={async () => true}
    paste={async () => undefined}
    sheet={sheetTools}
    site="city.test"
    t={t}
  />
);
const verifyBox = (box: HTMLElement): string => box.querySelector(".verify-card")?.outerHTML ?? "";
const cardBox = (box: HTMLElement): string => box.querySelector(".save-remind")?.outerHTML ?? "";

// ---- 设置's 身份

function section(person: Person | undefined, sub = "", refusal?: string, state: RegistrationStatus["state"] = "registered"): ReactNode {
  return (
    <IdentitySection
      {...kit()}
      usePerson={hookOf(person)}
      useRegistration={hookOf({ state })}
      need={() => {}}
      recoveryKey={() => (person?.recovery === "unsaved" || person?.recovery === "kept" ? data.KEY : undefined)}
      confirm={async (typed: string) => (typed.trim() === "" ? "empty" : "no-match")}
      signOut={async () => undefined}
      removeAccount={async () => refusal}
      copy={async () => true}
      paste={async () => undefined}
      sheet={sheetTools}
      words={words}
      garden={() => {}}
      section="me"
      place="pane"
      sub={sub}
      home="/settings/hall"
      t={t}
    />
  );
}

// ---- 新建身份's last parts

function joining(
  standing: Standing,
  person: Person | undefined = personOf(data.KEPT),
  resident = false,
): { join: ReactNode; done: ReactNode } {
  const props = {
    ...kit(null),
    useCity: hookOf({ did: data.CITY, name: data.CITY_NAME, loaded: true, resident, roles: [] }),
    ...chrome,
    usePerson: hookOf(person),
    useReady: hookOf(true),
    useStanding: hookOf(standing),
    useHeldInvite: hookOf(null),
    useAdmitMode: hookOf("manual" as const),
    ask: async () => "waiting" as const,
    invite: "/passport",
    leave: () => {},
    t,
  };
  return { join: <JoinPage {...props} />, done: <DonePage {...props} /> };
}
const made = async (_name: string, progress?: (phase: MakePhase) => void): Promise<string> => {
  progress?.("keys");
  progress?.("directory");
  progress?.("name");
  return "/new/key";
};

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  // The bar every identity page stands under.
  "page-bar": () => draw(create(), undefined, bar),
  // 新建身份
  new: () => draw(create()),
  "new-continue": () => draw(create({ held: true })),
  "new-bad": () => draw(create(), typed("A!")),
  "new-taken": () => draw(create({ check: "taken" }), typed(data.NAME)),
  "new-free": () => draw(create(), typed(data.NAME)),
  "new-making": () => draw(create(), sent(data.NAME)),
  "new-failed": () => draw(create({ make: failed({ made: false, word: undefined, why: data.WHY }) }), sent(data.NAME)),
  "new-refused": () => draw(create({ make: failed({ made: true, word: "deny", why: "deny" }) }), sent(data.NAME)),
  "new-offline": () => draw(create({ check: "unknown", down: true }), typed(data.NAME)),
  "new-made": () => draw(create({ make: made }), sent(data.NAME)),
  // 新建身份's third part, 恢复密钥, and its last two, 入城 and 欢迎
  "key-learn-joining": () => draw(key({ joining: true })),
  join: () => draw(joining("visitor").join),
  "done-waiting": () => draw(joining("waiting").done),
  "done-resident": () => draw(joining("resident", personOf(data.KEPT), true).done),
  "done-later": () => draw(joining("visitor").done),
  // 恢复密钥
  "key-learn": () => draw(key()),
  "key-save": () => draw(key(), (box) => press(box, "继续")),
  "key-save-copied": () =>
    draw(key(), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "密码管理器");
      await flush();
      press(box, "复制密钥");
    }),
  "key-save-sheet": () =>
    draw(key(), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "恢复单图片");
    }),
  "key-check": () =>
    draw(key(), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "密码管理器");
      await flush();
      press(box, "复制密钥");
      await flush();
      press(box, "我已存好");
    }),
  "key-check-sheet": () =>
    draw(key(), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "恢复单图片");
      await flush();
      press(box, "我已长按保存");
    }),
  "key-check-wrong": () =>
    draw(key(), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "密码管理器");
      await flush();
      press(box, "复制密钥");
      await flush();
      press(box, "我已存好");
      await flush();
      fill(box, 'input[type="password"][autocomplete="current-password"]', "p256:wrong");
      submit(box);
    }),
  // 升级后的新恢复密钥：原来的不再使用
  "key-upgraded": () => draw(key({ upgraded: true })),
  "key-upgraded-old": () =>
    draw(key({ upgraded: true }), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "密码管理器");
      await flush();
      press(box, "复制密钥");
      await flush();
      press(box, "我已存好");
      await flush();
      fill(box, 'input[type="password"][autocomplete="current-password"]', "sibian-key-1:7Kq2abcdefghijkmnopqrstuvwxyz123456789ABCDEFGH");
      submit(box);
    }),
  "key-kept": () =>
    draw(key({ upgraded: true, confirm: async () => "saved" }), async (box) => {
      press(box, "继续");
      await flush();
      press(box, "密码管理器");
      await flush();
      press(box, "复制密钥");
      await flush();
      press(box, "我已存好");
      await flush();
      fill(box, 'input[type="password"][autocomplete="current-password"]', data.KEY);
      submit(box);
    }),
  // 登录
  receive: () => draw(<ReceivePage {...kit()} {...chrome} useUpgradable={hookOf(true)} useAccounts={hookOf(NO_ACCOUNTS)} t={t} />),
  "receive-plain": () => draw(<ReceivePage {...kit()} {...chrome} useUpgradable={hookOf(false)} useAccounts={hookOf(NO_ACCOUNTS)} t={t} />),
  "receive-offline": () =>
    draw(<ReceivePage {...kit(null, true)} {...chrome} useUpgradable={hookOf(false)} useAccounts={hookOf(NO_ACCOUNTS)} t={t} />),
  "receive-accounts": () =>
    draw(
      <ReceivePage
        {...kit()}
        {...chrome}
        useUpgradable={hookOf(false)}
        useAccounts={hookOf(TWO_ACCOUNTS.map((a) => ({ ...a, current: false })))}
        switchAccount={async () => true}
        removeAccount={async () => undefined}
        t={t}
      />,
    ),
  "add-account": () =>
    draw(<AddAccountPage {...kit()} {...chrome} useUpgradable={hookOf(false)} useAccounts={hookOf(TWO_ACCOUNTS)} t={t} />),
  // 我已有身份
  ways: () => draw(<WaysPage {...kit()} {...chrome} useUpgradable={hookOf(false)} useAccounts={hookOf(NO_ACCOUNTS)} t={t} />),
  "ways-offline": () =>
    draw(<WaysPage {...kit(null, true)} {...chrome} useUpgradable={hookOf(false)} useAccounts={hookOf(NO_ACCOUNTS)} t={t} />),
  // 用手机扫码登录
  scan: () => draw(scan({ step: "code", url: data.CODE, until: NOW + 5 * 60_000 })),
  "scan-expired": () => draw(scan({ step: "expired" })),
  "scan-unreadable": () => draw(scan({ step: "unreadable" })),
  "scan-compare": () => draw(scan(compare({ replaces: true }))),
  "scan-compare-same": () => draw(scan(compare())),
  "scan-cancelled": () => draw(scan({ step: "cancelled" })),
  "scan-failed": () => draw(scan(compare({ taking: true }), data.WHY)),
  "scan-refused": () => draw(scan(compare({ taking: true, refused: true }))),
  "scan-welcome": () => draw(scan(compare()), (box) => press(box, "一致，登录")),
  // 用恢复密钥登录
  recover: () => draw(recovering(never)),
  "recover-offline": () => draw(recovering(never, true)),
  "recover-no-key": () => draw(recovering(never), recoverWith("", "")),
  "recover-bad-key": () => draw(recovering(never), recoverWith("", "p256:wrong")),
  "recover-no-account": () => draw(recovering(never), recoverWith("", data.KEY)),
  "recover-sheet": () => draw(recovering(never), (box) => press(box, "恢复单图片")),
  "recover-found": () => draw(recovering(never), recoverWith(data.DID, data.KEY)),
  "recover-busy": () => draw(recovering(never), [recoverWith(data.DID, data.KEY), (box) => press(box, "是我，登录")]),
  "recover-failed": () =>
    draw(
      recovering(async () => Promise.reject(new TypeError(data.WHY))),
      [recoverWith(data.DID, data.KEY), (box) => press(box, "是我，登录")],
    ),
  "recover-done": () =>
    draw(
      recovering(async () => {}),
      [recoverWith(data.DID, data.KEY), (box) => press(box, "是我，登录")],
    ),
  // 连接新设备：取景框
  give: () => draw(giving({ step: "scan" }).give),
  "give-invalid": () => {
    let hit: (code: string) => void = () => {};
    const lens = (onCode: (code: string) => void): void => {
      hit = onCode;
    };
    return draw(giving({ step: "scan" }, { take: () => false, lens }).give, () => hit(`${data.HOST}/somewhere`));
  },
  "give-confirm": () => draw(giving(confirmAt(data.NAME, data.CITY_NAME)).give),
  "give-confirm-plain": () => draw(giving(confirmAt(undefined, undefined)).give),
  "give-sent": () => draw(giving({ step: "sent", number: data.NUMBER }).give),
  "give-used": () => draw(giving({ step: "used" }).give),
  "give-failed": () => draw(giving({ step: "failed", why: data.WHY, answered: true }).give),
  // 连接新设备：手机相机打开的 /link
  "link-cut": () => draw(giving({ step: "cut" }).link),
  "link-none": () => draw(giving({ step: "none" }).link),
  "link-confirm": () => draw(giving(confirmAt(data.NAME, data.CITY_NAME)).link),
  "link-failed": () => draw(giving({ step: "failed", why: data.WHY, answered: false }).link),
  // 登录的弹出页
  "login-alone": () => draw(login({ step: "alone" })),
  "login-none": () => draw(login({ step: "none" })),
  "login-waiting": () => draw(login({ step: "waiting" })),
  "login-asked": () => draw(login({ step: "asked", origin: data.OTHER_SITE, did: data.DID })),
  // 「我」的弹纸
  me: () => draw(me(personOf(data.SAVED)), undefined, sheet),
  "me-multi": () => draw(me(personOf(data.KEPT), "registered", TWO_ACCOUNTS), undefined, sheet),
  "me-unsaved": () => draw(me(personOf(data.UNSAVED)), undefined, sheet),
  "me-unnamed": () => draw(me(personOf(data.SAVED, null)), undefined, sheet),
  // The directory lacks the identity: 身份未注册 under the name.
  "me-unregistered": () => draw(me(personOf(data.SAVED), "unregistered"), undefined, sheet),
  // 保存恢复密钥的卡片
  card: () => draw(card(), undefined, cardBox),
  // Saved and kept here, and due: 验证你的恢复密钥, after Signal's (verify.tsx).
  verify: () => draw(verify(), undefined, verifyBox),
  "verify-named": () => draw(verify(personOf(data.KEPT, data.NAME, true)), undefined, verifyBox),
  "verify-sheet": () =>
    draw(
      verify(),
      async (box) => {
        press(box, "验证");
        await flush();
        press(document.body, "密码管理器");
      },
      sheet,
    ),
  "verify-sheet-named": () =>
    draw(
      verify(personOf(data.KEPT, data.NAME, true)),
      async (box) => {
        press(box, "验证");
        await flush();
        press(document.body, "密码管理器");
      },
      sheet,
    ),
  "verify-sheet-picture": () =>
    draw(
      verify(),
      async (box) => {
        press(box, "验证");
        await flush();
        press(document.body, "恢复单图片");
      },
      sheet,
    ),
  "verify-lost": () =>
    draw(
      verify(),
      async (box) => {
        press(box, "验证");
        await flush();
        press(document.body, "忘记密钥？");
      },
      sheet,
    ),
  // 设置里的「身份」
  "section-kept": () => draw(section(personOf(data.KEPT)), undefined, inner),
  "section-kept-due": () => draw(section(personOf(data.KEPT, data.NAME, true)), undefined, inner),
  "section-key-kept": () => draw(section(personOf(data.KEPT), "key"), undefined, inner),
  section: () => draw(section(personOf(data.UNSAVED)), undefined, inner),
  "section-saved": () => draw(section(personOf(data.SAVED)), undefined, inner),
  "section-elsewhere": () => draw(section(personOf(data.ELSEWHERE)), undefined, inner),
  // The directory lacks the identity: PLC 注册 · 未注册 under the person's card.
  "section-unregistered": () => draw(section(personOf(data.SAVED), "", undefined, "unregistered"), undefined, inner),
  "section-none": () => draw(section(undefined), undefined, inner),
  "section-leaving": () => draw(section(personOf(data.SAVED)), (box) => press(box, "从本机移除此账户…"), inner),
  "section-refused": () => draw(section(personOf(data.UNSAVED)), (box) => press(box, "从本机移除此账户…"), inner),
  "section-key": () => draw(section(personOf(data.UNSAVED), "key"), undefined, inner),
  "section-key-shown": () => draw(section(personOf(data.KEPT), "key"), (box) => press(box, "显示"), inner),
  "section-key-due": () => draw(section(personOf(data.KEPT, data.NAME, true), "key"), undefined, inner),
  "section-key-saved": () => draw(section(personOf(data.SAVED), "key"), undefined, inner),
  "section-key-elsewhere": () => draw(section(personOf(data.ELSEWHERE), "key"), undefined, inner),
  "section-check": () => draw(section(personOf(data.UNSAVED), "key/check"), (box) => press(box, "密码管理器"), inner),
  "section-check-picture": () => draw(section(personOf(data.KEPT), "key/check"), (box) => press(box, "恢复单图片"), inner),
  "section-check-wrong": () =>
    draw(
      section(personOf(data.UNSAVED), "key/check"),
      async (box) => {
        press(box, "密码管理器");
        await flush();
        fill(box, 'input[type="password"]', "p256:wrong");
        submit(box);
      },
      inner,
    ),
};

/** The signing key in its usual spellings: none is on any screen. */
const SPELLINGS = [toHex(data.SECRET), base64Encode(data.SECRET), base64urlEncode(data.SECRET)];

for (const [name, drawn] of Object.entries(SCREENS)) {
  test(`the identity screen ${name} is as kept, with no spelling of the signing key`, async () => {
    const html = await drawn();
    for (const spelled of SPELLINGS) expect(html).not.toContain(spelled);
    if (process.env.KEEP_SCREENS) (await import("node:fs")).writeFileSync(join(import.meta.dirname, "screens", `${name}.html`), html);
    expect(html).toBe(readFileSync(join(import.meta.dirname, "screens", `${name}.html`), "utf8"));
  });
}

test("every identity page stands under the city's bar, with the seal and the page's name, and the city's line", async () => {
  const pages = ["new", "key-learn", "receive", "scan", "recover", "give", "link-confirm", "login-alone"];
  for (const name of pages) {
    asked.length = 0;
    const html = (await SCREENS[name]?.()) ?? "";
    const title = /<h1>(.*?)<\/h1>/.exec(html)?.[1];
    expect(title, name).toBeTruthy();
    expect(asked, name).toEqual([
      ["city.bar", { title, picture: { art: "seal" }, goBack: true }],
      ["city.line", {}],
    ]);
  }
});
