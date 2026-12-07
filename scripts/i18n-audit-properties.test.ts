import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { expect, test } from "vitest";
import { hashId } from "../packages/locale/src/locale/i18n.ts";
import { parseModule } from "./ast.ts";
import { auditEnglishPack, hasBareHanInComponent, localeHashId } from "./i18n-audit.ts";

const lit = (value: string): string => JSON.stringify(value);
const hanArb = fc
  .array(fc.integer({ min: 0x4e00, max: 0x9fa5 }), { minLength: 1, maxLength: 6 })
  .map((points) => String.fromCodePoint(...points));
const latinArb = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,8}[A-Za-z]$/);
const mixedArb = fc.tuple(fc.option(latinArb, { nil: "" }), hanArb, fc.option(latinArb, { nil: "" })).map((parts) => parts.join(""));
const slugArb = fc.stringMatching(/^[a-z]{1,5}$/).map((tail) => `k${tail}`);

function repo(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), "pol-i18n-audit-prop-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function audited(files: Readonly<Record<string, string>>): string[] {
  const root = repo(files);
  try {
    return auditEnglishPack(root).sort();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("the audit looks a sentence up under the id the locale packs are keyed by, with or without a context (fix 9b2805719)", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 40 }), fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), (sentence, context) => {
      expect(localeHashId(sentence, context)).toBe(hashId(sentence, context));
      expect(localeHashId(sentence, context)).toMatch(/^[0-9a-z]{11}$/);
    }),
    { numRuns: 200 },
  );
});

const BARE = [
  (said: string) => `<p>${said}</p>`,
  (said: string) => `<input placeholder=${lit(said)} />`,
  (said: string) => `<input placeholder={${lit(said)}} />`,
  (said: string) => `<input placeholder={\`${said}\${n}\`} />`,
  (said: string) => `<input placeholder={\`\${n}${said}\`} />`,
] as const;
const CLEAN = [
  (han: string, _latin: string) => `<p>{t(${lit(han)})}</p>`,
  (han: string, _latin: string) => `<input placeholder={t(${lit(han)})} />`,
  (han: string, _latin: string) => `<p>{t(${lit(han)}, { $ctx: ${lit(han)} })}</p>`,
  (han: string, _latin: string) => `<p>{n}{/* ${han} */}</p>`,
  (_han: string, latin: string) => `<p>${latin}</p>`,
  (_han: string, latin: string) => `<input placeholder=${lit(latin)} />`,
  (_han: string, latin: string) => `<input placeholder={\`${latin}\${n}\`} />`,
] as const;

test("a component is flagged exactly when a Han sentence stands bare in its markup: as text, as an attribute or inside an attribute's template; one said through t never is (fix 9b2805719)", () => {
  const cleanArb = fc.tuple(fc.constantFrom(...CLEAN), mixedArb, latinArb).map(([form, han, latin]) => form(han, latin));
  const bareArb = fc.tuple(fc.constantFrom(...BARE), mixedArb).map(([form, said]) => form(said));
  const page = (parts: readonly string[]): boolean =>
    hasBareHanInComponent(parseModule(`export function Page({ t, n }) { return <>\n${parts.join("\n")}\n</>; }`, "page.tsx"));
  fc.assert(
    fc.property(fc.array(cleanArb, { maxLength: 5 }), bareArb, fc.nat(), (clean, bare, at) => {
      expect(page(clean)).toBe(false);
      const where = at % (clean.length + 1);
      expect(page([...clean.slice(0, where), bare, ...clean.slice(where)]), bare).toBe(true);
    }),
    { numRuns: 200 },
  );
});

type Held = "own" | "os" | "nowhere";
const heldArb: fc.Arbitrary<Held> = fc.constantFrom("own", "os", "nowhere");
const saidArb = fc.record({
  sentence: fc.oneof(mixedArb, latinArb),
  context: fc.option(latinArb, { nil: "" }),
  held: heldArb,
});

function pack(own: string, entries: readonly { readonly sentence: string; readonly context: string; readonly held: Held }[]): string {
  const book: Record<string, Record<string, string>> = { [own]: {}, os: {} };
  for (const entry of entries) {
    const shelf = entry.held === "own" ? book[own] : entry.held === "os" ? book.os : undefined;
    if (shelf !== undefined) shelf[hashId(entry.sentence, entry.context)] = "English";
  }
  return JSON.stringify(book);
}

const isHan = (text: string): boolean => /[㐀-鿿豈-﫿]/.test(text);

