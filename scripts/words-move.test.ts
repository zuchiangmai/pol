import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { localeHashId as h } from "./i18n-audit.ts";
import { type Book, readBook } from "./words-live.ts";
import { type MoveData, moveContexts, moveSentences } from "./words-move.ts";

const L10N = "packages/locale/src/locale/l10n";
const PAGE = "market/board/src/client/page.tsx";
const INDEX = "market/board/src/client/index.ts";
const REG = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "board", locale: "board" }, Page); }`;
let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

type Packs = Record<string, Record<string, Record<string, string>>>;

function repo(
  files: Record<string, string>,
  book: { packs: Packs; catalog?: Book["catalog"]; added?: Book["added"]; meta?: Book["meta"] },
): string {
  root = mkdtempSync(join(tmpdir(), "words-move-"));
  const all: Record<string, string> = {
    ...files,
    [`${L10N}/catalog.json`]: JSON.stringify(book.catalog ?? {}),
    [`${L10N}/added.json`]: JSON.stringify(book.added ?? {}),
    [`${L10N}/meta.json`]: JSON.stringify(book.meta ?? {}),
  };
  for (const [loc, pack] of Object.entries({ "zh-Hans": {}, ...book.packs })) all[`${L10N}/packs/${loc}.json`] = JSON.stringify(pack);
  for (const [path, text] of Object.entries(all)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const data = (more: Partial<MoveData> = {}): MoveData => ({ ctx: {}, note: {}, fix: [], keep: [], ...more });

test("a context or note said in Chinese becomes English, and every pack follows the sentence to its new id", () => {
  const page = `export const A = (t) => [t("保存", { $ctx: "按钮" }), t("{n} 项", { n: 1, $note: "数字在前" })];`;
  const old = h("保存", "按钮");
  const r = repo(
    { [INDEX]: REG, [PAGE]: page },
    {
      packs: { en: { board: { [old]: "Save" } }, fr: { board: { [old]: "Enregistrer" } } },
      added: { board: [{ s: "保存", ctx: "按钮", en: "Save" }] },
      meta: { board: { key: [old], prev: { [old]: ["0ld"] } } },
    },
  );
  const out = moveContexts(r, readBook(r), data({ ctx: { 按钮: "button" }, note: { 数字在前: "the number comes first" } }));
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    `export const A = (t) => [t("保存", { $ctx: "button" }), t("{n} 项", { n: 1, $note: "the number comes first" })];`,
  );
  const now = h("保存", "button");
  expect(out.book.packs.fr?.board?.[now]).toBe("Enregistrer");
  expect(out.book.packs.en?.board?.[now]).toBe("Save");
  expect(out.book.added.board?.at(-1)).toEqual({ s: "保存", ctx: "button", en: "Save" });
  expect(Object.keys(out.book.added.board?.at(-1) ?? {})).toEqual(["s", "ctx", "en"]);
  expect(out.book.meta.board?.key).toContain(now);
  expect(out.book.meta.board?.prev?.[now]).toEqual(["0ld"]);
});

test("a kept file's contexts and notes move too: only its sentences stay as they are", () => {
  const r = repo({ [INDEX]: REG, [PAGE]: `export const A = (t) => t("保存", { $ctx: "按钮" });` }, { packs: { en: {} } });
  const out = moveContexts(r, readBook(r), data({ ctx: { 按钮: "button" }, keep: [PAGE] }));
  expect(out.texts.get(PAGE)).toBe(`export const A = (t) => t("保存", { $ctx: "button" });`);
});

test("a test's contexts and notes move with the code's", () => {
  const spec = "market/board/test/page.test.tsx";
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = 1;`, [spec]: `t("保存", { $ctx: "按钮", $note: "数字在前" });` },
    { packs: { en: {} } },
  );
  const out = moveContexts(r, readBook(r), data({ ctx: { 按钮: "button" }, note: { 数字在前: "number first" } }));
  expect(out.texts.get(spec)).toBe(`t("保存", { $ctx: "button", $note: "number first" });`);
});

