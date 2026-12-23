import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { beforeAll, expect, test } from "vitest";
import { buildHantPacks } from "../../../scripts/hant-words.ts";
import { auditEnglishPack } from "../../../scripts/i18n-audit.ts";
import { builtinPack } from "../src/locale/l10n/load.ts";
import { applyLanguages, appTitle, domain } from "../src/words.ts";

const root = join(import.meta.dirname, "../../..");
const HAN = /[㐀-鿿豈-﫿]/;

beforeAll(async () => {
  await applyLanguages(["en"]);
});

function walkPackageSources(dir: string, out: string[] = []): string[] {
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "test" || name === "l10n") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walkPackageSources(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

test("every workshop manifest and client or shell translation call resolves in en.json", () => {
  expect(auditEnglishPack(root)).toEqual([]);
}, 20_000);

test("zh-Hant and zh-Hant-HK load-time packs match deterministic opencc-js conversion of hans/*.json and catalog.json", async () => {
  const expected = await buildHantPacks(root);
  expect(await builtinPack("zh-Hant")).toEqual(expected["zh-Hant"]);
  expect(await builtinPack("zh-Hant-HK")).toEqual(expected["zh-Hant-HK"]);
});

interface Former {
  readonly prev?: readonly string[] | Readonly<Record<string, readonly string[]>>;
}

function formerIds(): Set<string> {
  const l10n = join(root, "packages/locale/src/locale/l10n");
  const read = (name: string): Record<string, Record<string, Former>> =>
    JSON.parse(readFileSync(join(l10n, name), "utf8")) as Record<string, Record<string, Former>>;
  const catalogued = Object.values(read("catalog.json")).flatMap((lines) =>
    Object.values(lines).flatMap((x) => (x.prev ?? []) as string[]),
  );
  const noted = Object.values(read("meta.json")).flatMap((m) => Object.values((m.prev ?? {}) as Record<string, string[]>).flat());
  return new Set([...catalogued, ...noted]);
}

test("every sentence en.json carries has a Traditional Chinese entry, unless only an older wording of a sentence uses its id", async () => {
  const former = formerIds();
  const hant = await builtinPack("zh-Hant");
  const english = await builtinPack("en");
  const lost = Object.entries(english ?? {}).flatMap(([name, lines]) =>
    Object.entries(lines)
      .filter(([id, text]) => text.trim() !== "" && hant?.[name]?.[id] === undefined && !former.has(id))
      .map(([id, text]) => `${name} ${id} ${text}`),
  );
  expect(lost).toEqual([]);
});

test("Traditional Chinese readers see Traditional Chinese for sentences the code writes in Simplified Chinese", async () => {
  await applyLanguages(["zh-Hant"]);
  try {
    expect(domain("embassy")("AI 与推理")).toBe("AI 與推理");
    expect(domain("embassy")("云端行政助手")).toBe("雲端行政助手");
    expect(domain("archive")("时间")).toBe("時間");
    expect(domain("archive")("主办")).toBe("主辦");
  } finally {
    await applyLanguages(["en"]);
  }
});

test("every shipped plugin about title and summary is mapped in workshop words", () => {
  const wordsSrc = readFileSync(join(root, "packages/app-workshop/src/client/words.tsx"), "utf8");
  const unmapped: string[] = [];
  for (const file of walkPackageSources(join(root, "packages"))) {
    const rel = relative(root, file).replace(/\\/g, "/");
    const text = readFileSync(file, "utf8");
    const nameMatch = /export const name = "([^"]+)"|super\(ctx,\s*"([^"]+)"\)/.exec(text);
    const aboutMatch = /about\s*=\s*\{\s*title:\s*"([^"]*)",\s*summary:\s*"([^"]*)"/.exec(text);
    if (!aboutMatch) continue;
    const id = nameMatch?.[1] ?? nameMatch?.[2] ?? "";
    const title = aboutMatch[1] ?? "";
    const summary = aboutMatch[2] ?? "";
    const titleMapped = !HAN.test(title) || wordsSrc.includes(`case "${id}":`) || wordsSrc.includes(`case "${title}":`);
    const summaryMapped = !HAN.test(summary) || wordsSrc.includes(`case "${id}":`);
    if (!titleMapped || !summaryMapped) {
      unmapped.push(`${rel} (${id}): title=${title} (mapped=${titleMapped}), summary=${summary} (mapped=${summaryMapped})`);
    }
  }
  expect(unmapped).toEqual([]);
});

test("POAP manifest title and summary resolve to English in en mode", () => {
  expect(appTitle("poap", "纪念章")).not.toMatch(HAN);
  expect(domain("poap")("活动与城邦 POAP 徽章发行与领取", { $ctx: "manifest.about" })).not.toMatch(HAN);
});
