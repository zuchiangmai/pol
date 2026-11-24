// @vitest-environment happy-dom
//
// 身份未注册 (src/client register.tsx, registerer.ts): the directory does not
// have the identity on this device and only the person can put it back. The
// kernel's side (asking the directory, holding the queue, registering again)
// is packages/device test/registration.test.ts; here the kernel is a stand-in
// that says how the identity stands and takes the key. The sheet's screen is
// kept in screens/register.html.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refusal } from "@pol/app-kit";
import { NO_PLC, type RecoveryKey, type RegistrationState } from "@pol/device";
import * as locale from "@pol/locale";
import { domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { randomRotationSecret } from "@pol/zu";
import { Context, Service } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { RegisterAgain, type Registering } from "../src/client/register.tsx";
import { registerWhenMissing } from "../src/client/registerer.ts";
import { recoveryText } from "../src/recovery.ts";

// The words are the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  document.body.replaceChildren();
});

/** V0.2's domains the row says beside its own, as it binds them (client/index.ts). */
const words = {
  kernel: domain("kernel"),
  identity: domain("identity"),
  hall: domain("hall"),
  kiln: domain("kiln"),
  health: domain("health"),
  "pol-shell": domain("pol-shell"),
};

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;
const KEY = recoveryText({ curve: "p256", secret: randomRotationSecret("p256") });

test("the sheet's screen is as kept: one line of what is wrong, the recovery key, 重新注册 and 以后", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const nothing = (): void => {};
  const open: Registering = { open: true, busy: false, error: undefined, did: "did:zu:ewvi7nxzyoun6zhxrhs64oiz" };
  await act(async () =>
    root.render(
      <RegisterAgain
        {...standardKit()}
        useRegistering={hookOf(open)}
        register={nothing}
        later={nothing}
        words={words}
        t={domain("pol-identity")}
      />,
    ),
  );
  // The sheet is drawn in its own layer at the end of the body (ui-kit's Sheet). React's ids differ from run to run.
  const html = lines(
    (document.querySelector(".ui-sheet") as HTMLElement).outerHTML.replace(
      / (id|for|form|aria-describedby|aria-labelledby)="[^"]*"/g,
      ' $1="…"',
    ),
  );
  act(() => root.unmount());
  expect(html).toBe(readFileSync(join(import.meta.dirname, "screens", "register.html"), "utf8"));
});

// ---- through the frame ----

/** The kernel's registration, as far as the sheet uses it. */
class Registration extends Service {
  state: RegistrationState = "unregistered";
  readonly taken: RecoveryKey[] = [];
  /** What the directory does with a key: takes it, or does not answer. */
  down = false;
  /** Holds `register` open until called, to look at the sheet meanwhile. */
  hold: Promise<void> | undefined;
  private readonly home: Context;
  constructor(ctx: Context) {
    super(ctx, "registration");
    this.home = ctx;
  }
  status(): { state: RegistrationState } {
    return { state: this.state };
  }
  set(state: RegistrationState): void {
    this.state = state;
    this.home.emit("registration/status");
  }
  need(): void {
    this.home.emit("registration/needed");
  }
  async register(key: RecoveryKey): Promise<void> {
    await this.hold;
    if (this.down) throw refusal(NO_PLC);
    this.taken.push(key);
    this.set("registered");
  }
}

/** The page's frame with the sheet's row on it, as client/index.ts lays it, over the stand-in kernel. */
async function page(state: RegistrationState = "unregistered"): Promise<{ root: Context; row: Context; kernel: Registration }> {
  const root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  await root.plugin(Registration);
  const kernel = root.registration as unknown as Registration;
  kernel.state = state;
  let row!: Context;
  await root.plugin({
    name: "register",
    inject: ["slots", "registration"],
    apply(ctx: Context) {
      row = ctx;
      registerWhenMissing(ctx, words);
    },
  });
  return { root, row, kernel };
}

const sheet = (): HTMLElement | null => document.querySelector(".ui-sheet");
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(".ui-sheet button")].find((b) => b.textContent === text);
const field = (): HTMLInputElement => sheet()?.querySelector('input[type="password"]') as HTMLInputElement;
/** Types into the key's box as a person does: React hears the input event. */
function type(value: string): void {
  const input = field();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** 重新注册: the form is sent, as the button and the Enter key send it. */
function send(): void {
  const form = sheet()?.querySelector("form") as HTMLFormElement;
  act(() => void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
}

test("it opens by itself once; after 以后 only a press that needs the identity opens it again", async () => {
  const { root, kernel } = await page();
  try {
    await vi.waitFor(() => expect(sheet()?.querySelector(".ui-sheet-title")?.textContent).toBe("身份未注册"));
    expect(sheet()?.textContent).toContain("PLC 里没有这个身份，你写的内容暂时发不出去。");
    // Nothing to send yet.
    expect(button("重新注册")?.disabled).toBe(true);

    act(() => button("以后")?.click());
    await vi.waitFor(() => expect(sheet()).toBeNull());
    // The kernel says the same again (it asks the directory now and then): the page is left alone.
    kernel.set("unknown");
    kernel.set("unregistered");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sheet()).toBeNull();

    kernel.need();
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
  } finally {
    await root.fiber.dispose();
  }
});

test("a text that is no key, a directory that does not answer, then the key: said on the sheet each time, and it closes once registered", async () => {
  const { root, kernel } = await page();
  try {
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    type("not a key");
    expect(button("重新注册")?.disabled).toBe(false);
    send();
    await vi.waitFor(() => expect(sheet()?.querySelector(".ui-field-error")?.textContent).toBe("恢复密钥不匹配"));
    expect(kernel.taken).toHaveLength(0);

    kernel.down = true;
    type(KEY);
    send();
    await vi.waitFor(() => expect(sheet()?.querySelector(".ui-field-error")?.textContent).toBe("无法连接到 PLC。这一步需要联网。"));

    // While the directory is asked the sheet says so, and cannot be sent twice or closed.
    kernel.down = false;
    let go!: () => void;
    kernel.hold = new Promise<void>((resolve) => {
      go = resolve;
    });
    send();
    await vi.waitFor(() => expect(button("正在 PLC 注册…")?.disabled).toBe(true));
    expect(button("以后")?.disabled).toBe(true);
    expect(sheet()?.querySelector(".ui-sheet-close")).toBeNull();
    go();
    await vi.waitFor(() => expect(sheet()).toBeNull());
    expect(kernel.taken).toHaveLength(1);
    expect(kernel.taken[0]?.curve).toBe("p256");
  } finally {
    await root.fiber.dispose();
  }
});

test("registered another way while it is open, the sheet goes; an identity that is there never shows it", async () => {
  const { root, kernel } = await page();
  try {
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    kernel.set("registered");
    await vi.waitFor(() => expect(sheet()).toBeNull());
  } finally {
    await root.fiber.dispose();
  }
  const fine = await page("registered");
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sheet()).toBeNull();
    // A device registering again by itself asks no one.
    fine.kernel.set("registering");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sheet()).toBeNull();
  } finally {
    await fine.root.fiber.dispose();
  }
});

test("the row unloaded: the sheet goes, and nothing more is asked", async () => {
  const { root, row, kernel } = await page();
  try {
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    await row.fiber.dispose();
    await vi.waitFor(() => expect(sheet()).toBeNull());
    kernel.need();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(sheet()).toBeNull();
  } finally {
    await root.fiber.dispose();
  }
});
