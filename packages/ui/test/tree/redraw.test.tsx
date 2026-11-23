// @vitest-environment happy-dom
//
// What the person had stays through a redraw: the focus, the caret, how far
// a part was scrolled, and the page a pager is on. TreeView keeps the
// elements, and with them the focus and the scroll, and puts in by hand what
// React would not (a field's value, a pager's page). These tests ran against
// the kernel's DOM renderer too until it was deleted, which built new elements
// and carried these over by position; what only TreeView does is said in its
// own tests.

import { type View, v } from "@pol/contract/view";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type Page, RENDERERS, react } from "./renderers.tsx";

let page: Page | undefined;
afterEach(() => {
  page?.close();
  page = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const one = <E extends Element>(box: Element, selector: string): E => {
  const found = box.querySelector<E>(selector);
  if (!found) throw new Error(`nothing is ${selector}`);
  return found;
};

const typeInto = (field: HTMLInputElement, text: string): void => {
  field.value = text;
  field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: false }));
};

/** A page that follows a draft: a count above the field, and the field with what the app holds. */
function draft(): { text: string; tree: () => View } {
  const state = {
    text: "abc",
    tree: (): View =>
      v(
        "div",
        {},
        v("span", {}, String(state.text.length)),
        v("input", {
          value: state.text,
          onInput: (text) => {
            state.text = text;
          },
        }),
      ),
  };
  return state;
}

