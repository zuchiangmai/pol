import { expect, it } from "vitest";
import { hashId } from "../packages/locale/src/locale/i18n.ts";
import { type Repo, TestInputs } from "./test-inputs.ts";
import { Sentences } from "./test-words.ts";

const L10N = "packages/locale/src/locale/l10n";

const said = (code: string, ...sentences: readonly (readonly [string, string?])[]): readonly boolean[] => {
  const ids = sentences.map(([source, context]) => hashId(source, context));
  const words = new Sentences(new Map([["hans", { app: Object.fromEntries(ids.map((id) => [id, "词"])) }]]), [code]);
  const found = words.saidIn(code);
  return ids.map((id) => found.has(id));
};

it.each([
  ["double quotes", 't("Save the page");', "Save the page"],
  ["single quotes", "t('Delete \"Draft\"?');", 'Delete "Draft"?'],
  ["a template", "t(`Line one\nand “two”`);", "Line one\nand “two”"],
  ["escapes", 't("It\\u2019s \\"on\\"\\n\\u{1F44B}\\x41");', 'It’s "on"\n👋A'],
  ["two joined pieces", 't("Save " +\n  "the page");', "Save the page"],
  ["three joined pieces of other quotes", "t(\"A\" + 'B' + `C`);", "ABC"],
  ["text beside an apostrophe", '<p>it\'s {t("Save the page")} now</p>', "Save the page"],
  ["a line with a quote in a regular expression", 'x.replace(/"/g, ""); t("Save the page");', "Save the page"],
  ["a comment with a quote", '// don\'t "stop\nt("Save the page");', "Save the page"],
  ["a word inside a template hole", `const s = \`\${n} \${t("Save the page")}\`;`, "Save the page"],
  ["a leading space", 't(n, " of the page.");', " of the page."],
  ["a leading full stop", 't(".env contents");', ".env contents"],
  ["a value in JSON", '{"title":"Save the page"}', "Save the page"],
  ["English quotation marks inside a longer sentence", 'say("Requires the “Files” service");', "Files"],
  ["Chinese quotation marks inside a longer sentence", 'say("需要「文件」服务。");', "文件"],
])("finds a sentence written with %s", (_, code, sentence) => {
  expect(said(code, [sentence], ["Another sentence"])).toEqual([true, false]);
});

it("finds a sentence with its context beside it, in either order, and an app's title and summary anywhere", () => {
  expect(said('t("Open", { n, $ctx: "Button" });', ["Open", "Button"], ["Open", "Menu"])).toEqual([true, false]);
  expect(said('const K = [["Open", "Button"]]; t(K[0][0], { $ctx: "Button" });', ["Open", "Button"])).toEqual([true]);
  expect(
    said('const about = { title: "Clock", summary: "Tells the time" };', ["Clock", "manifest.name"], ["Tells the time", "manifest.about"]),
  ).toEqual([true, true]);
});

it("finds a sentence whose context has a name, however far away the name gets its value", () => {
  const far = "\n".repeat(5000);
  expect(said(`const CTX = { $ctx: "Button" };${far}t("Open", CTX);`, ["Open", "Button"], ["Open", "Menu"])).toEqual([true, false]);
  expect(said(`t("Shut", { $ctx: "Button" }); const CTX = "Button";${far}t("Open", { $ctx: CTX });`, ["Open", "Button"])).toEqual([true]);
  expect(said(`const CTX = "Button";${far}t("Open", { $ctx: CTX });`, ["Open", "Button"])).toEqual([true]);
  expect(said('const CTX = { $ctx: "Between" }; t("", CTX);', ["", "Between"])).toEqual([true]);
  expect(said(`t("Shut", { $ctx: "" }); const text = "";${far}t("Open", { $ctx: text });`, ["Open"], ["text"])).toEqual([true, false]);
});

it("knows the contexts that only the catalog names", () => {
  const id = hashId("Open", "Button");
  const words = new Sentences(new Map([["catalog", { app: { [id]: { s: "Open", ctx: "Button" } } }]]), []);
  expect([...words.saidIn('const THEMES = [["Open", "Button"]];')]).toEqual([id]);
});

