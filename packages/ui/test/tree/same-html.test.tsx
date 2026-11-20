// @vitest-environment happy-dom
//
// TreeView draws what the kernel's DOM renderer draws (packages/device
// render.ts), for the same tree: the same tags, attributes, classes, roles
// and tab stops, links' rel, SVG and CSS variables, and the same state in
// each field. The trees: the kernel's own test's, one for each of
// @pol/app-kit's ui parts, and the first page of four workshop apps as a
// person sees it after using it a little. A tree the kernel does not draw is
// refused by both with the same error.

import { ui } from "@pol/app-kit";
import { type AppModule, start, type TestDevice } from "@pol/app-kit/testing";
import { RenderError, renderView, type View, v } from "@pol/device";
import * as archive from "@pol-market/archive";
import * as bulletin from "@pol-market/bulletin";
import * as events from "@pol-market/events";
import * as plaza from "@pol-market/plaza";
import { afterEach, describe, expect, test } from "vitest";
import { shownByDom, shownByReact } from "./renderers.tsx";

afterEach(() => {
  document.body.replaceChildren();
});

const noop = (): void => {};
const fail = (): void => {
  throw new Error("broken");
};

/** The trees packages/device/test/view.test.ts draws, and a few more of what the kernel takes. */
const KERNEL: Readonly<Record<string, View>> = {
  "text stays text": v("section", { class: "card" }, v("h2", {}, "体重"), v("p", {}, "<b>72</b> kg"), [1, " ", false, null]),
  "buttons with callbacks": [v("button", { onClick: noop }, "a"), v("button", { onClick: fail }, "b")],
  "a link out": v("a", { href: "https://zuzalu.ink/" }, "x"),
  "a link within the page": v("a", { href: "/workshop/app/x?y=1#z", title: "去工坊" }, "工坊"),
  "CSS variables": v("article", { class: "pp-visa", vars: { "--h": 212, "--p": 0.25, "--n": -3 } }),
  "a clickable card with a button": v("article", { class: "card", onClick: noop }, v("button", { onClick: noop }, "安装")),
  "a sigil": v("sigil", { value: "did:zu:aaaa", size: 56 }),
  "a field and what follows it": v("div", {}, v("input", { value: "ab你", onInput: noop }), v("span", {}, "3")),
  "a file input": v("input", { type: "file", accept: ".js", onFile: noop }),
  "an icon, a QR code, a sigil with a class": [
    v("icon", { name: "p-heroes", class: "pic" }),
    v("qr", { value: "https://zuzalu.ink/invite/abc", class: "big" }),
    v("sigil", { value: "did:zu:p5zgkpnoari25tsncyar75vb", class: "me" }),
  ],
  "a select with its value": v(
    "select",
    { value: "b", onInput: noop },
    v("option", { value: "a" }, "甲"),
    v("option", { value: "b" }, "乙"),
    v("option", { value: "c", disabled: true }, "丙"),
  ),
  "a checkbox, checked and not": [
    v("label", {}, v("input", { type: "checkbox", checked: true, onToggle: noop }), "公开"),
    v("label", {}, v("input", { type: "checkbox", checked: false }), "置顶"),
  ],
  "a textarea, with its value and with text in it": [
    v("textarea", { value: "上午九点", placeholder: "正文", onInput: noop }),
    v("textarea", {}, "写在里面的", 1),
  ],
  "fields of each type": (["text", "number", "password", "search", "date", "time", "datetime-local"] as const).map((type) =>
    v("input", { type, value: type === "number" ? "3" : "", placeholder: type, disabled: type === "password" }),
  ),
  "disabled and value where they draw nothing": [v("div", { disabled: true, value: "x" }, "d"), v("span", { checked: true })],
  "value where it is an attribute": [v("button", { value: "x", disabled: false }, "b"), v("li", { value: "3" }), v("li", { value: "abc" })],
  "a pager": v("div", { class: "pp-book", pager: { page: 0, per: 1, onPage: noop } }, v("section", {}, "1"), v("section", {}, "2")),
  "a clickable pager": v("div", { class: "book", onClick: noop, pager: { page: 0, per: 1, onPage: noop } }, v("section", {}, "1")),
  "a table": v(
    "table",
    {},
    v("thead", {}, v("tr", {}, v("th", {}, "名"), v("th", {}, "数"))),
    v("tbody", {}, v("tr", {}, v("td", {}, "a"), v("td", {}, 1))),
  ),
  "lists in lists, and nothing": ["a", ["b", null, [undefined, true, 0]], v("hr", {}, "never shown"), ""],
  "every tag": v(
    "div",
    {},
    ...(
      [
        "section",
        "header",
        "footer",
        "p",
        "span",
        "strong",
        "em",
        "small",
        "code",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "ul",
        "ol",
        "li",
        "nav",
        "aside",
        "b",
        "i",
        "dl",
        "dt",
        "dd",
        "label",
        "article",
      ] as const
    ).map((tag) => v(tag, { class: tag }, tag)),
  ),
};

