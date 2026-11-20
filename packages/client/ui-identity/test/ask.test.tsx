// @vitest-environment happy-dom
//
// The ask for an identity (src/client): someone with no identity here is
// asked to make one or log in when something they just did is to be signed,
// and not before. The kernel's side (a write refused for want of an identity
// sends store/no-identity first) is packages/device test/no-identity.test.ts;
// here the event is sent as the store sends it. The sheet's screen is kept in
// screens/ask.html.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ViewService } from "@pol/device";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { domain } from "@pol/ui/words";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { AskIdentity } from "../src/client/ask.tsx";
import { askWhenNeeded } from "../src/client/asker.ts";

// The words are the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  vi.useRealTimers();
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

test("the sheet's screen is as kept: the welcome's words, 登录 and 新建身份, and a way to close it", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const nothing = (): void => {};
  await act(async () =>
    root.render(
      <AskIdentity
        {...standardKit()}
        useAsking={hookOf(true)}
        make={nothing}
        login={nothing}
        close={nothing}
        words={words}
        t={domain("pol-identity")}
      />,
    ),
  );
  // The sheet is drawn in its own layer at the end of the body (ui-kit's Sheet).
  const html = lines((document.querySelector(".ui-sheet") as HTMLElement).outerHTML);
  act(() => root.unmount());
  expect(html).toBe(readFileSync(join(import.meta.dirname, "screens", "ask.html"), "utf8"));
});

// ---- through the frame ----

/** The page's frame with the ask on it, as the row lays it (client/index.ts), without the identity service. */
async function page(): Promise<{ root: Context; ask: Context; asked: () => Promise<void> | undefined }> {
  const root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  let ask!: Context;
  await root.plugin({
    name: "ask",
    inject: ["slots", "layout"],
    apply(ctx: Context) {
      ask = ctx;
      askWhenNeeded(ctx, words);
    },
  });
  return { root, ask, asked: () => root.bail("store/no-identity", "pol/note") };
}

const sheet = (): HTMLElement | null => document.querySelector(".ui-sheet");
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>(".ui-sheet button")].find((b) => b.textContent === text);
const tap = (): void => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));

test("a write the page makes by itself asks no one; one right after the person's tap asks once, and ends when they close it", async () => {
  const { root, asked } = await page();
  try {
    // Nobody tapped: refused at once, nothing over the page.
    expect(asked()).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sheet()).toBeNull();

    tap();
    const first = asked();
    expect(first).toBeInstanceOf(Promise);
    await vi.waitFor(() => expect(sheet()?.querySelector(".ui-sheet-title")?.textContent).toBe("欢迎来到本城"));
    expect(sheet()?.textContent).toContain("这台设备上还没有身份。");
    // Another write while it is open waits on the same ask: one sheet.
    expect(asked()).toBe(first);
    expect(document.querySelectorAll(".ui-sheet")).toHaveLength(1);

    let done = false;
    void first?.then(() => {
      done = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(done).toBe(false);
    const close = sheet()?.querySelector(".ui-sheet-close");
    if (!(close instanceof HTMLElement)) throw new Error("the sheet has no way to close it");
    close.click();
    await vi.waitFor(() => expect(done).toBe(true));
    await vi.waitFor(() => expect(sheet()).toBeNull());
    expect(root.layout.panelInfo.getSnapshot().path).toBe("/");

    // A tap long ago is not this write's.
    vi.useFakeTimers({ toFake: ["Date"] });
    tap();
    vi.setSystemTime(Date.now() + 60_000);
    expect(asked()).toBeUndefined();
  } finally {
    await root.fiber.dispose();
  }
});

test("新建身份 and 登录 lead to their pages and end the ask; a move to another page ends it too", async () => {
  const { root, asked } = await page();
  try {
    for (const [word, path] of [
      ["新建身份", "/new"],
      ["登录", "/receive"],
    ] as const) {
      root.layout.go("/");
      tap();
      const waiting = asked();
      await vi.waitFor(() => expect(button(word)).toBeDefined());
      button(word)?.click();
      await waiting;
      await vi.waitFor(() => expect(sheet()).toBeNull());
      expect(root.layout.panelInfo.getSnapshot().path).toBe(path);
    }

    root.layout.go("/");
    tap();
    const waiting = asked();
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    root.layout.go("/elsewhere");
    await waiting;
    await vi.waitFor(() => expect(sheet()).toBeNull());
  } finally {
    await root.fiber.dispose();
  }
});

test("the row unloaded: the sheet goes, the write waiting on it is refused, and nothing more is asked", async () => {
  const { root, ask, asked } = await page();
  try {
    tap();
    const waiting = asked();
    await vi.waitFor(() => expect(sheet()).not.toBeNull());
    await ask.fiber.dispose();
    await waiting;
    await vi.waitFor(() => expect(sheet()).toBeNull());
    tap();
    expect(asked()).toBeUndefined();
  } finally {
    await root.fiber.dispose();
  }
});