describe.each(RENDERERS)("$name", (renderer) => {
  test("a redraw keeps the focus in the field, and its caret", async () => {
    const app = draft();
    const p = await renderer.open(app.tree);
    page = p;
    const field = one<HTMLInputElement>(p.box, "input");
    field.focus();
    await p.act(() => typeInto(field, "abcd"));
    field.setSelectionRange(1, 2);
    await p.redraw();
    const again = one<HTMLInputElement>(p.box, "input");
    expect(document.activeElement).toBe(again);
    expect([again.value, again.selectionStart, again.selectionEnd]).toEqual(["abcd", 1, 2]);
    expect(one(p.box, "span").textContent).toBe("4");
  });

  test("a field takes the value the app gives it, keeping its caret; what the app did not take does not stay", async () => {
    const app = draft();
    const p = await renderer.open(app.tree);
    page = p;
    const field = one<HTMLInputElement>(p.box, "input");
    field.focus();
    field.setSelectionRange(1, 1);
    app.text = "ABC";
    await p.redraw();
    let again = one<HTMLInputElement>(p.box, "input");
    expect([again.value, again.selectionStart, again.selectionEnd]).toEqual(["ABC", 1, 1]);

    // Sent: the app clears its draft.
    app.text = "";
    await p.redraw();
    expect(one<HTMLInputElement>(p.box, "input").value).toBe("");

    // Typed into a field whose app keeps nothing: the next redraw shows the app's value again.
    const fixed = await renderer.open(() => v("input", { class: "fixed", value: "zuzalu.ink/i/abc", onInput: () => {} }));
    again = one<HTMLInputElement>(fixed.box, "input");
    await fixed.act(() => typeInto(again, "zuzalu.ink/i/abcX"));
    await fixed.redraw();
    expect(one<HTMLInputElement>(fixed.box, "input").value).toBe("zuzalu.ink/i/abc");
    fixed.close();
  });

  test("a redraw keeps how far a part was scrolled", async () => {
    let rows = 30;
    const p = await renderer.open(() =>
      v(
        "ul",
        { class: "k-list" },
        Array.from({ length: rows }, (_, i) => v("li", {}, String(i))),
      ),
    );
    page = p;
    const list = one<HTMLElement>(p.box, "ul");
    list.scrollTop = 120;
    rows = 31;
    await p.redraw();
    expect(one<HTMLElement>(p.box, "ul").scrollTop).toBe(120);
    expect(one<HTMLElement>(p.box, "ul").children).toHaveLength(31);
  });

  test("a pager opens on the app's page, stays on the page the person turned to, and goes to the page the app asks for", async () => {
    const clock = { now: Date.UTC(2026, 10, 20, 12) };
    vi.spyOn(Date, "now").mockImplementation(() => clock.now);
    layOutBook();
    const app = { page: 2, per: 1, heard: [] as [number, number][] };
    const p = await renderer.open(() =>
      v(
        "div",
        {},
        v(
          "button",
          {
            onClick: () => {
              app.page = 3;
            },
          },
          "第四页",
        ),
        v(
          "div",
          {
            class: "book",
            pager: {
              page: app.page,
              per: app.per,
              onPage: (at, per) => {
                app.page = at;
                app.per = per;
                app.heard.push([at, per]);
              },
            },
          },
          ["一", "二", "三", "四"].map((word) => v("section", {}, word)),
        ),
      ),
    );
    page = p;
    const book = (): HTMLElement => one<HTMLElement>(p.box, ".book");
    expect(book().scrollLeft).toBe(2 * PAGE);
    expect(book().tabIndex).toBe(0);

    // Drawn again for something else: it stays, and the app hears nothing.
    await p.redraw();
    expect(book().scrollLeft).toBe(2 * PAGE);

    // The person scrolls back a page by hand; once the scrolling rests, the app hears where it is, and it stays there.
    await p.act(async () => {
      book().dispatchEvent(new Event("pointerdown", { bubbles: true }));
      book().scrollLeft = PAGE;
      // While the person's move is under way, a redraw does not pull the pager back to the app's page.
      await p.redraw();
      expect(book().scrollLeft).toBe(PAGE);
      book().dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(app.heard).toEqual([[1, 1]]);
    expect(book().scrollLeft).toBe(PAGE);

    // A moment later the app asks for the fourth page.
    clock.now += 1000;
    await p.act(() => one<HTMLButtonElement>(p.box, "button").click());
    expect(book().scrollLeft).toBe(3 * PAGE);

    // The arrow keys turn a page; the app hears it.
    await p.act(async () => {
      const event = new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true });
      book().dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      book().dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    expect(book().scrollLeft).toBe(2 * PAGE);
    expect(app.heard).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });
});

describe("TreeView only", () => {
  test("keeps the field itself, so a redraw while an input method composes leaves the composition alone", async () => {
    const app = draft();
    const p = await react.open(app.tree);
    page = p;
    const field = one<HTMLInputElement>(p.box, "input");
    field.focus();
    await p.act(() => typeInto(field, "ab"));
    await p.act(() => {
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      field.value = "abni";
      field.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    });
    // A record arrives and the app is drawn again, still holding "ab".
    await p.redraw();
    expect(one(p.box, "input")).toBe(field);
    expect(field.value).toBe("abni");
    expect(document.activeElement).toBe(field);
    await p.act(() => {
      field.value = "ab你";
      field.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "你" }));
    });
    await p.redraw();
    expect([app.text, field.value, one(p.box, "span").textContent]).toEqual(["ab你", "ab你", "3"]);

    // The app changes its mind while a composition is under way (it clears the draft): the field shows that.
    await p.act(() => {
      field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      field.value = "ab你h";
    });
    app.text = "";
    await p.redraw();
    expect(field.value).toBe("");
  });

  test("keeps the focus on the field it was in when a line appears above it (the DOM renderer went by position)", async () => {
    let failed: string | undefined;
    const p = await react.open(() => [
      failed === undefined ? null : v("p", { class: "k-note bad" }, failed),
      v("input", { value: "x", onInput: () => {} }),
    ]);
    page = p;
    const field = one<HTMLInputElement>(p.box, "input");
    field.focus();
    failed = "没有联网。";
    await p.redraw();
    expect(one(p.box, "input")).toBe(field);
    expect(document.activeElement).toBe(field);
  });
});

/** How wide a page of the book is, and the book. */
const PAGE = 100;

/**
 * happy-dom lays nothing out: here the book is one page wide and its pages lie side by side, moved by how far it is
 * scrolled; scrolling a page into view, or the book by an amount, scrolls it.
 */
function layOutBook(): void {
  const bookOf = (el: Element): HTMLElement | undefined =>
    el.classList.contains("book") ? (el as HTMLElement) : el.parentElement?.classList.contains("book") ? el.parentElement : undefined;
  const rect = (left: number): DOMRect => ({
    left,
    right: left + PAGE,
    width: PAGE,
    top: 0,
    bottom: 10,
    height: 10,
    x: left,
    y: 0,
    toJSON: () => ({}),
  });
  const plain = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const book = bookOf(this);
    if (!book) return plain.call(this);
    return this === book ? rect(0) : rect([...book.children].indexOf(this) * PAGE - book.scrollLeft);
  });
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    const book = this.parentElement;
    if (book?.classList.contains("book")) book.scrollLeft = [...book.children].indexOf(this) * PAGE;
  });
  vi.spyOn(Element.prototype, "scrollBy").mockImplementation(function (this: Element, options?: ScrollToOptions | number) {
    this.scrollLeft += typeof options === "object" ? (options.left ?? 0) : 0;
  });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
    return bookOf(this) === this ? PAGE : 0;
  });
}
