import { type ActionError, type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, type Schema, s } from "@pol/app-kit";
import type { AppStatus } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { type Cities, type Device, type Market, POL } from "./model.ts";

export interface WorkshopCommandOps {
  cities(): Cities;
  market(): Market;
  device(): Device;
  open(): Promise<void>;
  visit(city: string): Promise<void>;
  install(id: string): Promise<string | undefined>;
  uninstall(id: string): Promise<string | undefined>;
  setEnabled(id: string, on: boolean): Promise<string | undefined>;
  update(id: string): Promise<string | undefined>;
  setDefault(id: string, on: boolean): Promise<void>;
  setDesk(id: string, on: boolean): Promise<void>;
  setDown(id: string, on: boolean): Promise<void>;
}

interface ListingItem {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly version: string;
  readonly category: string;
  readonly publisher: string;
  readonly byDefault: boolean;
  readonly desk: boolean;
  readonly installed: boolean;
  readonly down?: boolean;
}

interface InstalledItem {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly publisher: string;
  readonly city: string;
  readonly enabled: boolean;
  readonly byDefault: boolean;
  readonly error?: string;
  readonly waitingVersion?: string;
}

interface Args {
  readonly list: { readonly search?: string; readonly category?: string; readonly includeDown?: boolean };
  readonly installed: { readonly enabledOnly?: boolean };
  readonly visit: { readonly city: string };
  readonly install: { readonly app: string };
  readonly enable: { readonly app: string };
  readonly disable: { readonly app: string };
  readonly remove: { readonly app: string };
  readonly update: { readonly app: string };
  readonly setDefault: { readonly app: string; readonly on: boolean };
  readonly setDesk: { readonly app: string; readonly on: boolean };
  readonly setDown: { readonly app: string; readonly on: boolean };
}

interface Ret {
  readonly list: { readonly city: string; readonly read: boolean; readonly apps: readonly ListingItem[] };
  readonly installed: { readonly apps: readonly InstalledItem[]; readonly services: readonly string[] };
  readonly visit: { readonly city: string };
  readonly install: { readonly id: string; readonly name: string; readonly installed: boolean };
  readonly enable: { readonly id: string; readonly enabled: boolean };
  readonly disable: { readonly id: string; readonly enabled: boolean };
  readonly remove: { readonly id: string; readonly removed: boolean };
  readonly update: { readonly id: string; readonly updated: boolean };
  readonly setDefault: { readonly id: string; readonly on: boolean };
  readonly setDesk: { readonly id: string; readonly on: boolean };
  readonly setDown: { readonly id: string; readonly on: boolean };
}

const B = s.boolean();
const T = s.text(128);
const AA = s.object({ app: T });
const TA = s.object({ app: T, on: B });

const r = <A extends Record<string, unknown>, R>(doc: string, args: Schema<A>, run: (a: A) => Promise<ActionOutcome<R>>) => ({
  doc,
  effect: "read" as const,
  args,
  run,
});
const w = <A extends Record<string, unknown>, R>(
  doc: string,
  args: Schema<A>,
  run: (a: A) => Promise<ActionOutcome<R>>,
  confirm?: true,
) => ({ doc, effect: "write" as const, args, run, ...(confirm ? { confirm } : {}) });

const findBy = <TItem extends { readonly id: string; readonly name: string; readonly publisher: string }>(
  ref: string,
  all: readonly TItem[],
  unique = false,
): TItem | undefined => {
  const q = ref.trim();
  if (!q) return undefined;
  const low = q.toLowerCase();
  const named = all.filter((x) => x.name.toLowerCase() === low);
  return all.find((x) => x.id === q) ?? named.find((x) => x.publisher === POL) ?? (unique && named.length !== 1 ? undefined : named[0]);
};

const bad = (code: ActionErrorCode, messageKey: string, nextStep: string, field = "app"): Readonly<{ ok: false; error: ActionError }> => ({
  ok: false,
  error: { code, retryable: false, field, messageKey, nextStep },
});

const tryRun = async <TRes>(fn: () => Promise<ActionOutcome<TRes>>, nextStep: string, field = "app"): Promise<ActionOutcome<TRes>> => {
  try {
    return await fn();
  } catch (err) {
    const base = actionErrorOf(err);
    const raw = err instanceof Error ? err.message : "";
    return {
      ok: false,
      error: {
        ...base,
        field,
        messageKey: raw && base.messageKey === "Something went wrong here." ? raw : base.messageKey,
        nextStep: base.nextStep ?? nextStep,
      },
    };
  }
};

