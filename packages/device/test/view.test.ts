// What an app draws is data, and is checked before anything draws it
// (view.ts `checkView`): only listed tags and properties, links to http(s)
// only, CSS variables as numbers. What the check gives is what @pol/ui's
// TreeView draws; its tests (packages/ui test/tree) hold what each element
// comes to on the page, and what a click, a key or typing does there.

import { checkView, RenderError, type View, v } from "@pol/contract/view";
import { expect, test } from "vitest";

const check = (view: View) => checkView(view, "https://pol.test/");

test("listed tags, text and properties are taken; text stays text", () => {
  expect(check(v("section", { class: "card" }, v("h2", {}, "体重"), v("p", {}, "<b>72</b> kg"), [1, " ", false, null]))).toMatchObject({
    kind: "element",
    tag: "section",
    children: [
      { kind: "element", tag: "h2", children: ["体重"] },
      { kind: "element", tag: "p", children: ["<b>72</b> kg"] },
      ["1", " ", null, null],
    ],
  });
});

test("an unlisted tag, an unlisted property, or a link that is not http(s) is refused", () => {
  expect(() => check({ tag: "script" as never, props: {}, children: ["alert(1)"] })).toThrow(RenderError);
  expect(() => check({ tag: "div", props: { innerHTML: "<img onerror=x>" } as never, children: [] })).toThrow(/takes no innerHTML/);
  expect(() => check(v("a", { href: "javascript:alert(1)" }, "x"))).toThrow(/http\(s\) only/);
  expect(() => check(v("a", { href: "https://zuzalu.ink/" }, "x"))).not.toThrow();
});

test("vars sets CSS variables to numbers; not other properties, not strings", () => {
  expect(() => check(v("article", { class: "pp-visa", vars: { "--h": 212 } }))).not.toThrow();
  expect(() => check(v("div", { vars: { position: 1 } }))).toThrow(/not a CSS variable name/);
  expect(() => check(v("div", { vars: { "--bg": "url(https://x/)" as never } }))).toThrow(/takes a number/);
  expect(() => check(v("div", { vars: { "--h": Number.NaN } }))).toThrow(/takes a number/);
});

test("a size is a sigil's only; a file input's accept and onFile are a file input's only", () => {
  expect(check(v("sigil", { value: "did:zu:aaaa", size: 56 }))).toMatchObject({ kind: "sigil" });
  expect(() => check(v("div", { size: 3 }))).toThrow(/takes no size/);
  expect(() => check(v("input", { type: "file", accept: ".js", onFile: () => {} }))).not.toThrow();
  expect(() => check(v("input", { onFile: () => {} }))).toThrow(RenderError);
  expect(() => check(v("input", { type: "text", accept: ".js" }))).toThrow(RenderError);
});
