// 设置's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the words,
// the layout and its object layer's service, the model the plugin provides
// (model.hall). It registers 设置 in `main` under the plugin's name, app-hall,
// declaring the place it leaves for others' sections (model.ts HallPlaces),
// and 设置's addresses with the layout: /settings, its sections and 身份 at
// /me. When 设置 unloads, the model goes, this plugin stops, and the page and
// its addresses with it.
//
// What touches the browser is here, in `apply`, not in a component (dsh's
// interface adapter; zumind 0160): the page's languages (V0.2's language
// state: what can be picked, picking one, how far each is translated, the
// text still to translate), the browser's word on keeping this origin's data,
// saving a file, and the clipboard. The page is given them as sources and
// functions, and draws.

import { sameData } from "@pol/app-kit";
import { cell } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import * as languages from "@pol/locale/languages";
import { kindOf } from "@pol/locale/perm";
import { appTitle, domain } from "@pol/locale/words";
import { fmt, withSaid } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import type { Dump, HallFace, Kept, LangRow, Languages, Say } from "./kit.ts";
import { HallPage } from "./page.tsx";

export const inject = ["slots", "locale", "layout", "model.hall"];

/** 身份's own address; the rest of 设置 is at /settings. */
const ME = "/me";

/** A path without a slash at its end ("/me/" is "/me"). */
const trimmed = (path: string): string => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

/**
 * Where in 设置 an address is (the page's `sub`): "me" for 身份 (/me), the section and what follows it for one of
 * 设置's own sections (/settings/hall/<section>/…, model.ts HOME), and "" for 设置 itself and for any other address
 * under /settings/ that no page of its own answers.
 */
function hallSub(at: PanelInfo): string {
  if (trimmed(at.path) === ME) return "me";
  const [first = "", ...rest] = at.rest.split("/");
  return first === "hall" ? decodedRest(rest.join("/")) : "";
}

const PLACES = { "hall.section": { kind: "list", scope: "root" } } as const;

const same = (a: unknown, b: unknown): boolean => sameData(a, b);

/** The page's languages now (V0.2's pick.js and i18n.js). */
function languagesNow(): Languages {
  const { cur, list, auto } = languages.choices();
  const here = languages.lang();
  const names = here === languages.PSEUDO ? "en" : here;
  const order = languages
    .chain()
    .filter((l) => l !== languages.PSEUDO || here === languages.PSEUDO)
    .map((l) => fmt.language(l, names))
    .join(" → ");
  return { cur, list, auto, here, names, order, source: languages.SOURCE };
}

/** Each language's coverage, with its share as one number (including the 100% source language). */
async function coverage(): Promise<readonly LangRow[]> {
  const [list, cat] = await Promise.all([languages.coverage([]), languages.catalog()]);
  const sourceDomains = Object.entries(cat).map(([d, m]) => {
    const n = Object.keys(m).length;
    return { domain: d, total: n, human: n, machine: 0, stale: 0, pct: 100 };
  });
  const sourceTotal = sourceDomains.reduce((sum, d) => sum + d.total, 0);
  const sourceRow: LangRow = {
    locale: languages.SOURCE,
    total: sourceTotal,
    human: sourceTotal,
    machine: 0,
    stale: 0,
    missing: 0,
    source: "source",
    pct: 100,
    domains: sourceDomains,
  };
  const rows = list.map((c) => ({
    ...c,
    pct: languages.pct(c),
    domains: c.domains.map((d) => ({ ...d, pct: languages.pct(d) })),
  }));
  return rows.some((r) => r.locale === languages.SOURCE) ? rows : [sourceRow, ...rows];
}

/** Whether the page is in a frame, where a browser does not let it download. */
const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

/** Downloads `text` as a file named `name`; in a frame, answers it to be shown and copied instead. */
function save(name: string, text: string, type: string): Dump | undefined {
  if (framed()) return { name, text };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return undefined;
}

/** Downloads `chunks` as a file named `name`; false in a frame, where a browser does not let the page download. */
function saveBytes(name: string, chunks: readonly Uint8Array[], type: string): boolean {
  if (framed()) return false;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob(
      chunks.map((c) => c.slice()),
      { type },
    ),
  );
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return true;
}

