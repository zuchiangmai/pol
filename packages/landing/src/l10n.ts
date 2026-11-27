// Standalone pre-boot localization for @pol/landing.
// Zero runtime dependency on @pol/locale so the landing chunk stays small and runs before main.ts.

import { KEYS, LEGACY_KEYS, migrateOnce, readWithLegacy, type StorageLike } from "./storage.ts";

/** Event dispatched when cached locale dictionaries update. */
export const L10N_EVENT = "pol:l10n";

export type DictEntry = readonly [text: string, locale: string];
export type LandingDict = Readonly<Record<string, DictEntry>>;
export type BootDicts = Readonly<Record<string, LandingDict>>;

export interface TranslateValues {
  readonly $ctx?: string;
  readonly $note?: string;
  readonly [key: string]: unknown;
}

export interface LandingLocale {
  t(src: string, values?: TranslateValues): string;
  reload(): void;
  /**
   * Names the app in the home-screen title, and in the tab while the page's head names no city (`siteNameOf`).
   * On `pol:l10n` the tab is named again only while it still holds what this put there.
   */
  syncTitle(doc?: Document): void;
  listen(target?: EventTarget): () => void;
}

/** cyrb53 base36 message id matching @pol/locale's hashId so cached `os` translations resolve directly. */
export function hashId(src: string, ctx = ""): string {
  const s = ctx ? `${ctx}\u0004${src}` : src;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, "0");
}

const HAN = "\u3400-\u9fff\uf900-\ufaff";
const HAN_LATIN = new RegExp(`([${HAN}])([A-Za-z0-9])`, "g");
const LATIN_HAN = new RegExp(`([A-Za-z0-9])([${HAN}])`, "g");

/** Inserts a thin ASCII space between Han characters and Latin letters or digits. */
export function spaced(text: string): string {
  return text.replace(HAN_LATIN, "$1 $2").replace(LATIN_HAN, "$1 $2");
}

function isDictEntry(value: unknown): value is DictEntry {
  return Array.isArray(value) && typeof value[0] === "string" && typeof value[1] === "string";
}

function parseDict(raw: unknown): Record<string, DictEntry> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, DictEntry> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (isDictEntry(value)) out[key] = value;
  }
  return out;
}

function parseJson(text: string | null): unknown {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return null;
  }
}

/** The language when the browser names none, as @pol/locale's DEFAULT_LANG. */
const DEFAULT_LANG = "en";

/** The browser's languages (`navLanguages` in its place), for a person who never picked one or chose to follow them; else English. */
function browserLanguages(navLanguages?: readonly string[]): string[] {
  if (navLanguages && navLanguages.length > 0) return [...navLanguages];
  const nav = globalThis.navigator;
  if (nav?.languages && nav.languages.length > 0) return [...nav.languages];
  return nav?.language ? [nav.language] : [DEFAULT_LANG];
}

/**
 * Reads the person's languages as @pol/locale's `prefs()` does: the list kept on this device (V0.2's sibian-os:langs
 * moved under pol's key once on boot, else V0.2's older "zh" or "en"), and the browser's when the list kept is empty
 * (the choice to follow it) or nothing was kept (zumind 0185).
 */
export function readPreferredLanguages(storage: StorageLike | undefined, navLanguages?: readonly string[]): string[] {
  const saved = parseJson(migrateOnce(storage, KEYS.langs, LEGACY_KEYS.langs));
  if (Array.isArray(saved)) return saved.length > 0 ? saved.map((tag) => String(tag)) : browserLanguages(navLanguages);
  const old = readWithLegacy(storage, LEGACY_KEYS.lang);
  if (old === "zh") return ["zh-Hans"];
  if (old === "en") return ["en"];
  return browserLanguages(navLanguages);
}

/** The dictionary for the person's languages; past the languages it has, English, as @pol/locale's chain ends. */
function pickBootDict(bootDicts: BootDicts, languages: readonly string[]): Record<string, DictEntry> {
  for (const tag of languages) {
    const low = tag.toLowerCase();
    if (/^zh(-hans|-cn|-sg|-my)?$|^zh-hans-/.test(low)) return {};
    if (/^zh-(hk|mo)|^zh-hant-(hk|mo)/.test(low)) return { ...bootDicts["zh-Hant"], ...bootDicts["zh-Hant-HK"] };
    if (/^zh-(hant|tw)/.test(low)) return { ...bootDicts["zh-Hant"] };
    const base = low === "en-xa" ? "en" : (low.split("-")[0] ?? low);
    const matched = bootDicts[base];
    if (matched) return { ...matched };
  }
  return { ...bootDicts[DEFAULT_LANG] };
}

