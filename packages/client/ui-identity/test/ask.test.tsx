// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as locale from "@pol/locale";
import { domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { AskIdentity } from "../src/client/ask.tsx";
import { askWhenNeeded } from "../src/client/asker.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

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
  const html = lines((document.querySelector(".ui-sheet") as HTMLElement).outerHTML);
  act(() => root.unmount());
  expect(html).toBe(readFileSync(join(import.meta.dirname, "screens", "ask.html"), "utf8"));
});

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
    expect(asked()).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sheet()).toBeNull();

    tap();
    const first = asked();
    expect(first).toBeInstanceOf(Promise);
    await vi.waitFor(() => expect(sheet()?.querySelector(".ui-sheet-title")?.textContent).toBe("欢迎来到本城"));
    expect(sheet()?.textContent).toContain("请先登录或注册账号。");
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

    vi.useFakeTimers({ toFake: ["Date"] });
    tap();
    vi.setSystemTime(Date.now() + 60_000);
    expect(asked()).toBeUndefined();
  } finally {
    await root.fiber.dispose();
  }
});

test("注册 and 登录 lead to their pages and end the ask; a move to another page ends it too", async () => {
  const { root, asked } = await page();
  try {
    for (const [word, path] of [
      ["注册", "/new"],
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
