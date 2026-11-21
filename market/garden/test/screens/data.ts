// One set of made-up data for 花园's screens: a draft with every kind of
// block, the same site published, and what the proof blocks show. The view
// that came with pol and the page rewritten after DeepSeek Harness are drawn
// over it, and held to the same HTML (screens/*.html).

/** A picture of a page, as a draft keeps one before it is published: a data: URL. */
export const PNG = "data:image/png;base64,iVBORw0KGgo=";
export const PHOTO = `bafkrei${"a".repeat(52)}`;
export const ORIG = `bafkrei${"b".repeat(52)}`;
export const CLIP = `bafkrei${"c".repeat(52)}`;
export const COVER = `bafkrei${"d".repeat(52)}`;
export const ME = "did:zu:ada0000000000000000000000000000000";
export const CITY = "did:zu:city000000000000000000000000000000";
export const AT = Date.UTC(2026, 10, 18, 9, 30);

/** The address a test gives every file: the same whether the view reads its bytes or the device shows it. */
export const fileUrl = (cid: string): string => `blob:${cid}`;

type Run = { text: string; bold?: true; italic?: true; strike?: true; code?: true; href?: string };
type Block = { id: string; type: string; indent?: number; content?: Run[]; props?: Record<string, unknown> };

const HOME: Block[] = [
  { id: "h1a", type: "heading", props: { level: 1 }, content: [{ text: "阿达" }] },
  {
    id: "p1a",
    type: "paragraph",
    content: [
      { text: "种豆子，" },
      { text: "也写字", bold: true },
      { text: "。见" },
      { text: "我的博客", href: "https://example.org/blog" },
      { text: "和" },
      { text: "代码", code: true },
      { text: "、" },
      { text: "斜体", italic: true },
      { text: "、" },
      { text: "划掉", strike: true },
      { text: "。\n第二行" },
    ],
  },
  { id: "h2a", type: "heading", props: { level: 2 }, content: [{ text: "最近在做" }] },
  { id: "b1a", type: "bulletListItem", content: [{ text: "一块豆田" }] },
  { id: "b2a", type: "bulletListItem", indent: 1, content: [{ text: "东边那块" }] },
  { id: "n1a", type: "numberedListItem", content: [{ text: "翻土" }] },
  { id: "n2a", type: "numberedListItem", content: [{ text: "播种" }] },
  { id: "c1a", type: "checkListItem", props: { checked: true }, content: [{ text: "买种子" }] },
  { id: "c2a", type: "checkListItem", props: { checked: false }, content: [{ text: "浇水" }] },
  { id: "t1a", type: "toggle", content: [{ text: "更多" }] },
  { id: "t2a", type: "paragraph", indent: 1, content: [{ text: "折起来的字" }] },
  { id: "q1a", type: "quote", content: [{ text: "春种一粒粟" }] },
  { id: "k1a", type: "codeBlock", content: [{ text: "let beans = 3;" }] },
  { id: "d1a", type: "divider" },
  { id: "i1a", type: "image", props: { src: PNG, w: 4, h: 3, caption: "豆苗" } },
  { id: "i2a", type: "image", props: { media: PHOTO, w: 40, h: 30, caption: "", orig: ORIG } },
  { id: "i3a", type: "image", props: { media: CLIP, w: 4, h: 3, caption: "收成" } },
  { id: "v1a", type: "video", props: { url: "https://www.youtube.com/watch?v=abcdefghijk" } },
  { id: "v2a", type: "video", props: { url: "https://example.org/talk" } },
  {
    id: "m1a",
    type: "bookmark",
    props: { url: "https://github.com/ada/beans", title: "", desc: "豆子的代码", site: "GitHub" },
  },
  {
    id: "m2a",
    type: "bookmark",
    props: { url: "https://example.org/notes/beans", title: "豆子笔记", desc: "怎么种豆子", site: "Example", media: PHOTO, w: 40, h: 30 },
  },
  {
    id: "x1a",
    type: "table",
    props: {
      rows: [
        ["品种", "天数"],
        ["黄豆", "90"],
      ],
      head: true,
    },
  },
  { id: "s1a", type: "cities" },
  { id: "s2a", type: "stamps" },
  { id: "l1a", type: "pageLink", props: { pageId: "about" } },
  { id: "e1a", type: "paragraph", content: [] },
];

export const PAGES: Record<string, { title: string; blocks: Block[] }> = {
  home: { title: "", blocks: HOME },
  about: {
    title: "关于",
    blocks: [
      { id: "p2a", type: "paragraph", content: [{ text: "春天种。" }] },
      { id: "h3a", type: "heading", props: { level: 3 }, content: [{ text: "小标题" }] },
      { id: "l2a", type: "pageLink", props: { pageId: "farm" } },
    ],
  },
  farm: { title: "田", blocks: [{ id: "p3a", type: "paragraph", content: [{ text: "一亩。" }] }] },
};

export const STYLE = { theme: "polis", font: "kai", colors: { accent: "#2e6fa6" }, cover: { src: PNG, w: 4, h: 3 } };
export const SITE_STYLE = { theme: "polis", font: "kai", colors: { accent: "#2e6fa6" }, cover: { media: COVER, w: 4, h: 3 } };

export const PROOFS = { stamps: [], cities: [{ id: CITY, name: "本城" }], channels: [], programs: [] };

export const DRAFT = {
  v: 2 as const,
  root: "home",
  rev: 3,
  pubRev: null,
  based: null,
  style: STYLE,
  pages: PAGES,
  profile: { name: "阿达", bio: "种豆子。" },
  card: {},
  meta: { base: {} },
};

/** The draft as published: its pictures are kept by the file service, the cover too. */
const published = (blocks: Block[]): Block[] =>
  blocks.map((b) => (b.type === "image" && b.props?.src ? { ...b, props: { media: CLIP, w: 4, h: 3, caption: b.props.caption } } : b));

export const SITE_PAGES: Record<string, { title: string; blocks: Block[] }> = {
  home: { title: "", blocks: published(HOME) },
  about: PAGES.about as { title: string; blocks: Block[] },
  farm: PAGES.farm as { title: string; blocks: Block[] },
};

/** The site as the person published it. */
export const SITE = {
  id: "bafyreiversion0000000000000000000000000000000000000000",
  at: AT,
  by: ME,
  plot: "" as const,
  prev: "",
  root: "home",
  pages: SITE_PAGES,
  style: SITE_STYLE,
  cites: [],
  media: new Map<string, string>(),
  files: {
    [`/media/${PHOTO}`]: { hash: PHOTO, mime: "image/webp", size: 9 },
    [`/media/${ORIG}`]: { hash: ORIG, mime: "image/jpeg", size: 90 },
    [`/media/${CLIP}`]: { hash: CLIP, mime: "image/png", size: 9 },
    [`/media/${COVER}`]: { hash: COVER, mime: "image/png", size: 9 },
  },
  name: "阿达",
  proofs: PROOFS,
  versions: 2,
  forks: 1,
  pending: false,
};

/** The draft once published: the same pages, the pictures by the names the file service gave them. */
export const PUBLISHED_DRAFT = { ...DRAFT, pages: SITE_PAGES, style: SITE_STYLE, rev: 4, pubRev: 4, based: SITE.id };

/** The versions the history sheet lists, newest first. */
export const VERSIONS = [
  { id: SITE.id, at: AT, kind: "garden" as const, off: false, title: "阿达" },
  { id: "bafyreioff00000000000000000000000000000000000000000000", at: AT - 86_400_000, kind: "garden" as const, off: true, title: "" },
];