const FILES: Readonly<Record<string, string>> = {
  "packages/locale/package.json": JSON.stringify({
    name: "@pol/locale",
    exports: { "./words": "./src/words.ts", "./languages": "./src/languages.ts" },
  }),
  "packages/locale/src/words.ts": 'export { domain } from "./locale/i18n.ts";',
  "packages/locale/src/languages.ts": 'export { coverage } from "./locale/l10n/coverage.ts";',
  "packages/locale/src/locale/i18n.ts": 'const load = () => import("./l10n/load.ts");',
  [`${L10N}/load.ts`]: 'import META from "./meta.json"; const PACKS = import.meta.glob(["./packs/*.json", "./packs/*.ts"]);',
  [`${L10N}/coverage.ts`]: 'import packs from "./packs.json"; import { load } from "./load.ts";',
  [`${L10N}/pick.ts`]: 'import { domain } from "../i18n.ts"; domain("clock")("Stop");',
  [`${L10N}/meta.json`]: "{}",
  [`${L10N}/packs.json`]: "{}",
  [`${L10N}/catalog.json`]: "{}",
  [`${L10N}/hans/clock.json`]: JSON.stringify({
    [hashId("Save")]: "保存",
    [hashId("Stop")]: "停止",
    [hashId("Unknown to the code")]: "未知",
  }),
  [`${L10N}/hans/board.json`]: "{}",
  [`${L10N}/packs/ja.json`]: JSON.stringify({ clock: { [hashId("Save")]: "保存する" } }),
  "market/clock/package.json": JSON.stringify({ name: "@pol-market/clock", exports: "./src/index.ts" }),
  "market/clock/src/index.ts": 'import { domain } from "@pol/locale/words"; import { label } from "./label.ts"; domain("clock")(label);',
  "market/clock/src/label.ts": 'export const label = "Save";',
  "market/clock/test/says.test.ts": 'import "../src/index.ts";',
  "market/clock/test/own.test.ts": 'import { domain } from "@pol/locale/words"; domain("clock")("Stop");',
  "market/clock/test/silent.test.ts": 'expect("Save").toBe("Save");',
  "market/clock/test/count.test.ts": 'import { coverage } from "@pol/locale/languages";',
  "market/clock/test/picks.test.ts": 'import { auto } from "../../../packages/locale/src/locale/l10n/pick.ts";',
  "market/clock/test/table.test.ts": 'import { load } from "../../../packages/locale/src/locale/l10n/load.ts";',
};

const repoOf = (files: Readonly<Record<string, string>>): Repo => ({
  files: new Map(Object.entries(files)),
  sorted: Object.keys(files).sort(),
  text: (path) => files[path] ?? "",
});

const rerun = (more: Readonly<Record<string, string>>): readonly string[] => {
  const before = new TestInputs(repoOf(FILES)).digests("seed");
  const after = new TestInputs(repoOf({ ...FILES, ...more })).digests("seed");
  return [...after]
    .filter(([test, digest]) => before.get(test) !== digest)
    .map(([test]) => test.replace("market/clock/test/", "").replace(".test.ts", ""));
};

const hans = (words: Readonly<Record<string, string>>): Readonly<Record<string, string>> => ({
  [`${L10N}/hans/clock.json`]: JSON.stringify({ ...(JSON.parse(FILES[`${L10N}/hans/clock.json`] ?? "{}") as object), ...words }),
});

it("reruns only the tests whose code says a changed sentence, and those that read the whole table", () => {
  const whole = ["count", "table"];
  expect(rerun(hans({ [hashId("Save")]: "存" }))).toEqual(["count", "says", "table"]);
  expect(rerun(hans({ [hashId("Stop")]: "停" }))).toEqual(["count", "own", "picks", "table"]);
  expect(rerun({ [`${L10N}/hans/board.json`]: JSON.stringify({ [hashId("Save")]: "保存" }) })).toEqual(["count", "says", "table"]);
  expect(rerun({ [`${L10N}/packs/ja.json`]: JSON.stringify({ clock: { [hashId("Save")]: "セーブ" } }) })).toEqual([
    "count",
    "says",
    "table",
  ]);
  expect(rerun({ [`${L10N}/catalog.json`]: JSON.stringify({ clock: { [hashId("Stop")]: { s: "Stop" } } }) })).toEqual([
    "count",
    "own",
    "picks",
    "table",
  ]);
  expect(rerun({ [`${L10N}/hans/board.json`]: "{ }" })).toEqual(whole);
});

it("reruns every test that can look a word up when the code does not show who says it", () => {
  const all = ["count", "own", "picks", "says", "table"];
  expect(rerun(hans({ [hashId("Unknown to the code")]: "不知道" }))).toEqual(all);
  expect(rerun(hans({ [hashId("New and said nowhere")]: "新" }))).toEqual(all);
  expect(rerun({ [`${L10N}/meta.json`]: '{"clock":{}}' })).toEqual(all);
  expect(rerun({ [`${L10N}/packs/ko.json`]: "{}" })).toEqual(all);
});
