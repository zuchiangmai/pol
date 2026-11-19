// @vitest-environment happy-dom
// The kernel's renderer: what apps draw is data; only listed tags and
// properties, and links to http(s) only, become DOM.

import { expect, test, vi } from "vitest";
import { RenderError, redrawInto, renderView, type View, v } from "../src/index.ts";

function draw(view: View): HTMLElement {
  const box = document.createElement("div");
  box.append(renderView(view, document));
  return box;
}

test("listed tags, text and properties become DOM; text stays text", () => {
  const box = draw(v("section", { class: "card" }, v("h2", {}, "体重"), v("p", {}, "<b>72</b> kg"), [1, " ", false, null]));
  expect(box.innerHTML).toBe('<section class="card"><h2>体重</h2><p>&lt;b&gt;72&lt;/b&gt; kg</p>1 </section>');
});

test("callbacks run, and what they throw is reported, not thrown", () => {
  const clicked = vi.fn();
  const report = vi.fn();
  const box = document.createElement("div");
  box.append(
    renderView(
      [
        v("button", { onClick: clicked }, "a"),
        v(
          "button",
          {
            onClick: () => {
              throw new Error("broken");
            },
          },
          "b",
        ),
      ],
      document,
      report,
    ),
  );
  for (const button of box.querySelectorAll("button")) button.click();
  expect(clicked).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledWith(new Error("broken"));
});

test("an unlisted tag, an unlisted property, or a link that is not http(s) fails as it is drawn", () => {
  expect(() => draw({ tag: "script" as never, props: {}, children: ["alert(1)"] })).toThrow(RenderError);
  expect(() => draw({ tag: "div", props: { innerHTML: "<img onerror=x>" } as never, children: [] })).toThrow(/takes no innerHTML/);
  expect(() => draw(v("a", { href: "javascript:alert(1)" }, "x"))).toThrow(/http\(s\) only/);
  expect(draw(v("a", { href: "https://zuzalu.ink/" }, "x")).innerHTML).toContain('href="https://zuzalu.ink/"');
});

test("vars sets CSS variables to numbers; not other properties, not strings", () => {
  const box = draw(v("article", { class: "pp-visa", vars: { "--h": 212 } }));
  expect((box.firstChild as HTMLElement).style.getPropertyValue("--h")).toBe("212");
  expect(() => draw(v("div", { vars: { position: 1 } }))).toThrow(/not a CSS variable name/);
  expect(() => draw(v("div", { vars: { "--bg": "url(https://x/)" as never } }))).toThrow(/takes a number/);
  expect(() => draw(v("div", { vars: { "--h": Number.NaN } }))).toThrow(/takes a number/);
});

test("a click goes to the innermost handler only; something clickable that is not a button is reached by keyboard", () => {
  const card = vi.fn();
  const install = vi.fn();
  const box = draw(v("article", { class: "card", onClick: card }, v("button", { onClick: install }, "安装")));
  (box.querySelector("button") as HTMLButtonElement).click();
  expect(install).toHaveBeenCalledTimes(1);
  expect(card).not.toHaveBeenCalled();

  const article = box.querySelector("article") as HTMLElement;
  expect([article.getAttribute("role"), article.tabIndex]).toEqual(["button", 0]);
  article.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(card).toHaveBeenCalledTimes(1);
  expect(box.querySelector("button")?.hasAttribute("role")).toBe(false);
});

test("a sigil is the same for the same identity and differs for another", () => {
  const a = draw(v("sigil", { value: "did:zu:aaaa", size: 56 })).innerHTML;
  expect(draw(v("sigil", { value: "did:zu:aaaa", size: 56 })).innerHTML).toBe(a);
  expect(draw(v("sigil", { value: "did:zu:bbbb", size: 56 })).innerHTML).not.toBe(a);
  expect(a).toContain('width="56"');
  expect(() => draw(v("div", { size: 3 }))).toThrow(/takes no size/);
});

test("typing hands the app the text, not while an input method is composing; a redraw keeps the field and its caret", () => {
  const typed = vi.fn();
  const box = document.createElement("div");
  document.body.append(box);
  const page = (value: string): Node[] => [
    renderView(v("div", {}, v("input", { value, onInput: typed }), v("span", {}, `${value.length}`)), document),
  ];
  redrawInto(box, page(""));
  const field = box.querySelector("input") as HTMLInputElement;
  field.focus();
  field.value = "ab";
  field.dispatchEvent(new InputEvent("input", { isComposing: false }));
  expect(typed).toHaveBeenLastCalledWith("ab");

  // Pinyin on its way to 你: the app hears nothing until the composition ends, and then the text.
  typed.mockClear();
  field.value = "abni";
  field.dispatchEvent(new InputEvent("input", { isComposing: true }));
  expect(typed).not.toHaveBeenCalled();
  field.value = "ab你";
  field.dispatchEvent(new CompositionEvent("compositionend", { data: "你" }));
  expect(typed).toHaveBeenLastCalledWith("ab你");

  // The app draws again with what it heard: the new field has the focus, the caret where it was, and what follows is new.
  field.setSelectionRange(1, 1);
  redrawInto(box, page("ab你"));
  const again = box.querySelector("input") as HTMLInputElement;
  expect(again).not.toBe(field);
  expect(document.activeElement).toBe(again);
  expect([again.selectionStart, again.selectionEnd]).toEqual([1, 1]);
  expect(box.querySelector("span")?.textContent).toBe("3");
  box.remove();
});

test("a file input hands the app the picked file's name, size and text, never the File", async () => {
  const picked = vi.fn();
  const box = draw(v("input", { type: "file", accept: ".js", onFile: picked }));
  const input = box.querySelector("input") as HTMLInputElement;
  expect(input.getAttribute("accept")).toBe(".js");
  const file = new File(["(require) => ({ apply() {} })"], "hello-1.0.0.js", { type: "text/javascript" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  input.dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(picked).toHaveBeenCalledWith({ name: "hello-1.0.0.js", size: 29, text: "(require) => ({ apply() {} })" }));
  expect(() => draw(v("input", { onFile: picked }))).toThrow(RenderError);
  expect(() => draw(v("input", { type: "text", accept: ".js" }))).toThrow(RenderError);
});