function readCachedOsDict(storage: StorageLike | undefined): Record<string, DictEntry> {
  const small = parseJson(readWithLegacy(storage, KEYS.l10nOs, LEGACY_KEYS.l10nOs));
  const parsedSmall = parseDict(small);
  if (Object.keys(parsedSmall).length > 0) return parsedSmall;
  const full = parseJson(readWithLegacy(storage, KEYS.l10n, LEGACY_KEYS.l10n));
  if (full && typeof full === "object" && "dict" in full && full.dict && typeof full.dict === "object" && "os" in full.dict) {
    return parseDict(full.dict.os);
  }
  return {};
}

export interface LandingLocaleOptions {
  readonly storage?: StorageLike | undefined;
  /** The dictionaries for a device with no words cached; the landing's own (`BOOT_DICTS`) when not given. */
  readonly bootDicts?: BootDicts | undefined;
  /** The browser's languages in place of navigator's, followed only when the person picked following them. */
  readonly languages?: readonly string[] | undefined;
}

const APP_TITLE_CTX = "这个应用的名字：网页标题、加到手机主屏时的名字；别的语言用 Polis";

/** Each sentence the landing says, its context, and its words in @pol/locale's English pack (test/landing.test.ts). */
const ENGLISH: readonly (readonly [src: string, ctx: string, text: string])[] = [
  ["城", APP_TITLE_CTX, "Polis"],
  ["正在打开", "", "Opening"],
  ["正在切换城", "", "Switching cities…"],
  ["网络较慢，请稍候", "", "The connection is slow. This may take a moment."],
  ["我下到{city}", "", "I went down to {city}"],
  ["昨天，我下到比雷埃夫斯港", "", "I went down yesterday to the Piraeus"],
  ["下到{city}去", "", "Going down to {city}"],
  ["回到自己的城", "", "Heading back to your city"],
];

/**
 * The words the landing carries itself, for a device with none cached yet (a first visit): English, the language of
 * a person who never picked one, so that visit is in English from its first frame.
 */
export const BOOT_DICTS: BootDicts = {
  [DEFAULT_LANG]: Object.fromEntries(ENGLISH.map(([src, ctx, text]): [string, DictEntry] => [hashId(src, ctx), [text, DEFAULT_LANG]])),
};

/**
 * The city's name the page came with. The host fills the page's head from the city's card, its name in og:site_name
 * (@pol/city-head, zumind 0173); that title is the city's, so the landing leaves it. A head not filled has none.
 */
export function siteNameOf(doc: Document): string | undefined {
  const name = doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content")?.trim();
  return name ? name : undefined;
}

/** Creates a self-contained landing translator with no module-level mutable state. */
export function createLandingLocale(options: LandingLocaleOptions = {}): LandingLocale {
  let dict: Record<string, DictEntry> = {};
  // The document this landing names, and the tab's title it put there (none when the head named the city): once the
  // layout has named the tab, it stays.
  let named: { readonly doc: Document; readonly title: string | undefined } | undefined;

  const reload = (): void => {
    const langs = readPreferredLanguages(options.storage, options.languages);
    const cached = readCachedOsDict(options.storage);
    dict = Object.keys(cached).length > 0 ? cached : pickBootDict(options.bootDicts ?? BOOT_DICTS, langs);
  };

  reload();

  const t = (src: string, values: TranslateValues = {}): string => {
    const ctx = typeof values.$ctx === "string" ? values.$ctx : "";
    const hit = dict[hashId(src, ctx)];
    const out = (hit ? hit[0] : src).replace(/\{(\w+)\}/g, (match, key: string) => (values[key] == null ? match : String(values[key])));
    return !hit || hit[1].startsWith("zh") ? spaced(out) : out;
  };

  /** Names the app on the home screen, and in the tab when `tab` and the page's head names no city. */
  const name = (doc: Document, tab: boolean): void => {
    if (doc.querySelector('link[rel="manifest"]')?.getAttribute("href") === "/health.webmanifest") return;
    const title = t("城", { $ctx: APP_TITLE_CTX });
    doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", title);
    if (!tab || siteNameOf(doc) !== undefined) return;
    doc.title = title;
    named = { doc, title };
  };

  const syncTitle = (doc: Document | undefined = globalThis.document): void => {
    if (!doc) return;
    named = { doc, title: undefined };
    name(doc, true);
  };

  const listen = (target: EventTarget | undefined = globalThis): (() => void) => {
    if (!target || typeof target.addEventListener !== "function") return () => undefined;
    const onUpdate = (): void => {
      reload();
      const doc = named?.doc ?? globalThis.document;
      if (doc) name(doc, named?.title !== undefined && doc.title === named.title);
    };
    target.addEventListener(L10N_EVENT, onUpdate);
    return () => target.removeEventListener(L10N_EVENT, onUpdate);
  };

  return { t, reload, syncTitle, listen };
}
