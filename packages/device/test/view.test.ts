// @vitest-environment happy-dom
// The kernel's renderer: what apps draw is data; only listed tags and
// properties, and links to http(s) only, become DOM.

import { expect, test, vi } from "vitest";
import { RenderError, renderView, type View, v } from "../src/index.ts";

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
