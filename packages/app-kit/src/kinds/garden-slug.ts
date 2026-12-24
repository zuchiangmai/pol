import TinyPinyin from "tiny-pinyin";

interface PinyinModule {
  isSupported(force?: boolean): boolean;
  parse(str: string): { type: 1 | 2 | 3; source: string; target: string }[];
}

function isPinyinModule(value: unknown): value is PinyinModule {
  return typeof value === "object" && value !== null && "parse" in value && typeof value.parse === "function";
}

function resolvePinyinModule(mod: unknown): PinyinModule {
  if (isPinyinModule(mod)) return mod;
  if (typeof mod === "object" && mod !== null && "default" in mod && isPinyinModule(mod.default)) return mod.default;
  throw new Error("Failed to resolve tiny-pinyin module");
}

const pinyinApi = resolvePinyinModule(TinyPinyin);

/** Maximum byte/character length for a single Garden flat URL slug. */
export const GARDEN_SLUG_MAX = 80;

/** Strict lowercase hyphenated ASCII slug pattern for all 1-level `/@<handle>/<slug>` routes. */
export const GARDEN_SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Reserved system route segments and root files on every personal Garden site. */
export const PROTECTED_GARDEN_SLUGS = [
  "tag",
  "page",
  "_og",
  "assets",
  "feed.xml",
  "feed.json",
  "llms.txt",
  "llms-full.txt",
  "sitemap.xml",
] as const;

const SPECIAL_CHAR_MAP: Readonly<Record<string, string>> = {
  ß: "ss",
  ẞ: "ss",
  æ: "ae",
  Æ: "ae",
  œ: "oe",
  Œ: "oe",
  ø: "o",
  Ø: "o",
  đ: "d",
  Đ: "d",
  ð: "d",
  Ð: "d",
  ł: "l",
  Ł: "l",
  þ: "th",
  Þ: "th",
  ŋ: "ng",
  Ŋ: "ng",
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  ґ: "g",
  д: "d",
  е: "e",
  ё: "yo",
  є: "ye",
  ж: "zh",
  з: "z",
  и: "i",
  і: "i",
  ї: "yi",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  α: "a",
  β: "b",
  γ: "g",
  δ: "d",
  ε: "e",
  ζ: "z",
  η: "i",
  θ: "th",
  ι: "i",
  κ: "k",
  λ: "l",
  μ: "m",
  ν: "n",
  ξ: "x",
  ο: "o",
  π: "p",
  ρ: "r",
  σ: "s",
  ς: "s",
  τ: "t",
  υ: "y",
  φ: "f",
  χ: "ch",
  ψ: "ps",
  ω: "o",
};

function foldAsciiChars(text: string): string {
  let out = "";
  for (const ch of text) {
    const lower = ch.toLowerCase();
    if (Object.hasOwn(SPECIAL_CHAR_MAP, ch)) {
      out += SPECIAL_CHAR_MAP[ch];
    } else if (Object.hasOwn(SPECIAL_CHAR_MAP, lower)) {
      out += SPECIAL_CHAR_MAP[lower];
    } else {
      out += ch;
    }
  }
  return out;
}

function joinWordsWithinLimit(words: readonly string[], maxLength: number): string {
  if (words.length === 0 || maxLength <= 0) return "";
  let out = "";
  for (const word of words) {
    if (!word) continue;
    if (out === "") {
      out = word.slice(0, maxLength);
      if (word.length >= maxLength) break;
      continue;
    }
    if (out.length + 1 + word.length > maxLength) break;
    out = `${out}-${word}`;
  }
  return out;
}

/**
 * Transliterates an arbitrary Unicode title (including Chinese Hanzi via pinyin, accented Latin, Cyrillic, and mixed text)
 * into a clean lowercase hyphenated ASCII slug truncated on a word boundary within `maxLength` characters.
 */
