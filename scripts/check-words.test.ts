import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { checkWords } from "./check-words.ts";
import { localeHashId } from "./i18n-audit.ts";

const here = new URL("..", import.meta.url).pathname;
const PAGE = "market/board/src/client/page.tsx";
const HANS_DIR = "packages/locale/src/locale/l10n/hans";
let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function repo(files: Record<string, string>, hans: Record<string, Record<string, string>> = {}): string {
  root = mkdtempSync(join(tmpdir(), "check-words-"));
  const hansFiles: Record<string, string> = {};
  for (const [domain, entries] of Object.entries(hans)) {
    const sorted = Object.fromEntries(
      Object.keys(entries)
        .sort()
        .map((k) => [k, entries[k] as string]),
    );
    hansFiles[`${HANS_DIR}/${domain}.json`] = JSON.stringify(sorted, null, 2);
  }
  for (const [path, text] of Object.entries({ ...hansFiles, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test("a sentence, context or note the code says in Chinese is reported where it is, with the fix", () => {
  const page = [
    `export const A = (t) => t("已发布");`,
    `export const B = (t) => t("Saved", { $ctx: "按钮" });`,
    `export const C = (t) => t("Saved", { $note: "保存以后" });`,
  ].join("\n");
  const hans = { board: { [localeHashId("Saved", "按钮")]: "已保存", [localeHashId("Saved")]: "已保存" } };
  expect(checkWords(repo({ [PAGE]: page }, hans))).toEqual([
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:1: han-source: "已发布" .*Fix: /),
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:2: han-ctx: "按钮" .*Fix: /),
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:3: han-note: "保存以后" .*Fix: /),
  ]);
});

test("a fix for Chinese says what to write by hand, in the sentence's own domain file", () => {
  const page = [`export const A = (t) => t("已发布");`, `export const B = (t) => t("Saved", { $ctx: "按钮" });`].join("\n");
  const found = checkWords(repo({ [PAGE]: page }, { board: { [localeHashId("Saved", "按钮")]: "已保存" } }));
  expect(found).toEqual([
    expect.stringContaining(
      `Fix: say it in English, then add this Chinese to ${HANS_DIR}/board.json, at the id the gate gives the English`,
    ),
    expect.stringContaining("Fix: write it in English"),
  ]);
  expect(found.join("\n")).not.toContain("words-move");
});

test("an English source is the English people read: en.json may not say it otherwise", () => {
  const EN = "packages/locale/src/locale/l10n/packs/en.json";
  const page = [`export const A = (t) => t("Image", { $ctx: "Tray group" });`, `export const B = (t) => t("Close");`].join("\n");
  const hans = { board: { [localeHashId("Image", "Tray group")]: "图片", [localeHashId("Close")]: "关闭" } };
  const en = JSON.stringify({ board: { [localeHashId("Image", "Tray group")]: "Images", [localeHashId("Close")]: "Close" } });
  expect(checkWords(repo({ [PAGE]: page, [EN]: en }, hans))).toEqual([
    expect.stringMatching(
      /^market\/board\/src\/client\/page\.tsx:1: en-differs: "Image" reads "Images" in English .*Fix: say "Images" in the code/,
    ),
  ]);
});

test("a message the code makes for the person in Chinese is reported, wherever the error or the refusal carries it", () => {
  const page = [
    `export const A = () => { throw new Error("看不懂这个请求"); };`,
    `export const B = () => new NearError("big", "65 MB is more than 64 MB", "一次最多递 64 MB。");`,
    "export const C = (k) => { throw new Error(`语法错：不认得 ${k}`); };",
    `export const D = (refused) => refused.push({ id: "x", why: "本机数据包格式损坏。" });`,
    `export const E = (info) => ({ error: info.text || "转写任务已过期，请点击重试" });`,
    `export const F = () => ({ prompt: "目标语言：", title: "图片", why: "busy" });`,
    `export const G = () => { throw new Error("Bad input"); };`,
  ].join("\n");
  expect(checkWords(repo({ [PAGE]: page }))).toEqual(
    [1, 2, 3, 4, 5].map((line) =>
      expect.stringMatching(new RegExp(`^market/board/src/client/page\\.tsx:${line}: han-message: .*Fix: say it in English`)),
    ),
  );
});

test("a message held in a constant of the file is read where the error is made", () => {
  const page = [
    `const NO_AI = "本城尚未启用设计助手";`,
    `const PROMPT = "目标语言：";`,
    `export const A = () => { throw new Error(NO_AI); };`,
    `export const B = (wasCut) => new Error(wasCut ? NO_AI : "Try again.");`,
    `export const C = () => [PROMPT];`,
  ].join("\n");
  expect(checkWords(repo({ [PAGE]: page }))).toEqual(
    [3, 4].map((line) => expect.stringMatching(new RegExp(`^market/board/src/client/page\\.tsx:${line}: han-message: `))),
  );
});

test("a context held in a constant is read where the call names it", () => {
  const page = [
    `const CTX = "App name: web page title";`,
    `export const A = (t) => t("Polis", { $ctx: CTX });`,
    `export const B = (t) => t("Open", { $ctx: CTX });`,
  ].join("\n");
  const hans = { board: { [localeHashId("Polis", "App name: web page title")]: "城" } };
  expect(checkWords(repo({ [PAGE]: page }, hans))).toEqual([
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:3: no-zh-Hans: "Open" /),
  ]);
});