/** A closed city's export's file name: the end of its DID and the day, as 数据舱's are stamped. */
const cityFile = (did: string): string => `pol-${did.slice(-8)}-${new Date().toISOString().slice(0, 10)}.car`;

/* 待译：每句带原文、英文、说明、现在的译文，翻好了原样传回来 */
async function exportPack(locale: string): Promise<Dump | undefined> {
  const isSource = locale === languages.SOURCE;
  const [cat, en, mine] = await Promise.all([
    languages.catalog(),
    languages.builtinPack("en"),
    isSource ? Promise.resolve(null) : languages.builtinPack(locale),
  ]);
  const entries = [];
  for (const [d, m] of Object.entries(cat)) {
    for (const [id, e] of Object.entries(m)) {
      entries.push({
        domain: d,
        id,
        s: e.s,
        en: en?.[d]?.[id] || "",
        ...(e.ctx ? { ctx: e.ctx } : {}),
        ...(e.note ? { note: e.note } : {}),
        ...(e.max ? { max: e.max } : {}),
        ...(e.key ? { key: true } : {}),
        text: isSource ? e.s : mine?.[d]?.[id] || "",
      });
    }
  }
  return save(`sibian-${locale}.json`, JSON.stringify({ locale, name: "", entries }, null, 1), "application/json");
}

/** Writes the clipboard; false where the browser will not (the sheet then selects the text for the person to copy). */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function apply(ctx: Context): void {
  const model = ctx["model.hall"];
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid(
    {
      recover: model.recover,
      readSpace: model.readSpace,
      quiet: model.quiet,
      forgetCity: model.forgetCity,
      leave: model.leave,
      setSyncCity: model.setSyncCity,
      exportCity: model.exportCity,
      removeCity: model.removeCity,
      setAppEnabled: model.setAppEnabled,
      updateApp: model.updateApp,
      uninstallApp: model.uninstallApp,
    },
    "pol-hall",
  );

  // The page's languages: read again whenever the words change (a language picked, the packs arrived).
  const langs = cell(languagesNow());
  ctx.on("locale/change", () => {
    const next = languagesNow();
    if (!same(next, langs.getSnapshot())) langs.set(next);
  });

  // The browser's word on keeping this origin's data when space runs short: asked once, and again after asking it to.
  const kept = cell<Kept | null>(null);
  const readKept = async (): Promise<void> => {
    const storage = globalThis.navigator?.storage;
    let persisted: boolean | null = null;
    try {
      if (storage?.persisted) persisted = await storage.persisted();
    } catch {
      // Not readable: nothing is said.
    }
    const next = { persisted, can: !!storage?.persist };
    if (!same(next, kept.getSnapshot())) kept.set(next);
  };
  void readKept();
  const keep = async (): Promise<boolean> => {
    try {
      return (await globalThis.navigator?.storage?.persist?.()) === true;
    } finally {
      await readKept();
    }
  };

  const words = {
    os: ctx.locale.bind("os") as Say,
    kiln: ctx.locale.bind("kiln") as Say,
    "pol-services": ctx.locale.bind("pol-services") as Say,
    "pol-hall": ctx.locale.bind("pol-hall") as Say,
  };
  const face: HallFace = {
    hooks: { hall: model.sources.hall, languages: langs, kept },
    words,
    named: (r) => (r.app && r.appName ? appTitle(r.appName, r.app) : r.app) || kindOf(r.type),
    ...actions,
    exportCity: async (did) => saveBytes(cityFile(did), await actions.exportCity(did), "application/vnd.ipld.car"),
    keep,
    choose: languages.choose,
    coverage,
    exportPack,
    copy,
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "app-hall", locale: "hall", children: PLACES, inject: () => face }, HallPage),
  );
  // 设置's addresses: /settings and its sections, and 身份 at /me. A page of another plugin under /settings/ (日志 at
  // /settings/log) registers its own, longer address, which answers before this one.
  const tHall = domain("hall");
  ctx.layout.page({
    key: "app-hall",
    exact: ["/settings", ME],
    prefixes: ["/settings/"],
    title: (path) => (trimmed(path) === ME ? tHall("身份") : words.kiln("设置")),
    wide: true,
    draws: (at) => [{ key: "app-hall", sub: hallSub(at) }],
  });
}