/** One tree for each part @pol/app-kit's ui builds an app's page from. */
const KIT: Readonly<Record<keyof typeof ui, View>> = {
  v: ui.v("p", { class: "x" }, "v"),
  icon: ui.icon("i-check"),
  page: ui.page(
    { title: "布告栏", sub: "本城告示", back: noop, actions: ui.button("写告示", noop, { tone: "accent", icon: "i-plus" }) },
    ui.note("还没有告示。"),
  ),
  section: [ui.section("近期", ui.list(ui.row({ title: "读书会" }))), ui.section(undefined, "无题")],
  tabs: ui.tabs(
    [
      ["all", "全部"],
      ["mine", "我的"],
    ],
    "mine",
    noop,
  ),
  row: [
    ui.row({ title: "读书会", sub: "天台", lead: ui.dateBlock(11, 20), end: ui.chip("已报名", "ok"), onClick: noop }),
    ui.row({ title: "只有题" }),
  ],
  list: ui.list(ui.row({ title: "a" }), ui.row({ title: "b" })),
  card: [
    ui.card({
      title: "周五停水",
      meta: "11月20日",
      body: ui.prose("上午九点\n\n到十二点"),
      foot: ui.button("撤下", noop, { small: true }),
      onClick: noop,
    }),
    ui.card({}),
  ],
  grid: ui.grid(ui.card({ title: "x" }), ui.card({ title: "y" })),
  empty: [ui.empty("还没有告示。", ui.button("写告示", noop)), ui.empty("没有了。")],
  prose: ui.prose("一段\n\n两段\n\n\n三段\n\n  "),
  chip: [ui.chip("x"), ui.chip("y", "accent"), ui.chip("z", "ok"), ui.chip("w", "warn"), ui.chip(3, "bad")],
  unsent: [ui.unsent({ pending: true }), ui.unsent({ pending: false })],
  note: [ui.note("好了"), ui.note("留意", "warn"), ui.note("坏了", "bad")],
  needs: ui.needs("文件"),
  stat: ui.stat(12, "居民"),
  stats: ui.stats(ui.stat(12, "居民"), ui.stat("3", "活动")),
  meter: [ui.meter(0.4), ui.meter(2, "warn"), ui.meter(Number.NaN, "ok"), ui.meter(-1)],
  facts: ui.facts(["地点", "天台"], false, undefined, ["时间", ui.dateBlock(1, 2)]),
  dateBlock: ui.dateBlock(11, 20),
  qr: ui.qr("https://zuzalu.ink/invite/abc"),
  link: [ui.link("官网", "https://zuzalu.ink"), ui.link("坏的", "javascript:alert(1)"), ui.link("无", undefined)],
  who: [ui.who("did:zu:p5zgkpnoari25tsncyar75vb", "Ada"), ui.who("did:zu:bob")],
  short: ui.short("did:zu:p5zgkpnoari25tsncyar75vb"),
  button: [
    ui.button("a", noop),
    ui.button("b", noop, { tone: "accent", disabled: true, icon: "i-check", small: true, net: true }),
    ui.button("c", noop, { tone: "ghost" }),
    ui.button("d", noop, { tone: "bad" }),
  ],
  actions: ui.actions(ui.button("取消", noop, { tone: "ghost" }), ui.button("发布", noop, { tone: "accent" })),
  field: [
    ui.field("标题", ui.input("周五停水", noop, { placeholder: "写一个标题" }), "最多 40 字"),
    ui.field("正文", ui.textarea("", noop)),
  ],
  input: [
    ui.input("2026-11-20", noop, { type: "date" }),
    ui.input("3", noop, { type: "number" }),
    ui.input("", noop, { type: "search", placeholder: "搜索" }),
    ui.input("周五", noop),
  ],
  textarea: [ui.textarea("上午九点", noop, "正文"), ui.textarea("", noop)],
  select: ui.select(
    [
      ["a", "甲"],
      ["b", "乙"],
    ],
    "b",
    noop,
  ),
  toggle: [ui.toggle("公开", true, noop), ui.toggle("置顶", false, noop)],
  form: ui.form(ui.field("x", ui.input("", noop)), ui.actions(ui.button("ok", noop))),
  choice: ui.choice(
    [
      ["d", "天"],
      ["w", "周"],
    ],
    "w",
    noop,
  ),
};