test("an English sentence needs its Simplified Chinese in its domain, or in os where the call may fall back to it", () => {
  const page = `export const A = (t, tOs) => [t("Published"), t("Draft"), tOs("Close"), t("{n}")];`;
  const hans = { board: { [localeHashId("Published")]: "已发布" }, os: { [localeHashId("Close")]: "关闭" } };
  expect(checkWords(repo({ [PAGE]: page }, hans))).toEqual([
    expect.stringMatching(
      /^market\/board\/src\/client\/page\.tsx:1: no-zh-Hans: "Draft" has no Simplified Chinese in domain "board" \(or "os"\).*Fix: /,
    ),
  ]);
});

test("a sentence another file exports and this file translates needs its Simplified Chinese in this file's domain", () => {
  const model = `export const NOT_CLOSED = "Only a closed city can do this.";\nexport const NO_POD = "No Vault here.";\nexport const SAID = "已关闭";`;
  const kit = [
    `import { domain } from "@pol/locale/words";`,
    `import { NO_POD, NOT_CLOSED as CLOSED, SAID } from "../model.ts";`,
    `const tPol = domain("pol-hall");`,
    `export const ALL = [tPol(CLOSED), tPol(NO_POD), tPol(SAID)];`,
  ].join("\n");
  const hans = { "pol-hall": { [localeHashId("No Vault here.")]: "这台设备上没有数据舱。" } };
  const files = { "packages/app-hall/src/model.ts": model, "packages/app-hall/src/client/kit.ts": kit };
  expect(checkWords(repo(files, hans))).toEqual([
    expect.stringMatching(
      /^packages\/app-hall\/src\/client\/kit\.ts:4: no-zh-Hans: "Only a closed city can do this\." has no Simplified Chinese in domain "pol-hall".*Fix: /,
    ),
  ]);
});

test("a workshop refusal or Error sentence needs Simplified Chinese in its domain or os, even through a local wrapper", () => {
  const model = [
    `const deny = (why: string) => { throw refusal(why); };`,
    `const MSGS = { vote: "Only residents can vote." };`,
    `export const a = () => { throw refusal("Only coordinators can create polls."); };`,
    `export const b = () => deny(MSGS.vote);`,
    `export const c = () => { throw refusal("Already translated."); };`,
  ].join("\n");
  const hans = { board: { [localeHashId("Already translated.")]: "已翻译。" } };
  expect(checkWords(repo({ "market/board/src/board.ts": model }, hans))).toEqual([
    expect.stringMatching(/^market\/board\/src\/board\.ts:3: no-zh-Hans-refusal: "Only coordinators can create polls\." .*Fix: /),
    expect.stringMatching(/^market\/board\/src\/board\.ts:4: no-zh-Hans-refusal: "Only residents can vote\." .*Fix: /),
  ]);
});

test("unsorted keys in hans/<domain>.json fail with a deterministic Fix message", () => {
  const r = repo({
    [`${HANS_DIR}/board.json`]: '{\n  "z9999999999": "乙",\n  "a0000000000": "甲"\n}\n',
  });
  expect(checkWords(r)).toEqual([
    expect.stringMatching(/^packages\/locale\/src\/locale\/l10n\/hans\/board\.json: unsorted-keys: .*Fix: sort keys/),
  ]);
});

test("the repository says no Chinese and keeps all hans/*.json files canonically sorted", () => {
  root = mkdtempSync(join(tmpdir(), "check-words-"));
  expect(checkWords(here)).toEqual([]);
}, 120_000);