test("an app's sentence is reported exactly when it has Han and no English under its own id: a page's sentence may be held by the app or by os, a manifest's title and summary by the app only (fix 9b2805719)", () => {
  fc.assert(
    fc.property(
      slugArb,
      fc.uniqueArray(saidArb, { maxLength: 6, selector: (said) => said.sentence }),
      fc.record({ sentence: fc.oneof(mixedArb, latinArb), held: heldArb }),
      fc.record({ sentence: fc.oneof(mixedArb, latinArb), held: heldArb }),
      (app, said, title, summary) => {
        const page = [
          "export function Page({ t }) { return <>",
          ...said.map(({ sentence, context }) =>
            context === "" ? `<p>{t(${lit(sentence)})}</p>` : `<p>{t(${lit(sentence)}, { $ctx: ${lit(context)} })}</p>`,
          ),
          "</>; }",
        ].join("\n");
        const rel = `market/${app}/src/client/page.tsx`;
        const want = [
          ...(isHan(title.sentence) && title.held !== "own"
            ? [
                `market/${app}/package.json: untranslated-en (standard 10): pol.title ${lit(title.sentence)} is missing from en.json[${lit(app)}]`,
              ]
            : []),
          ...(isHan(summary.sentence) && summary.held !== "own"
            ? [
                `market/${app}/package.json: untranslated-en (standard 10): pol.summary ${lit(summary.sentence)} is missing from en.json[${lit(app)}]`,
              ]
            : []),
          ...said.flatMap(({ sentence, held }, at) =>
            isHan(sentence) && held === "nowhere"
              ? [`${rel}:${at + 2}: untranslated-en (standard 10): ${lit(sentence)} has no English entry in domain ${lit(app)} (or "os")`]
              : [],
          ),
        ].sort();
        const found = audited({
          "packages/locale/src/locale/l10n/packs/en.json": pack(app, [
            ...said,
            { ...title, context: "manifest.name" },
            { ...summary, context: "manifest.about" },
          ]),
          [`market/${app}/package.json`]: JSON.stringify({ pol: { name: app, title: title.sentence, summary: summary.sentence } }),
          [rel]: page,
        });
        expect(found).toEqual(want.map((problem) => expect.stringContaining(problem)));
      },
    ),
    { numRuns: 40 },
  );
});

const manifestArb = fc.record({
  name: fc.oneof(mixedArb, latinArb),
  lang: fc.constantFrom("en", "en-US", "zh-CN", "zh-Hant", undefined),
});

test("a web manifest is reported once for a language that is not exactly en and once for any Han in it, and for nothing else (fix 34050c7d6)", () => {
  fc.assert(
    fc.property(fc.uniqueArray(fc.tuple(slugArb, manifestArb), { minLength: 1, maxLength: 3, selector: ([name]) => name }), (manifests) => {
      const want = manifests
        .flatMap(([name, manifest]) => {
          const rel = `apps/web/public/${name}.webmanifest`;
          return [
            ...(manifest.lang === "en"
              ? []
              : [`${rel}: untranslated-en (standard 10): "lang" must be "en" (found ${JSON.stringify(manifest.lang)})`]),
            ...(isHan(manifest.name) ? [`${rel}: untranslated-en (standard 10): webmanifest contains Han characters`] : []),
          ];
        })
        .sort();
      const found = audited({
        "packages/locale/src/locale/l10n/packs/en.json": "{}",
        ...Object.fromEntries(manifests.map(([name, manifest]) => [`apps/web/public/${name}.webmanifest`, JSON.stringify(manifest)])),
        "apps/web/public/other.json": JSON.stringify({ name: "城邦", lang: "zh-CN" }),
      });
      expect(found).toEqual(want.map((problem) => expect.stringContaining(problem)));
    }),
    { numRuns: 40 },
  );
});

const HOMES = [
  (slug: string) => `packages/${slug}`,
  (slug: string) => `packages/app-${slug}`,
  (slug: string) => `packages/client/ui-${slug}`,
] as const;
const ABOUTS = [
  { told: true, text: (fields: string) => `export const about = {\n${fields}\n};` },
  { told: true, text: (fields: string) => `export class Unit {\n static readonly about = {\n${fields}\n};\n}` },
  { told: false, text: (fields: string) => `const about = {\n${fields}\n};\nexport const version = about.version;` },
  { told: false, text: (fields: string) => `export const other = {\n${fields}\n};` },
] as const;

test("a package's about title and summary are reported exactly when they have Han and neither os nor the package's own words hold their English, whether about is an exported constant or a class's own (fix 34050c7d6)", () => {
  const fieldArb = fc.record({ sentence: fc.oneof(mixedArb, latinArb), held: heldArb });
  fc.assert(
    fc.property(
      slugArb,
      fc.constantFrom(...HOMES),
      fc.constantFrom(...ABOUTS),
      fc.boolean(),
      fieldArb,
      fieldArb,
      (slug, home, about, prefixed, title, summary) => {
        fc.pre(title.sentence !== summary.sentence || title.held === summary.held);
        const own = prefixed ? `pol-${slug}` : slug;
        const rel = `${home(slug)}/src/unit.ts`;
        const offset = about.text("").split("\n").indexOf("") + 1;
        const want = about.told
          ? [
              ...(isHan(title.sentence) && title.held === "nowhere"
                ? [
                    `${rel}:${offset}: untranslated-en (standard 10): about.title ${lit(title.sentence)} has no English entry in "os" (or ${lit(own)})`,
                  ]
                : []),
              ...(isHan(summary.sentence) && summary.held === "nowhere"
                ? [
                    `${rel}:${offset + 1}: untranslated-en (standard 10): about.summary ${lit(summary.sentence)} has no English entry in "os" (or ${lit(own)})`,
                  ]
                : []),
            ].sort()
          : [];
        const found = audited({
          "packages/locale/src/locale/l10n/packs/en.json": pack(own, [
            { ...title, context: "" },
            { ...summary, context: "" },
          ]),
          [rel]: about.text(` title: ${lit(title.sentence)},\n summary: ${lit(summary.sentence)},\n version: "0.1.0",`),
        });
        expect(found).toEqual(want.map((problem) => expect.stringContaining(problem)));
      },
    ),
    { numRuns: 60 },
  );
});
