// @vitest-environment happy-dom
//
// What the person does reaches the app the same way through either renderer
// of its tree: the kernel's DOM renderer as the shell drives it now, and
// TreeView. Each test runs against both. Events are dispatched as a browser
// sends them (they bubble), which React needs and the DOM renderer does not.

import { v } from "@pol/device";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type Page, RENDERERS } from "./renderers.tsx";

let page: Page | undefined;
afterEach(() => {
  page?.close();
  page = undefined;
  document.body.replaceChildren();
});

const one = <E extends Element>(box: Element, selector: string): E => {
  const found = box.querySelector<E>(selector);
  if (!found) throw new Error(`nothing is ${selector}`);
  return found;
};

describe.each(RENDERERS)("$name", (renderer) => {
  test("a click goes to the innermost handler only, and no further up the page; a click on nothing an app handles does", async () => {
    const card = vi.fn();
    const install = vi.fn();
    const p = await renderer.open(() =>
      v("div", { class: "row" }, v("article", { onClick: card }, v("button", { onClick: install }, "安装"), v("span", {}, "说明"))),
    );
    page = p;
    const outside = vi.fn();
    document.body.addEventListener("click", outside);
    await p.act(() => one<HTMLButtonElement>(p.box, "button").click());
    expect(install).toHaveBeenCalledTimes(1);
    expect(card).not.toHaveBeenCalled();
    await p.act(() => one<HTMLElement>(p.box, "span").click());
    expect(card).toHaveBeenCalledTimes(1);
    expect(outside).not.toHaveBeenCalled();
    await p.act(() => one<HTMLElement>(p.box, ".row").click());
    expect(outside).toHaveBeenCalledTimes(1);
    document.body.removeEventListener("click", outside);
  });

  test("something clickable that is not a button is one for the keyboard: Enter and Space press it, and nothing else does", async () => {
    const card = vi.fn();
    const p = await renderer.open(() => v("article", { class: "card", onClick: card }, "卡片"));
    page = p;
    const article = one<HTMLElement>(p.box, "article");
    expect([article.getAttribute("role"), article.tabIndex]).toEqual(["button", 0]);
    const pressed: boolean[] = [];
    for (const key of ["Enter", " ", "a"]) {
      await p.act(() => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        one<HTMLElement>(p.box, "article").dispatchEvent(event);
        pressed.push(event.defaultPrevented);
      });
    }
    expect(card).toHaveBeenCalledTimes(2);
    expect(pressed).toEqual([true, true, false]);
  });

  test("typing hands the app the text, not while an input method composes but once it has, and draws nothing again", async () => {
    let draws = 0;
    const typed = vi.fn();
    const p = await renderer.open(() => {
      draws += 1;
      return v("input", { value: "", onInput: typed });
    });
    page = p;
    const field = one<HTMLInputElement>(p.box, "input");
    const drawn = draws;
    await p.act(() => {
      field.value = "ab";
      field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false }));
    });
    expect(typed).toHaveBeenLastCalledWith("ab");

    // Pinyin on its way to 你: the app hears nothing until the composition ends, and then the text.
    typed.mockClear();
    await p.act(() => {
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      field.value = "abni";
      field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    });
    expect(typed).not.toHaveBeenCalled();
    await p.act(() => {
      field.value = "ab你";
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你" }));
    });
    expect(typed).toHaveBeenLastCalledWith("ab你");
    expect(draws).toBe(drawn);
  });

  test("a select tells the app the option picked", async () => {
    const picked = vi.fn();
    const p = await renderer.open(() =>
      v("select", { value: "a", onInput: picked }, v("option", { value: "a" }, "甲"), v("option", { value: "b" }, "乙")),
    );
    page = p;
    await p.act(() => {
      const select = one<HTMLSelectElement>(p.box, "select");
      select.value = "b";
      select.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(picked).toHaveBeenLastCalledWith("b");
  });

  test("a checkbox tells the app whether it is checked, and the page is drawn again", async () => {
    let checked = false;
    let draws = 0;
    const p = await renderer.open(() => {
      draws += 1;
      return v(
        "label",
        {},
        v("input", {
          type: "checkbox",
          checked,
          onToggle: (now) => {
            checked = now;
          },
        }),
        "公开",
      );
    });
    page = p;
    const drawn = draws;
    await p.act(() => one<HTMLInputElement>(p.box, "input").click());
    expect(checked).toBe(true);
    expect(draws).toBe(drawn + 1);
    expect(one<HTMLInputElement>(p.box, "input").checked).toBe(true);
    await p.act(() => one<HTMLInputElement>(p.box, "input").click());
    expect(checked).toBe(false);
    expect(one<HTMLInputElement>(p.box, "input").checked).toBe(false);
  });

  test("a file input hands the app the picked file's name, size and text, never the File, and is emptied", async () => {
    const picked = vi.fn();
    const p = await renderer.open(() => v("input", { type: "file", accept: ".js", onFile: picked }));
    page = p;
    const input = one<HTMLInputElement>(p.box, "input");
    const file = new File(["(require) => ({ apply() {} })"], "hello-1.0.0.js", { type: "text/javascript" });
    const set: string[] = [];
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    Object.defineProperty(input, "value", {
      get: () => "C:\\fakepath\\hello-1.0.0.js",
      set: (to: string) => set.push(to),
      configurable: true,
    });
    await p.act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
    await vi.waitFor(() =>
      expect(picked).toHaveBeenCalledWith({ name: "hello-1.0.0.js", size: 29, text: "(require) => ({ apply() {} })" }),
    );
    // The same file picked again is a change too.
    expect(set).toEqual([""]);
  });

  test("what a callback throws, at once or later, goes to report, and the page is drawn again after each callback", async () => {
    const report = vi.fn();
    let draws = 0;
    const p = await renderer.open(() => {
      draws += 1;
      return [
        v(
          "button",
          {
            onClick: () => {
              throw new Error("at once");
            },
          },
          "a",
        ),
        v(
          "button",
          {
            onClick: async () => {
              await Promise.resolve();
              throw new Error("later");
            },
          },
          "b",
        ),
        v("button", { onClick: () => {} }, "c"),
      ];
    }, report);
    page = p;
    const press = async (label: string): Promise<void> => {
      const button = [...p.box.querySelectorAll("button")].find((b) => b.textContent === label);
      await p.act(() => button?.click());
    };
    let drawn = draws;
    await press("a");
    expect(report).toHaveBeenLastCalledWith(new Error("at once"));
    expect(draws).toBe(drawn + 1);
    drawn = draws;
    await press("b");
    expect(report).toHaveBeenLastCalledWith(new Error("later"));
    expect(draws).toBe(drawn + 1);
    drawn = draws;
    await press("c");
    expect(report).toHaveBeenCalledTimes(2);
    expect(draws).toBe(drawn + 1);
  });
});