const sameFor = async (view: View): Promise<void> => {
  expect(await shownByReact(view)).toBe(shownByDom(view));
};

describe("the kernel's trees", () => {
  for (const [name, view] of Object.entries(KERNEL)) test(name, () => sameFor(view));
});

describe("app-kit's ui parts", () => {
  test("there is a tree here for every part", () => {
    expect(Object.keys(KIT).sort()).toEqual(Object.keys(ui).sort());
  });
  for (const [name, view] of Object.entries(KIT)) test(name, () => sameFor(view));
});

/** An app's first page as it draws it on a test device: with the records `seed` puts there before it opens, after `use`. */
async function firstPage(
  app: AppModule,
  options: Parameters<typeof start>[1],
  steps: { readonly seed?: (device: TestDevice) => void; readonly use?: (device: TestDevice) => Promise<void> },
): Promise<View> {
  const device = start(app, options);
  steps.seed?.(device);
  await device.open();
  await steps.use?.(device);
  return device.open("");
}

describe("workshop apps' first pages", () => {
  test("布告栏, with a notice on it", async () => {
    const view = await firstPage(
      bulletin,
      { me: "did:zu:ada", roles: ["coordinator"] },
      {
        use: async (device) => {
          await device.click("写告示");
          await device.fill("标题", "周五停水");
          await device.fill("正文", "上午九点到十二点。");
          await device.click("发布");
        },
      },
    );
    expect(shownByDom(view)).toContain("周五停水");
    await sameFor(view);
  });

  test("活动, with an event the host made", async () => {
    const view = await firstPage(
      events,
      { me: "did:zu:ada", roles: ["coordinator"] },
      {
        use: async (device) => {
          await device.click("新建活动");
          await device.fill("标题", "读书会");
          await device.fill("开始", "2026-11-20T19:00");
          await device.fill("结束", "2026-11-20T21:00");
          await device.fill("地点", "天台");
          await device.click("发布");
        },
      },
    );
    expect(shownByDom(view)).toContain("读书会");
    await sameFor(view);
  });

  test("档案馆, with a link a curator added", async () => {
    const residents = ["did:zu:ada", "did:zu:bob"];
    const view = await firstPage(
      archive,
      { me: "did:zu:ada", roles: ["curator"], residents },
      {
        use: async (device) => {
          device.seed("did:zu:ada", {
            type: "ev/event",
            key: "e1",
            to: "did:zu:city",
            body: { title: "开幕夜", start: 1, end: 2, place: "广场", about: "" },
          });
          await device.click("添加素材");
          await device.fill("标题", "开幕回顾");
          await device.fill("链接", "https://example.org/a");
          await device.fill("活动", "did:zu:ada~e1");
          await device.fill("标签", "回顾， 照片");
          await device.click("添加");
        },
      },
    );
    expect(shownByDom(view)).toContain("开幕回顾");
    await sameFor(view);
  });

  // 健康 and 健康服务台 are tested on the owner's computer only (.gitignore): their pages are not among these.
  test("广场, with past events and their material, a link that is not http(s) among it", async () => {
    const now = Date.UTC(2026, 10, 18, 12, 0);
    const day = 86_400_000;
    const view = await firstPage(
      plaza,
      { me: "did:zu:ada", roles: ["curator"], now },
      {
        seed: (device) => {
          for (const [title, start] of [
            ["读书会", now - 3 * day],
            ["观星夜", now - day],
          ] as const) {
            device.seed("did:zu:ada", {
              type: "ev/event",
              key: title,
              to: "did:zu:city",
              body: { title, start, end: start + 7_200_000, place: "屋顶", about: "" },
            });
          }
          const item = (key: string, body: Record<string, string>) => ({ type: "arc/item", key, to: "did:zu:city", body });
          device.seed("did:zu:bob", item("n1", { kind: "note", title: "读书笔记", text: "第三章讲公地。", event: "did:zu:ada~读书会" }));
          device.seed(
            "did:zu:bob",
            item("l1", { kind: "link", title: "星图", url: "https://example.org/sky", event: "did:zu:ada~观星夜" }),
          );
          device.seed("did:zu:bob", item("l2", { kind: "link", title: "坏链接", url: "javascript:alert(1)", event: "did:zu:ada~观星夜" }));
        },
      },
    );
    expect(shownByDom(view)).toContain("第三章讲公地。");
    await sameFor(view);
  });
});