export function workshopCommands(ops: WorkshopCommandOps) {
  const step = "Run workshop.installed.";
  const onInst = <TRes>(
    app: string,
    act: (id: string) => Promise<string | undefined>,
    ok: (id: string) => TRes,
  ): Promise<ActionOutcome<TRes>> =>
    tryRun(async () => {
      const apps = ops.device().apps;
      const found = findBy(app, apps);
      if (!found && apps.length > 0) return bad("not_found", "App is not installed.", step);
      const id = found?.id ?? app.trim();
      const err = await act(id);
      return err ? bad("unavailable", err, step) : { ok: true, data: ok(id) };
    }, step);

  const toggle = (app: string, on: boolean, act: (id: string, on: boolean) => Promise<void>) =>
    tryRun(async () => {
      const m = ops.market();
      const id = findBy(app, [...m.listings, ...m.down], true)?.id ?? app.trim();
      await act(id, on);
      return { ok: true, data: { id, on } };
    }, "Check role.");

  return defineCommands<Args, Ret>({
    list: r(
      "List apps.",
      s.object({ search: s.optional(s.string(128)), category: s.optional(s.string(64)), includeDown: s.optional(B) }),
      async ({ search, category, includeDown }) => {
        const m = ops.market();
        const ids = new Set(ops.device().apps.map((a) => a.id));
        const ser = ({ id, name, title, summary, version, category: cat, publisher }: Listing, down?: boolean): ListingItem => ({
          id,
          name,
          title,
          summary,
          version,
          category: cat,
          publisher,
          byDefault: m.defaults.has(id),
          desk: m.desk.has(id),
          installed: ids.has(id),
          ...(down ? { down: true } : {}),
        });
        let rows = [...m.listings.map((l) => ser(l)), ...(includeDown ? m.down.map((l) => ser(l, true)) : [])];
        const cat = category?.trim().toLowerCase();
        if (cat) rows = rows.filter((r) => r.category.toLowerCase() === cat);
        const q = search?.trim().toLowerCase();
        if (q) rows = rows.filter((r) => `${r.name} ${r.title} ${r.summary}`.toLowerCase().includes(q));
        return { ok: true, data: { city: m.city || ops.cities().shown, read: m.read, apps: rows } };
      },
    ),
    installed: r("Installed apps.", s.object({ enabledOnly: s.optional(B) }), async ({ enabledOnly }) => {
      const d = ops.device();
      const apps = (enabledOnly ? d.apps.filter((a) => a.enabled) : d.apps).map(
        ({ id, name, title, version, publisher, city, enabled, byDefault, error, waiting }: AppStatus): InstalledItem => ({
          id,
          name,
          title,
          version,
          publisher,
          city,
          enabled,
          byDefault,
          ...(error !== undefined ? { error } : {}),
          ...(waiting !== undefined ? { waitingVersion: waiting.version } : {}),
        }),
      );
      return { ok: true, data: { apps, services: [...d.services].sort() } };
    }),
    visit: w("Switch city.", s.object({ city: T }), ({ city }) =>
      tryRun(
        async () => {
          const target = city.trim();
          await ops.visit(target);
          return { ok: true, data: { city: target } };
        },
        "Pass city DID.",
        "city",
      ),
    ),
    install: w("Install app.", AA, ({ app }) =>
      tryRun(async () => {
        if (!ops.market().read) await ops.open();
        const target = findBy(app, ops.market().listings, true);
        if (!target) return bad("not_found", "This app isn’t in the Workshop.", "Run workshop.list.");
        const err = await ops.install(target.id);
        return err ? bad("unavailable", err, step) : { ok: true, data: { id: target.id, name: target.name, installed: true } };
      }, "Run workshop.list."),
    ),
    enable: w("Enable app.", AA, ({ app }) =>
      onInst(
        app,
        (id) => ops.setEnabled(id, true),
        (id) => ({ id, enabled: true }),
      ),
    ),
    disable: w("Disable app.", AA, ({ app }) =>
      onInst(
        app,
        (id) => ops.setEnabled(id, false),
        (id) => ({ id, enabled: false }),
      ),
    ),
    remove: w("Uninstall app.", AA, ({ app }) => onInst(app, ops.uninstall, (id) => ({ id, removed: true })), true),
    update: w("Update app.", AA, ({ app }) => onInst(app, ops.update, (id) => ({ id, updated: true }))),
    setDefault: w("Toggle default.", TA, ({ app, on }) => toggle(app, on, ops.setDefault)),
    setDesk: w("Toggle home.", TA, ({ app, on }) => toggle(app, on, ops.setDesk)),
    setDown: w("Unpublish app.", TA, ({ app, on }) => toggle(app, on, ops.setDown), true),
  });
}

export type WorkshopCommands = ReturnType<typeof workshopCommands>;
