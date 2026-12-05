/**
 * What the person chose for one app, as it follows them to their other devices (roster.ts, zumind 0163). An app
 * that is here because the city sets it as a default, and that the person never touched, has none.
 */
export interface Choice {
  /** When the person chose, by the clock of the device they chose on. */
  readonly at: number;
  /** Installed, or taken off. */
  readonly on: boolean;
  /** False: installed and turned off. */
  readonly enabled?: boolean;
  /** The city whose workshop it came from. */
  readonly city?: string;
  /** The listing agreed to; absent: the listing as it is next seen, with what it asks for (carry). */
  readonly listing?: string;
  /** What the person agreed to, with `listing`. */
  readonly grants?: Readonly<Record<string, unknown>>;
  readonly services?: readonly string[];
}

/** Whether choice `a` stands over `b` for the same app: the later one; of two made in the same millisecond, always the same one. */
export function later(a: Choice, b: Choice): boolean {
  return a.at !== b.at ? a.at > b.at : JSON.stringify(a) > JSON.stringify(b);
}

/** For each app the later of the two choices: the same whichever side is given first, and however often. */
export function mergeChoices(a: Readonly<Record<string, Choice>>, b: Readonly<Record<string, Choice>>): Record<string, Choice> {
  const out: Record<string, Choice> = { ...a };
  for (const [id, choice] of Object.entries(b)) {
    const held = out[id];
    if (!held || later(choice, held)) out[id] = choice;
  }
  return out;
}

/**
 * How the person arranged the desktop of one city's page: the apps' IDs in the order their tiles stand, with when it
 * was last chosen (zumind 0172). It follows them to their other devices beside their choices (roster.ts); the later
 * arrangement stands as a whole. It may name apps this device does not have yet: they take their place when they come.
 */
export interface Arranged {
  readonly at: number;
  readonly order: readonly string[];
  /** The home's pages and the widgets on each; absent until the person edited the home: the home's own. */
  readonly home?: HomeLayout;
}

/** The home's pages as the person arranged them, in order: each page's ID and its widgets' IDs, in the order they stand. */
export interface HomeLayout {
  readonly pages: readonly HomePage[];
}

/**
 * One page of the home: which page it is (as the home names its pages), its widgets' IDs in order, and the size the
 * person chose for a widget, by its ID; one with none stands at its own. `choices` keeps what the person chose a
 * widget shows, by its ID, as iPhone's Edit Widget does (a topic, a Season); one with none shows what its app shows
 * first. A page the person hid (`hidden`) keeps its place and its widgets but is not shown until they show it again,
 * as an iPhone's hidden Home Screen page is.
 */
export interface HomePage {
  readonly id: string;
  readonly widgets: readonly string[];
  readonly sizes?: Readonly<Record<string, string>>;
  readonly choices?: Readonly<Record<string, string>>;
  readonly hidden?: true;
}

/** Whether arrangement `a` stands over `b`: the later one; of two made in the same millisecond, always the same one. */
export function laterArranged(a: Arranged, b: Arranged): boolean {
  if (a.at !== b.at) return a.at > b.at;
  const [ao, bo] = [JSON.stringify(a.order), JSON.stringify(b.order)];
  return ao !== bo ? ao > bo : JSON.stringify(a.home ?? null) > JSON.stringify(b.home ?? null);
}

/**
 * The apps in the order `order` names, the ones it does not name after them in the order they stood: a stable sort,
 * so an arrangement that names every app, or none of them, moves nothing it need not.
 */
export function inOrder<T extends { readonly id: string }>(apps: readonly T[], order: readonly string[]): T[] {
  const place = new Map(order.map((id, i) => [id, i]));
  const at = (app: T): number => place.get(app.id) ?? order.length;
  return apps
    .map((app, i) => ({ app, i }))
    .sort((a, b) => at(a.app) - at(b.app) || a.i - b.i)
    .map(({ app }) => app);
}

/**
 * The order to keep after a choice made here: the apps as they stand on this device, and, where they stood before, the
 * apps the last arrangement named that are not here yet (chosen on another device, waiting for their listing), so
 * that this device does not take their places from them. One the person took off (`gone`) is left out.
 */
export function keepOrder(here: readonly string[], before: readonly string[], gone: (id: string) => boolean): string[] {
  const out = [...here];
  const has = new Set(here);
  let after = -1;
  for (const id of before) {
    const i = out.indexOf(id);
    if (i >= 0) {
      after = i;
      continue;
    }
    if (has.has(id) || gone(id)) continue;
    out.splice(after + 1, 0, id);
    has.add(id);
    after += 1;
  }
  return out;
}

/** An arrangement as the roster kept it, or as a sealed version says it; undefined when it is not one. */
export function arrangedOf(v: unknown): Arranged | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const { at: raw, order } = v as { at?: unknown; order?: unknown };
  const at = typeof raw === "bigint" ? Number(raw) : raw;
  if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0) return undefined;
  if (!Array.isArray(order) || !order.every((id) => typeof id === "string")) return undefined;
  const home = homeOf((v as { home?: unknown }).home);
  return { at, order: [...(order as string[])], ...(home ? { home } : {}) };
}

const isIds = (v: unknown): v is readonly string[] => Array.isArray(v) && v.every((id) => typeof id === "string");

function wordsOf(v: unknown): Record<string, string> | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  return Object.keys(out).length > 0 ? out : undefined;
}

function homeOf(v: unknown): HomeLayout | undefined {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const { pages } = v as { pages?: unknown };
  if (!Array.isArray(pages)) return undefined;
  return {
    pages: pages.flatMap((page: unknown): HomePage[] => {
      if (page === null || typeof page !== "object") return [];
      const { id, widgets, sizes, choices, hidden } = page as {
        id?: unknown;
        widgets?: unknown;
        sizes?: unknown;
        choices?: unknown;
        hidden?: unknown;
      };
      if (typeof id !== "string" || !isIds(widgets)) return [];
      const sized = wordsOf(sizes);
      const chosen = wordsOf(choices);
      return [
        {
          id,
          widgets: [...widgets],
          ...(sized ? { sizes: sized } : {}),
          ...(chosen ? { choices: chosen } : {}),
          ...(hidden === true ? { hidden } : {}),
        },
      ];
    }),
  };
}