test("a sentence already in English moves to its new context too", () => {
  const old = h("AI", "应用的分类");
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("AI", { $ctx: "应用的分类" });` },
    { packs: { en: { board: { [old]: "AI" } } } },
  );
  const out = moveContexts(r, readBook(r), data({ ctx: { 应用的分类: "App category" } }));
  expect(out.book.packs.en?.board?.[h("AI", "App category")]).toBe("AI");
});

test("a context with no English yet stops the move and says which one", () => {
  const r = repo({ [INDEX]: REG, [PAGE]: `export const A = (t) => t("保存", { $ctx: "按钮" });` }, { packs: { en: {} } });
  const out = moveContexts(r, readBook(r), data());
  expect(out.problems).toEqual([
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:1: "按钮" has no English in scripts\/words-move\.json ctx/),
  ]);
});

test("a sentence becomes its English; the Chinese goes to zh-Hans and every other pack follows to the new id", () => {
  const old = h("已发布");
  const r = repo(
    {
      [INDEX]: REG,
      [PAGE]: `export const A = (t) => t("已发布");`,
      "market/board/src/client/other.tsx": `export const B = (t) => t("草稿");`,
    },
    {
      packs: { en: { board: { [old]: "Published", [h("草稿")]: "Draft" } }, fr: { board: { [old]: "Publié" } } },
      catalog: { board: { [old]: { s: "已发布", note: "status" } } },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(`export const A = (t) => t("Published");`);
  expect(out.texts.has("market/board/src/client/other.tsx")).toBe(false);
  const now = h("Published");
  expect(out.book.packs["zh-Hans"]?.board?.[now]).toBe("已发布");
  expect(out.book.packs.fr?.board?.[now]).toBe("Publié");
  expect(out.book.packs.en?.board?.[now]).toBeUndefined();
  expect(out.book.catalog.board?.[now]).toEqual({ s: "Published", note: "status" });
  expect(Object.keys(out.book.catalog.board?.[now] ?? {})).toEqual(["s", "note"]);
});

test("a sentence moves in the domain its call reads; another domain that says the same Chinese keeps its id for its own call", () => {
  const old = h("已发布");
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("已发布");` },
    { packs: { en: { board: { [old]: "Published" }, os: { [old]: "Released" } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  const now = h("Published");
  expect(out.book.packs["zh-Hans"]?.board?.[now]).toBe("已发布");
  expect(out.book.packs["zh-Hans"]?.os?.[now]).toBeUndefined();
  expect(out.book.packs.en?.os?.[old]).toBe("Released");
});

test("a call that finds its sentence in os moves it there", () => {
  const old = h("关闭");
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("关闭");` },
    { packs: { en: { os: { [old]: "Close" } }, ja: { os: { [old]: "閉じる" } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.texts.get(PAGE)).toBe(`export const A = (t) => t("Close");`);
  expect(out.book.packs.ja?.os?.[h("Close")]).toBe("閉じる");
  expect(out.book.packs["zh-Hans"]?.os?.[h("Close")]).toBe("关闭");
});

test("a sentence held apart from its call, known only in another domain, stays and is listed as left", () => {
  const r = repo({ [INDEX]: REG, [PAGE]: `export const LABEL = "收件箱";` }, { packs: { en: { mail: { [h("收件箱")]: "Inbox" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.texts.size).toBe(0);
  expect(out.left).toEqual([expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:1: "收件箱" .*mail/)]);
});

test("a sentence held apart from its call moves with each context some pack says it in", () => {
  const page = `export const TABS = [{ label: "首页" }];\nexport const A = (t, tab) => t(tab.label, { $ctx: "tab" });`;
  const old = h("首页", "tab");
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [old]: "Home" } }, ja: { board: { [old]: "ホーム" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.texts.get(PAGE)).toContain(`{ label: "Home" }`);
  expect(out.book.packs.ja?.board?.[h("Home", "tab")]).toBe("ホーム");
  expect(out.book.packs["zh-Hans"]?.board?.[h("Home", "tab")]).toBe("首页");
  expect(out.book.added.board).toEqual([{ s: "Home", ctx: "tab" }]);
});

test("a corrected English replaces a wrong one, and a context told apart is written into the call", () => {
  const page = `export const A = (t) => [t("重新排版"), t("隐藏"), t("已隐藏", { n: 1 })];`;
  const r = repo(
    { [INDEX]: REG, [PAGE]: page },
    {
      packs: {
        en: { board: { [h("重新排版")]: "Try Again", [h("隐藏")]: "Hidden", [h("已隐藏")]: "Hidden" } },
        fr: { board: { [h("隐藏")]: "Masquer" } },
      },
    },
  );
  const fix = [
    { domain: "board", zh: "重新排版", ctxZh: "", do: "en" as const, value: "Lay Out Again" },
    { domain: "board", zh: "隐藏", ctxZh: "", do: "ctx" as const, value: "action" },
    { domain: "board", zh: "已隐藏", ctxZh: "", do: "ctx" as const, value: "status" },
  ];
  const out = moveSentences(r, readBook(r), data({ fix }), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    `export const A = (t) => [t("Lay Out Again"), t("Hidden", { $ctx: "action" }), t("Hidden", { $ctx: "status", n: 1 })];`,
  );
  expect(out.book.packs.fr?.board?.[h("Hidden", "action")]).toBe("Masquer");
  expect(out.book.packs.en?.board?.[h("Lay Out Again")]).toBeUndefined();
  expect(out.book.packs["zh-Hans"]?.board?.[h("Hidden", "status")]).toBe("已隐藏");
});

test("two Chinese sentences that would land on one English id stop the move and are both named", () => {
  const page = `export const A = (t) => [t("名称"), t("名字")];`;
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [h("名称")]: "Name", [h("名字")]: "Name" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([expect.stringMatching(/collision: board "Name".*"名称".*"名字"|collision: board "Name".*"名字".*"名称"/)]);
  expect(out.texts.size).toBe(0);
});

test("a translator another file of the app makes and hands down by name says its sentences in that domain", () => {
  const index = `${REG}\nconst tSocial = domain("pol-services");\nexport const props = { tSocial };`;
  const page = `export const A = (props) => props.tSocial("已连接");\nexport const B = ({ tSocial }) => tSocial("已断开");`;
  const r = repo(
    { [INDEX]: index, [PAGE]: page },
    {
      packs: {
        en: { "pol-services": { [h("已连接")]: "Connected", [h("已断开")]: "Disconnected" } },
        ja: { "pol-services": { [h("已连接")]: "接続済み" } },
      },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    `export const A = (props) => props.tSocial("Connected");\nexport const B = ({ tSocial }) => tSocial("Disconnected");`,
  );
  expect(out.book.packs.ja?.["pol-services"]?.[h("Connected")]).toBe("接続済み");
  expect(out.book.packs["zh-Hans"]?.["pol-services"]?.[h("Disconnected")]).toBe("已断开");
});

test("a sentence an app's model holds apart reaches the app's own domain, where its refusals are said", () => {
  const MODEL = "market/board/src/model.ts";
  const model = `export const pin = () => { throw new Error("仅协调者可设置"); };`;
  const r = repo(
    { [INDEX]: REG.replace('locale: "board"', 'locale: "pol-board"'), [MODEL]: model },
    { packs: { en: { "pol-board": { [h("看板")]: "Board" }, board: { [h("仅协调者可设置")]: "Only coordinators can change this." } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [MODEL]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(MODEL)).toContain(`new Error("Only coordinators can change this.")`);
  expect(out.book.packs["zh-Hans"]?.board?.[h("Only coordinators can change this.")]).toBe("仅协调者可设置");
});

test("a value another file of the app compares against stays where the app writes it", () => {
  const MODEL = "market/board/src/model.ts";
  const LIB = "market/board/src/client/lib/show.ts";
  const r = repo(
    {
      [INDEX]: REG,
      [MODEL]: `export const make = (d) => ({ date: d || "阶段", note: "已保存" });`,
      [LIB]: `export const show = (d, t) => (d === "阶段" ? t("阶段") : d);`,
    },
    { packs: { en: { board: { [h("阶段")]: "Stage", [h("已保存")]: "Saved" } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [MODEL, LIB]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(MODEL)).toBe(`export const make = (d) => ({ date: d || "阶段", note: "Saved" });`);
  expect(out.texts.get(LIB)).toBe(`export const show = (d, t) => (d === "阶段" ? t("Stage") : d);`);
});

test("the values a set or list is asked whether it has are tokens too, in every file of the app", () => {
  const MODEL = "market/board/src/model.ts";
  const LIB = "market/board/src/client/lib/show.ts";
  const lib = [
    `const KNOWN = new Set(["现场录音", "档案收录"]);`,
    `export const label = (l, t) => (KNOWN.has(l) ? t(l) : l);`,
    `export const kind = (k) => ["图片", "视频"].includes(k);`,
  ].join("\n");
  const r = repo(
    { [INDEX]: REG, [MODEL]: `export const at = (n) => ({ label: n.title || "现场录音" });`, [LIB]: lib },
    {
      packs: {
        en: { board: { [h("现场录音")]: "Live Recording", [h("档案收录")]: "Archived Item", [h("图片")]: "Image", [h("视频")]: "Video" } },
      },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [MODEL, LIB]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(MODEL)).toBeUndefined();
  expect(out.texts.get(LIB)).toBeUndefined();
});

test("a bundle of translators says each sentence in the domain its key was made with, read by key or taken apart", () => {
  const IDX = "packages/guide/src/client/index.ts";
  const WORDS = "packages/guide/src/client/words.ts";
  const SCREEN = "packages/guide/src/client/screen.tsx";
  const r = repo(
    {
      [IDX]: `export function apply(ctx) { ctx.slots.register({ name: "main", key: "guide", locale: "pol-guide" }, Page); }`,
      [WORDS]: `export const createWords = () => ({ guide: domain("pol-guide"), id: domain("pol-identity"), os: domain("os") });`,
      [SCREEN]: [
        `export const A = (words) => [words.id("升级你的身份"), words["os"]("返回")];`,
        `export const B = ({ words }) => { const { guide: t, id: tId } = words; return [t("旧版"), tId("没有升级成功")]; };`,
      ].join("\n"),
    },
    {
      packs: {
        en: {
          "pol-guide": { [h("旧版")]: "Old version" },
          "pol-identity": { [h("升级你的身份")]: "Upgrade your identity", [h("没有升级成功")]: "Upgrade failed" },
          os: { [h("返回")]: "Back" },
        },
      },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [SCREEN]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(SCREEN)).toBe(
    [
      `export const A = (words) => [words.id("Upgrade your identity"), words["os"]("Back")];`,
      `export const B = ({ words }) => { const { guide: t, id: tId } = words; return [t("Old version"), tId("Upgrade failed")]; };`,
    ].join("\n"),
  );
  expect(out.book.packs["zh-Hans"]?.["pol-identity"]?.[h("Upgrade failed")]).toBe("没有升级成功");
});

test("a call that finds its sentence in os stops the move when its own domain says that English as other Chinese", () => {
  const page = `export const A = (t) => [t("已撤下"), t("已取消发布")];`;
  const r = repo(
    { [INDEX]: REG, [PAGE]: page },
    { packs: { en: { board: { [h("已撤下")]: "Unpublished" }, os: { [h("已取消发布")]: "Unpublished" } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([
    expect.stringMatching(
      /^market\/board\/src\/client\/page\.tsx:1: shadow: "已取消发布" is os's "Unpublished", which board says as "已撤下".*\$ctx/,
    ),
  ]);
  expect(out.texts.size).toBe(0);
});

test("Chinese that is no translation source stays, a call with no English is reported, and kept files are left alone", () => {
  const page = `export const A = (t) => { if (!t) throw new Error("坏了"); return t("没译"); };`;
  const r = repo(
    { [INDEX]: REG, [PAGE]: page, "market/board/src/client/keep.ts": `export const K = "已发布";` },
    { packs: { en: { board: { [h("已发布")]: "Published" } } } },
  );
  const out = moveSentences(r, readBook(r), data({ keep: ["market/board/src/client/keep.ts"] }), ["market/board"]);
  expect(out.problems).toEqual([expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:1: "没译" has no English/)]);
  expect(out.texts.has("market/board/src/client/keep.ts")).toBe(false);
});

test("a record type's word moves where Vault and the permission sheet say it; another `word` stays", () => {
  const TYPES = "market/board/src/types.ts";
  const types = [
    `import { declareTypes } from "@pol/app-kit";`,
    `export const types = declareTypes([{ type: "board/pin", word: "看板图钉", reach: "public", growth: "state" }]);`,
    `export const OTHER = { word: "看板图钉" };`,
  ].join("\n");
  const old = h("看板图钉");
  const r = repo(
    { [INDEX]: REG, [TYPES]: types },
    {
      packs: {
        en: { "pol-vault": { [old]: "Board Pins" }, "pol-perm": { [old]: "board pins" } },
        ja: { "pol-vault": { [old]: "掲示板のピン" }, "pol-perm": { [old]: "掲示板のピン" } },
      },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [TYPES]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(TYPES)).toContain(`word: "Board Pins", reach`);
  expect(out.texts.get(TYPES)).toContain(`OTHER = { word: "看板图钉" }`);
  const now = h("Board Pins");
  expect(out.book.packs["zh-Hans"]?.["pol-vault"]?.[now]).toBe("看板图钉");
  expect(out.book.packs.ja?.["pol-perm"]?.[now]).toBe("掲示板のピン");
  expect(out.book.packs.en?.["pol-perm"]?.[now]).toBe("board pins");
});

test("a sentence held apart from its calls moves in every domain its file reads it in, and in no other", () => {
  const page = [`const tK = domain("kernel");`, `export const NO = "不匹配";`, `export const A = (t) => [t(NO), tK(NO)];`].join("\n");
  const old = h("不匹配");
  const r = repo(
    { [INDEX]: REG, [PAGE]: page },
    {
      packs: {
        en: { board: { [old]: "No match" }, kernel: { [old]: "No match." }, relay: { [old]: "Mismatch" } },
        ja: { board: { [old]: "一致しない" }, kernel: { [old]: "一致しません。" }, relay: { [old]: "不一致" } },
      },
    },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toContain(`export const NO = "No match";`);
  const now = h("No match");
  expect(out.book.packs.ja?.board?.[now]).toBe("一致しない");
  expect(out.book.packs.ja?.kernel?.[now]).toBe("一致しません。");
  expect(out.book.packs.en?.kernel?.[now]).toBe("No match.");
  expect(out.book.packs["zh-Hans"]?.kernel?.[now]).toBe("不匹配");
  expect(out.book.packs.ja?.relay?.[now]).toBeUndefined();
});

test("a value the file also compares against is a token, so it stays wherever the file holds it", () => {
  const page = [
    `export const ORDER = ["活动", "工具"];`,
    `export const of = (c) => ORDER.find((x) => x === c) ?? "工具";`,
    `export const title = (t, c) => { switch (c) { case "活动": return t("活动"); default: return t("工具"); } };`,
  ].join("\n");
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [h("活动")]: "Events", [h("工具")]: "Tools" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    [
      `export const ORDER = ["活动", "工具"];`,
      `export const of = (c) => ORDER.find((x) => x === c) ?? "工具";`,
      `export const title = (t, c) => { switch (c) { case "活动": return t("Events"); default: return t("Tools"); } };`,
    ].join("\n"),
  );
});

test("a constant the file compares against is a token too, so its value stays", () => {
  const page = [
    `const STAND_IN = "本城";`,
    `export const name = (n) => (n !== STAND_IN ? n : "");`,
    `export const A = (t) => t("本城");`,
  ].join("\n");
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [h("本城")]: "This city" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    [`const STAND_IN = "本城";`, `export const name = (n) => (n !== STAND_IN ? n : "");`, `export const A = (t) => t("This city");`].join(
      "\n",
    ),
  );
});

test("punctuation held apart from a call stays as it is: it is how the code lays words out, not a sentence", () => {
  const page = `export const A = (t, parts) => parts.join("：") + t("：");`;
  const old = h("：");
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [old]: ": " } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(`export const A = (t, parts) => parts.join("：") + t(": ");`);
});

test("Chinese the code compares against stays as it is: it is what another app sends, not what pol says", () => {
  const page = [
    `export const A = (t, child) => (child === "未发送" ? t("未发送") : null);`,
    `export const B = (k) => { switch (k) { case "未发送": return 1; } return "未发送" !== k; };`,
  ].join("\n");
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [h("未发送")]: "Not sent" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(
    [
      `export const A = (t, child) => (child === "未发送" ? t("Not sent") : null);`,
      `export const B = (k) => { switch (k) { case "未发送": return 1; } return "未发送" !== k; };`,
    ].join("\n"),
  );
});

test("a plural's branches are words, not placeholders: only the arguments must match", () => {
  const zh = "{n, plural, other {{who} 的 # 条记录}}";
  const en = "{n, plural, one {{who}’s record} other {{who}’s records}}";
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("${zh}", { n: 1, who: "x" });` },
    { packs: { en: { board: { [h(zh)]: en } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toContain(`t("${en}"`);
  const wrong = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("${zh}", { n: 1, who: "x" });` },
    { packs: { en: { board: { [h(zh)]: "{n, plural, one {record} other {records}}" } } } },
  );
  expect(moveSentences(wrong, readBook(wrong), data(), [PAGE]).problems).toEqual([
    expect.stringMatching(/placeholders: .* says \{n\} \{who\}, its English .* says \{n\}$/),
  ]);
});

test("a sentence whose English has other placeholders than its Chinese is reported", () => {
  const r = repo(
    { [INDEX]: REG, [PAGE]: `export const A = (t) => t("共{n}项", { n: 1 });` },
    { packs: { en: { board: { [h("共{n}项")]: "{count} items" } } } },
  );
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([
    expect.stringMatching(/placeholders: "共\{n\}项" says \{n\}, its English "\{count\} items" says \{count\}/),
  ]);
});

test("a call that passes each language its own count may say other placeholders in English", () => {
  const zh = "{n}/140 字";
  const page = `export const A = (t, a, b) => t("${zh}", { n: a, weight: b });`;
  const r = repo({ [INDEX]: REG, [PAGE]: page }, { packs: { en: { board: { [h(zh)]: "{weight}/280 characters" } } } });
  const out = moveSentences(r, readBook(r), data(), [PAGE]);
  expect(out.problems).toEqual([]);
  expect(out.texts.get(PAGE)).toBe(`export const A = (t, a, b) => t("{weight}/280 characters", { n: a, weight: b });`);
  expect(out.book.packs["zh-Hans"]?.board?.[h("{weight}/280 characters")]).toBe(zh);
  const MODEL = "market/board/src/model.ts";
  const over = "超出（{used}/140 字）";
  const model = `export const f = (u, w) => { throw refusal("${over}", { used: u, weight: w }); };`;
  const m = repo({ [INDEX]: REG, [MODEL]: model }, { packs: { en: { board: { [h(over)]: "Too long ({weight}/280)." } } } });
  const moved = moveSentences(m, readBook(m), data(), [MODEL]);
  expect(moved.problems).toEqual([]);
  expect(moved.texts.get(MODEL)).toContain(`refusal("Too long ({weight}/280).", { used: u, weight: w })`);
});

test("the repository's contexts and notes all have English", () => {
  const here = new URL("..", import.meta.url).pathname;
  root = mkdtempSync(join(tmpdir(), "words-move-"));
  const words = JSON.parse(readFileSync(join(here, "scripts/words-move.json"), "utf8")) as MoveData;
  expect(moveContexts(here, readBook(here), words).problems).toEqual([]);
}, 120_000);