/** Trees the kernel does not draw, each for a different reason. */
const REFUSED: Readonly<Record<string, View>> = {
  "an unlisted tag": { tag: "script" as never, props: {}, children: ["alert(1)"] },
  "an unlisted property": { tag: "div", props: { innerHTML: "<img onerror=x>" } as never, children: [] },
  "a link that is not http(s)": v("a", { href: "javascript:alert(1)" }, "x"),
  "not an address": v("a", { href: "http://[::1" }, "x"),
  "href on something not a link": v("div", { href: "https://zuzalu.ink/" }),
  "type on something not an input": v("button", { type: "text" }),
  "accept on an input not for files": v("input", { type: "text", accept: ".js" }),
  "onFile on an input not for files": v("input", { onFile: noop }),
  "size on something not a sigil": v("div", { size: 3 }),
  "a CSS property that is not a variable": v("div", { vars: { position: 1 } }),
  "a CSS variable that is not a number": v("div", { vars: { "--bg": "url(https://x/)" as never } }),
  "a CSS variable that is not finite": v("div", { vars: { "--h": Number.POSITIVE_INFINITY } }),
  "an icon with more than a name and a class": v("icon", { name: "i-check", title: "x" }),
  "an icon name of another form": v("icon", { name: "../x" }),
  "a QR code with nothing to encode": v("qr", {}),
  "a QR code too long": v("qr", { value: "x".repeat(8000) }),
  "a sigil with more than its three": v("sigil", { value: "did:zu:a", name: "x" }),
  "a sigil of nothing": v("sigil", { size: 20 }),
  "a sigil of no size": v("sigil", { value: "did:zu:a", size: 0 }),
  "the first wrong thing, in order": v("div", {}, v("p", {}, v("b", { size: 1 })), v("a", { href: "data:x" })),
  "a wrong child of an input, which is never shown": v("input", {}, v("b", { size: 1 })),
};

describe("trees the kernel does not draw", () => {
  for (const [name, view] of Object.entries(REFUSED)) {
    test(name, async () => {
      let refused: unknown;
      try {
        renderView(view, document);
      } catch (err) {
        refused = err;
      }
      expect(refused).toBeInstanceOf(RenderError);
      const shown = shownByReact(view);
      await expect(shown).rejects.toBeInstanceOf(RenderError);
      await expect(shown).rejects.toMatchObject({ name: "RenderError", message: (refused as Error).message });
    });
  }
});