export function transliterateGardenSlug(input: string, maxLength = GARDEN_SLUG_MAX): string {
  const trimmed = input.trim();
  if (!trimmed || maxLength <= 0) return "";
  const tokens = pinyinApi.isSupported() ? pinyinApi.parse(trimmed) : [{ type: 3 as const, source: trimmed, target: trimmed }];
  let expanded = "";
  for (const token of tokens) {
    if (token.type === 2) {
      expanded += ` ${token.target.toLowerCase()} `;
    } else {
      expanded += token.source;
    }
  }
  const folded = foldAsciiChars(expanded)
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/([A-Za-z0-9])['’‘]([A-Za-z0-9])/g, "$1$2")
    .toLowerCase();
  const words = folded.match(/[a-z0-9]+/g);
  if (!words || words.length === 0) return "";
  return joinWordsWithinLimit(words, maxLength);
}

/** Validates or normalizes an explicit owner-provided slug into a clean ASCII slug (`<= maxLength`), or `undefined` if empty. */
export function normalizeExplicitGardenSlug(raw: string | undefined, maxLength = GARDEN_SLUG_MAX): string | undefined {
  const clean = raw?.trim().toLowerCase() ?? "";
  if (!clean) return undefined;
  if (clean.length <= maxLength && GARDEN_SLUG_RE.test(clean)) return clean;
  const slug = transliterateGardenSlug(clean, maxLength);
  return slug !== "" ? slug : undefined;
}

/** Minimal language-edition title input for 4-tier Garden slug resolution. */
export interface GardenSlugEditionInput {
  readonly lang: string;
  readonly title?: string | undefined;
}

function isEnglishLang(lang: string): boolean {
  const clean = lang.trim().toLowerCase();
  return clean === "en" || clean.startsWith("en-");
}

/**
 * Resolves a work's base Garden slug using 4-tier priority:
 * 1. Explicit owner `slug` set in Garden `site/*`;
 * 2. English (`en*`) sibling edition title in the same `work` group;
 * 3. Chinese pinyin / Unicode ASCII transliteration (`<= 80` chars on word boundary);
 * 4. Fallback base token (`"post"` by default).
 */
export function resolveGardenWorkBaseSlug(options: {
  readonly explicitSlug?: string | undefined;
  readonly editions?: readonly GardenSlugEditionInput[] | undefined;
  readonly defaultTitle?: string | undefined;
  readonly maxLength?: number | undefined;
  readonly fallback?: string | undefined;
}): string {
  const maxLength = options.maxLength ?? GARDEN_SLUG_MAX;
  const explicit = normalizeExplicitGardenSlug(options.explicitSlug, maxLength);
  if (explicit) return explicit;

  for (const ed of options.editions ?? []) {
    if (!isEnglishLang(ed.lang) || !ed.title) continue;
    const enSlug = transliterateGardenSlug(ed.title, maxLength);
    if (enSlug) return enSlug;
  }

  if (options.defaultTitle) {
    const defSlug = transliterateGardenSlug(options.defaultTitle, maxLength);
    if (defSlug) return defSlug;
  }

  for (const ed of options.editions ?? []) {
    if (!ed.title) continue;
    const anySlug = transliterateGardenSlug(ed.title, maxLength);
    if (anySlug) return anySlug;
  }

  return normalizeExplicitGardenSlug(options.fallback, maxLength) ?? "post";
}

function trimSlugForSuffix(base: string, suffix: string, maxLength: number): string {
  const budget = Math.max(1, maxLength - suffix.length);
  if (base.length <= budget) return base;
  const words = base.split("-").filter(Boolean);
  const joined = joinWordsWithinLimit(words, budget);
  return joined || base.slice(0, budget).replace(/-+$/g, "") || "post";
}

/** Claims a collision-free slug in `used` (Ghost `generate-slug.js` parity: appends `-2`, `-3`, ... on collision). */
export function claimUniqueGardenSlug(base: string, used: Set<string>, maxLength = GARDEN_SLUG_MAX): string {
  const clean = normalizeExplicitGardenSlug(base, maxLength) ?? "post";
  if (!used.has(clean)) {
    used.add(clean);
    return clean;
  }
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const stem = trimSlugForSuffix(clean, suffix, maxLength);
    const candidate = `${stem}${suffix}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/** Evergreen page entry participating in a personal site's single 1-level slug namespace. */
export interface GardenPageSlugCandidate {
  readonly key: string;
  readonly title?: string | undefined;
  readonly explicitSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly order?: number | undefined;
  readonly at?: number | undefined;
}

/** Ordered `Set` curation entry participating in a personal site's single 1-level slug namespace. */
export interface GardenSetSlugCandidate {
  readonly key: string;
  readonly title: string;
  readonly explicitSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly order?: number | undefined;
  readonly at?: number | undefined;
}

/** Synced `Article` or `Recap` entry participating in a personal site's chronological 1-level slug namespace. */
export interface GardenWorkSlugCandidate {
  readonly workRef: string;
  readonly publishedAt: number;
  readonly tieBreaker?: string | undefined;
  readonly shortCode?: string | undefined;
  readonly legacyArticleSlug?: string | undefined;
  readonly explicitSlug?: string | undefined;
  readonly lockedSlug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly defaultTitle?: string | undefined;
  readonly editions?: readonly GardenSlugEditionInput[] | undefined;
}

/** Deterministically allocated flat slugs and `301` redirect table for a single personal Garden site. */
export interface AllocatedGardenSiteSlugs {
  readonly pageSlugs: ReadonlyMap<string, string>;
  readonly setSlugs: ReadonlyMap<string, string>;
  readonly workSlugs: ReadonlyMap<string, string>;
  readonly redirects: ReadonlyMap<string, string>;
  readonly usedSlugs: ReadonlySet<string>;
  readonly hasArticlesPage: boolean;
}

/**
 * Allocates flat 1-level `/@<handle>/<slug>` routes across `PROTECTED_GARDEN_SLUGS`, evergreen `Page`s,
 * named `Set`s, and chronologically ordered (`publishedAt`, tie-break `tieBreaker || workRef`) `Article`s & `Recap`s,
 * preserving locked published slugs across title edits and building `301` redirects from changed/legacy paths.
 * `/articles` belongs to the owner's own page or set when one claims it, and to the generated list of works otherwise.
 */
export function allocateGardenSiteSlugs(input: {
  readonly handle: string;
  readonly staticReservedSlugs?: Iterable<string> | undefined;
  readonly pages?: readonly GardenPageSlugCandidate[] | undefined;
  readonly sets?: readonly GardenSetSlugCandidate[] | undefined;
  readonly works?: readonly GardenWorkSlugCandidate[] | undefined;
}): AllocatedGardenSiteSlugs {
  const handle = input.handle.trim().toLowerCase();
  const basePrefix = `/@${handle}`;
  const used = new Set<string>(PROTECTED_GARDEN_SLUGS);
  for (const s of input.staticReservedSlugs ?? []) {
    const clean = s
      .trim()
      .toLowerCase()
      .replace(/^\/+|\/+$/g, "");
    if (clean) used.add(clean);
  }

  const pageSlugs = new Map<string, string>();
  const setSlugs = new Map<string, string>();
  const workSlugs = new Map<string, string>();
  const pendingRedirects: Array<readonly [string, string]> = [];

  const orderedPages = [...(input.pages ?? [])].sort(
    (a, b) =>
      (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
      (a.at ?? 0) - (b.at ?? 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (const p of orderedPages) {
    const base =
      normalizeExplicitGardenSlug(p.explicitSlug) ??
      ((p.title ? transliterateGardenSlug(p.title) : "") || transliterateGardenSlug(p.key) || "page");
    const slug = claimUniqueGardenSlug(base, used);
    pageSlugs.set(p.key, slug);
    const cleanKey = normalizeExplicitGardenSlug(p.key);
    if (cleanKey && cleanKey !== "home" && cleanKey !== slug) {
      pendingRedirects.push([`${basePrefix}/${cleanKey}`, `${basePrefix}/${slug}`]);
    }
    for (const old of p.prevSlugs ?? []) {
      const cleanOld = normalizeExplicitGardenSlug(old);
      if (cleanOld && cleanOld !== slug) pendingRedirects.push([`${basePrefix}/${cleanOld}`, `${basePrefix}/${slug}`]);
    }
  }

  const orderedSets = [...(input.sets ?? [])].sort(
    (a, b) =>
      (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER) ||
      (a.at ?? 0) - (b.at ?? 0) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
  for (const setItem of orderedSets) {
    const base = normalizeExplicitGardenSlug(setItem.explicitSlug) ?? (transliterateGardenSlug(setItem.title) || "series");
    const slug = claimUniqueGardenSlug(base, used);
    setSlugs.set(setItem.key, slug);
    for (const old of setItem.prevSlugs ?? []) {
      const cleanOld = normalizeExplicitGardenSlug(old);
      if (cleanOld && cleanOld !== slug) pendingRedirects.push([`${basePrefix}/${cleanOld}`, `${basePrefix}/${slug}`]);
    }
  }

  const articlesPath = `${basePrefix}/articles`;
  const ownerUsesArticles = used.has("articles");
  const ownerMovedArticles = pendingRedirects.some(([from]) => from === articlesPath);
  const hasArticlesPage = !ownerUsesArticles && !ownerMovedArticles && (input.works?.length ?? 0) > 0;
  used.add("articles");

  const orderedWorks = [...(input.works ?? [])].sort((a, b) => {
    if (a.publishedAt !== b.publishedAt) return a.publishedAt - b.publishedAt;
    const ta = a.tieBreaker ?? a.workRef;
    const tb = b.tieBreaker ?? b.workRef;
    return ta < tb ? -1 : ta > tb ? 1 : 0;
  });

  for (const w of orderedWorks) {
    const explicit = normalizeExplicitGardenSlug(w.explicitSlug);
    const locked = !explicit ? normalizeExplicitGardenSlug(w.lockedSlug) : undefined;
    const currentGeneratedBase = resolveGardenWorkBaseSlug({
      editions: w.editions,
      defaultTitle: w.defaultTitle,
      fallback: "post",
    });
    const base = explicit ?? locked ?? currentGeneratedBase;
    const slug = claimUniqueGardenSlug(base, used);
    workSlugs.set(w.workRef, slug);

    const target = `${basePrefix}/${slug}`;
    pendingRedirects.push([`${basePrefix}/articles/${slug}`, target]);
    if (currentGeneratedBase && currentGeneratedBase !== slug) {
      pendingRedirects.push([`${basePrefix}/${currentGeneratedBase}`, target]);
      pendingRedirects.push([`${basePrefix}/articles/${currentGeneratedBase}`, target]);
    }
    if (w.lockedSlug) {
      const priorLocked = normalizeExplicitGardenSlug(w.lockedSlug);
      if (priorLocked && priorLocked !== slug) {
        pendingRedirects.push([`${basePrefix}/${priorLocked}`, target]);
        pendingRedirects.push([`${basePrefix}/articles/${priorLocked}`, target]);
      }
    }
    for (const old of w.prevSlugs ?? []) {
      const cleanOld = normalizeExplicitGardenSlug(old);
      if (cleanOld && cleanOld !== slug) {
        pendingRedirects.push([`${basePrefix}/${cleanOld}`, target]);
        pendingRedirects.push([`${basePrefix}/articles/${cleanOld}`, target]);
      }
    }
    if (w.legacyArticleSlug) {
      const legacy = w.legacyArticleSlug.trim().toLowerCase();
      if (legacy) {
        pendingRedirects.push([`${basePrefix}/articles/${legacy}`, target]);
        if (legacy !== slug) pendingRedirects.push([`${basePrefix}/${legacy}`, target]);
      }
    }
    if (w.shortCode) {
      const code = w.shortCode.trim().toLowerCase();
      if (code) {
        pendingRedirects.push([`${basePrefix}/articles/${code}`, target]);
        if (code !== slug) pendingRedirects.push([`${basePrefix}/${code}`, target]);
      }
    }
  }

  if (!ownerUsesArticles && !hasArticlesPage) used.delete("articles");

  const redirects = new Map<string, string>();
  redirects.set(`${basePrefix}/page/1`, basePrefix);

  for (const [fromPath, toPath] of pendingRedirects) {
    const rel = fromPath.startsWith(`${basePrefix}/`) ? fromPath.slice(basePrefix.length + 1) : "";
    if (!rel || used.has(rel) || fromPath === toPath) continue;
    if (!redirects.has(fromPath)) redirects.set(fromPath, toPath);
  }

  if (!used.has("articles") && !redirects.has(articlesPath)) redirects.set(articlesPath, basePrefix);

  return { pageSlugs, setSlugs, workSlugs, redirects, usedSlugs: used, hasArticlesPage };
}

/** Normalized public or `#`-internal Garden tag with Ghost-compatible CSS class metadata. */
export interface ResolvedGardenTag {
  readonly raw: string;
  readonly name: string;
  readonly slug: string;
  readonly internal: boolean;
  readonly cssClass: string;
}

const DEFAULT_TAG_DISPLAY: Readonly<Record<string, string>> = {
  article: "Article",
  recap: "Recap",
};

/** Returns true when a raw Garden tag starts with `#` (Ghost internal tag convention). */
export function isInternalGardenTag(raw: string): boolean {
  return raw.trim().startsWith("#");
}

/** Parses and normalizes a raw Garden tag string (`"Essays"`, `"#featured"`, `"#recap"`) into a `ResolvedGardenTag`. */
export function normalizeGardenTag(raw: string): ResolvedGardenTag | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const internal = trimmed.startsWith("#");
  const stripped = (internal ? trimmed.slice(1) : trimmed).trim();
  if (!stripped) return undefined;
  const slug = transliterateGardenSlug(stripped, 64);
  if (!slug) return undefined;
  const name =
    DEFAULT_TAG_DISPLAY[stripped.toLowerCase()] && stripped === stripped.toLowerCase()
      ? (DEFAULT_TAG_DISPLAY[stripped.toLowerCase()] ?? stripped)
      : stripped;
  return {
    raw: internal ? `#${stripped}` : stripped,
    name,
    slug,
    internal,
    cssClass: internal ? `tag-hash-${slug}` : `tag-${slug}`,
  };
}

/**
 * Merges a work's intrinsic Garden type tag (`"article"` or `"recap"`) with the site owner's custom ordered Garden tags.
 * If the owner explicitly includes `#article` / `#recap`, the type tag becomes internal accordingly.
 */
export function resolveGardenWorkTags(
  workKind: "article" | "recap",
  ownerTags?: readonly string[] | undefined,
): readonly ResolvedGardenTag[] {
  const parsed: ResolvedGardenTag[] = [];
  const seenSlugs = new Set<string>();
  let explicitTypeTag = false;

  for (const raw of ownerTags ?? []) {
    const tag = normalizeGardenTag(raw);
    if (!tag) continue;
    const dedupeKey = `${tag.internal ? "#" : ""}${tag.slug}`;
    if (seenSlugs.has(dedupeKey)) continue;
    seenSlugs.add(dedupeKey);
    if (tag.slug === workKind) explicitTypeTag = true;
    parsed.push(tag);
  }

  if (!explicitTypeTag) {
    const intrinsic = normalizeGardenTag(workKind);
    if (intrinsic) parsed.unshift(intrinsic);
  }

  return parsed;
}

/** Builds Ghost `{{post_class}}`-compatible CSS class tokens for a rendered post or evergreen page. */
export function buildGardenPostClass(options: {
  readonly isPage?: boolean | undefined;
  readonly tags?: readonly ResolvedGardenTag[] | undefined;
  readonly featured?: boolean | undefined;
  readonly hasImage?: boolean | undefined;
}): string {
  const classes: string[] = ["post"];
  if (options.isPage) {
    classes.push("page");
  }
  let hasFeaturedTag = Boolean(options.featured);
  for (const tag of options.tags ?? []) {
    if (!classes.includes(tag.cssClass)) classes.push(tag.cssClass);
    if (tag.slug === "featured") hasFeaturedTag = true;
  }
  if (hasFeaturedTag && !classes.includes("featured")) {
    classes.push("featured");
  }
  if (!options.hasImage) {
    classes.push("no-image");
  }
  return classes.join(" ");
}
