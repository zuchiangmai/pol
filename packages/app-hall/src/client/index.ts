import { type ActionOutcome, sameData } from "@pol/app-kit";
import { cell } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import * as languages from "@pol/locale/languages";
import { kindOf } from "@pol/locale/perm";
import { appTitle, domain } from "@pol/locale/words";
import { bindCommands, fmt } from "@pol/ui/helpers";
import type { PanelInfo } from "@pol/ui-layout";
import type { ThemeService } from "@pol/ui-theme";
import type { Context } from "cordis";
import type { Dump, HallFace, Kept, LangRow, Languages, Say, Themes } from "./kit.ts";
import { HallPage } from "./page.tsx";

export const inject = ["slots", "locale", "layout", "model.hall"];

const ME = "/me";

const trimmed = (path: string): string => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

function hallSub(at: PanelInfo): string {
  if (trimmed(at.path) === ME) return "me";
  const [first = "", ...rest] = at.rest.split("/");
  return first === "hall" ? decodedRest(rest.join("/")) : "";
}

const PLACES = { "hall.section": { kind: "list", scope: "root" } } as const;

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

const framed = (): boolean => {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
};

function download(name: string, blob: Blob): boolean {
  if (framed()) return false;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return true;
}

const save = (name: string, text: string, type: string): Dump | undefined =>
  download(name, new Blob([text], { type })) ? undefined : { name, text };

const cityFile = (did: string): string => `pol-${did.slice(-8)}-${new Date().toISOString().slice(0, 10)}.car`;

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

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const unwrap = async <T>(call: Promise<ActionOutcome<T>>): Promise<T> => {
  const res = await call;
  if (!res.ok) throw new Error(res.error.messageKey);
  return res.data;
};
const drop = (call: Promise<ActionOutcome<unknown>>): Promise<void> => unwrap(call).then(() => undefined);

export function apply(ctx: Context): void {
  const model = ctx["model.hall"];
  const cmds = bindCommands(model.commands, "pol-hall");

  const langs = cell(languagesNow());
  ctx.on("locale/change", () => {
    const next = languagesNow();
    if (!sameData(next, langs.getSnapshot())) langs.set(next);
  });

  const themes = cell<Themes>({ list: [], chosen: "", devMode: false });
  ctx.inject(["theme"], (inner) => {
    const service: ThemeService = inner.theme;
    const read = (): void => {
      const next: Themes = {
        list: service.themes().map((one) => ({ id: one.id, title: one.title(), ...(one.sketch ? { sketch: one.sketch } : {}) })),
        chosen: service.chosen(),
        devMode: service.developerMode(),
      };
      if (!sameData(next, themes.getSnapshot())) themes.set(next);
    };
    read();
    inner.on("theme/themes", read);
    inner.on("theme/chosen", read);
    inner.on("theme/dev-mode", read);
    inner.on("locale/change", read);
    inner.effect(() => () => themes.set({ list: [], chosen: "", devMode: false }), "app-hall.themes");
  });

  const kept = cell<Kept | null>(null);
  const readKept = async (): Promise<void> => {
    const storage = globalThis.navigator?.storage;
    let persisted: boolean | null = null;
    try {
      if (storage?.persisted) persisted = await storage.persisted();
    } catch {}
    const next = { persisted, can: !!storage?.persist };
    if (!sameData(next, kept.getSnapshot())) kept.set(next);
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
    hooks: { hall: model.sources.hall, languages: langs, kept, themes },
    words,
    named: (r) => (r.app && r.appName ? appTitle(r.appName, r.app) : r.app) || kindOf(r.type),
    recover: () => unwrap(cmds.recover()),
    readSpace: () => drop(cmds.readSpace()),
    quiet: (city, on) => drop(cmds.quiet({ city, on })),
    forgetCity: async (city) => (await unwrap(cmds.forgetCity({ city }))).removed,
    leave: (city) => drop(cmds.leave({ city })),
    setSyncCity: (city) => drop(cmds.switch({ city })),
    exportCity: async (city) =>
      download(cityFile(city), new Blob([(await unwrap(cmds.exportCity({ city }))).car.slice()], { type: "application/vnd.ipld.car" })),
    removeCity: async (city) => (await unwrap(cmds.removeCity({ city }))).removed,
    setAppEnabled: (id, on) => drop(cmds.setAppEnabled({ id, on })),
    updateApp: (id) => drop(cmds.updateApp({ id })),
    uninstallApp: (id) => drop(cmds.uninstallApp({ id })),
    keep,
    choose: languages.choose,
    chooseTheme: (id) => void (ctx.get("theme") as ThemeService | undefined)?.choose(id),
    setDeveloperMode: (on) => void (ctx.get("theme") as ThemeService | undefined)?.setDeveloperMode(on),
    coverage,
    exportPack,
    copy,
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "app-hall", locale: "hall", children: PLACES, inject: () => face }, HallPage),
  );
  const tHall = domain("hall");
  ctx.layout.page({
    key: "app-hall",
    exact: ["/settings", ME],
    prefixes: ["/settings/"],
    title: (path) => (trimmed(path) === ME ? tHall("Identity") : words.kiln("Settings")),
    wide: true,
    draws: (at) => [{ key: "app-hall", sub: hallSub(at) }],
  });
}
