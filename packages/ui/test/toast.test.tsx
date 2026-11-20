// @vitest-environment happy-dom
//
// The line said at the foot of the page (os.toast): a confirmation goes after a
// moment and when the person moves to another page; bad news stays longer, across
// pages. Its timing on its own with fake timers, then the shell's moves through
// the box an app's page is drawn in.

import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../src/index.ts";
import * as locale from "../src/locale.ts";
import { BAD_MS, CARRIED_MS, SAID_MS, type Said, type SaidStore, sayer } from "../src/overlay.tsx";
import * as renderer from "../src/renderer.ts";

// The words are V0.2's source words: the person here writes Simplified Chinese (as in ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function store(): SaidStore & { value: Said } {
  const s = {
    value: { text: "", bad: false, show: false } as Said,
    getSnapshot: () => s.value,
    set: (value: Said) => {
      s.value = value;
    },
  };
  return s;
}

test("a confirmation goes after a moment; bad news stays long enough to be read", () => {
  vi.useFakeTimers();
  const said = store();
  const line = sayer(said);
  line.say("已保存", false);
  vi.advanceTimersByTime(SAID_MS - 1);
  expect(said.value).toEqual({ text: "已保存", bad: false, show: true });
  vi.advanceTimersByTime(1);
  expect(said.value.show).toBe(false);

  line.say("没有网络", true);
  vi.advanceTimersByTime(SAID_MS);
  expect(said.value).toEqual({ text: "没有网络", bad: true, show: true });
  vi.advanceTimersByTime(BAD_MS - SAID_MS);
  expect(said.value.show).toBe(false);
  expect(SAID_MS).toBeLessThanOrEqual(3000);
  expect(BAD_MS).toBeGreaterThan(SAID_MS);
});

test("a confirmation goes when the person moves on, unless it was said as they were moved", () => {
  vi.useFakeTimers();
  const said = store();
  const line = sayer(said);
  // Said, then taken to the next page at once: it goes along.
  line.say("已恢复到草稿，发布后生效", false);
  vi.advanceTimersByTime(50);
  line.moved();
  expect(said.value.show).toBe(true);
  // A later move takes it down, before its time is up.
  vi.advanceTimersByTime(CARRIED_MS);
  line.moved();
  expect(said.value.show).toBe(false);
  // Its timer is gone with it: a new line is not cut short by the old one's.
  line.say("已保存", false);
  vi.advanceTimersByTime(SAID_MS - CARRIED_MS - 50);
  expect(said.value.show).toBe(true);
});

test("bad news stays across pages until its time, even when the timer runs late", () => {
  vi.useFakeTimers();
  const said = store();
  const line = sayer(said);
  line.say("没有网络", true);
  vi.advanceTimersByTime(SAID_MS + CARRIED_MS);
  line.moved();
  expect(said.value.show).toBe(true);
  // A page in the background runs its timers late: the clock passes the line's time and the timer has not run.
  vi.setSystemTime(Date.now() + BAD_MS);
  expect(said.value.show).toBe(true);
  line.moved();
  expect(said.value.show).toBe(false);
});

test("a new line takes the place of the one up, with its own time", () => {
  vi.useFakeTimers();
  const said = store();
  const line = sayer(said);
  line.say("已复制", false);
  vi.advanceTimersByTime(SAID_MS - 100);
  line.say("复制失败", true);
  vi.advanceTimersByTime(SAID_MS);
  expect(said.value).toEqual({ text: "复制失败", bad: true, show: true });
  line.stop();
  vi.advanceTimersByTime(BAD_MS);
  expect(said.value.show).toBe(true);
});

// ---- through the box the shell shows ----

/** An app's page that says bad news at the foot of the page, as 布告栏's does when the city will not take a notice down. */
function Page({ toast }: { toast: (text: string, bad?: boolean) => void }): ReactNode {
  return <button type="button" id="off" onClick={() => toast("没有网络", true)} />;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));
const at = (path: string): Place => ({ path, go: () => {}, to: () => {}, home: () => {} });

test("the shell's moves reach the line: bad news stays across pages until its time, a redraw is not a move", async () => {
  // Only the clock is faked: React and the view run on real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  const root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(UiService);
  try {
    await root.plugin(
      guarded({ inject: ["views"], apply: (ctx: Context) => void ctx.views.show("bulletin", { sources: {} }) }, "bulletin"),
    );
    await root.plugin({
      name: "bulletin-ui",
      inject: ["slots", "model.bulletin"],
      apply: (ctx: Context) => void ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "bulletin" }, Page)),
    });
    await vi.waitFor(() => expect(root.ui.has("bulletin")).toBe(true));
    const box = root.ui.surface("bulletin", at("")) as HTMLElement;
    document.body.append(box);
    await vi.waitFor(() => expect(box.querySelector("#off")).not.toBeNull(), { timeout: 5000 });
    (box.querySelector("#off") as HTMLElement).click();
    const toast = (): Element | null => box.querySelector("#toast");
    await vi.waitFor(() => expect(toast()?.className).toBe("show bad"));
    expect(toast()?.textContent).toBe("没有网络");

    // Another page: bad news is still up.
    vi.setSystemTime(Date.now() + SAID_MS);
    root.ui.leave();
    root.ui.surface("bulletin", at("other"));
    await settle();
    expect(toast()?.className).toBe("show bad");
    // Its time passes while its timer has not run (a page in the background): the same page drawn again leaves it up,
    // the next move takes it down.
    vi.setSystemTime(Date.now() + BAD_MS);
    root.ui.leave();
    root.ui.surface("bulletin", at("other"));
    await settle();
    expect(toast()?.className).toBe("show bad");
    root.ui.surface("bulletin", at(""));
    await vi.waitFor(() => expect(toast()?.className).toBe(""));
    expect(toast()?.textContent).toBe("没有网络");
  } finally {
    await root.fiber.dispose();
  }
});
