import { type ActionOutcome, defineCommands, refused, s } from "@pol/app-kit";
import type { AppStatus } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { type Cities, type Device, type Market, POL } from "./model.ts";

export interface WorkshopCommandOps {
  cities(): Cities;
  market(): Market;
  device(): Device;
  open(): Promise<void>;
  visit(city: string): Promise<void>;
  install(id: string, filesOnly?: boolean): Promise<string | undefined>;
  uninstall(id: string): Promise<string | undefined>;
  setEnabled(id: string, on: boolean): Promise<string | undefined>;
  update(id: string): Promise<string | undefined>;
  setDefault(id: string, on: boolean): Promise<void>;
  setDesk(id: string, on: boolean): Promise<void>;
  setDown(id: string, on: boolean): Promise<void>;
}

const serListing = (
  m: Market,
  ids: ReadonlySet<string>,
  { id, name, title, summary, version, category, publisher }: Listing,
  down?: boolean,
) => ({
  id,
  name,
  title,
  summary,
  version,
  category,
  publisher,
  byDefault: m.defaults.has(id),
  desk: m.desk.has(id),
  installed: ids.has(id),
  ...(down ? { down: true } : {}),
});

const serInstalled = ({ id, name, title, version, publisher, city, enabled, byDefault, error, waiting, downloadable }: AppStatus) => ({
  id,
  name,
  title,
  version,
  publisher,
  city,
  enabled,
  byDefault,
  ...(downloadable ? { downloadable } : {}),
  ...(error !== undefined ? { error } : {}),
  ...(waiting !== undefined ? { waitingVersion: waiting.version } : {}),
});

interface Args {
  readonly list: {
    readonly search?: string;
    readonly category?: string;
    readonly includeDown?: boolean;
    readonly limit?: number;
    readonly cursor?: string;
  };
  readonly installed: { readonly enabledOnly?: boolean; readonly limit?: number; readonly cursor?: string };
  readonly visit: { readonly city: string };
  readonly install: { readonly app: string; readonly filesOnly?: boolean };
  readonly enable: { readonly app: string };
  readonly disable: { readonly app: string };
  readonly remove: { readonly app: string };
  readonly update: { readonly app: string };
  readonly setDefault: { readonly app: string; readonly on: boolean };
  readonly setDesk: { readonly app: string; readonly on: boolean };
  readonly setDown: { readonly app: string; readonly on: boolean };
}

interface Ret {
  readonly list: {
    readonly city: string;
    readonly read: boolean;
    readonly apps: readonly ReturnType<typeof serListing>[];
    readonly nextCursor?: string;
  };
  readonly installed: {
    readonly apps: readonly ReturnType<typeof serInstalled>[];
    readonly services: readonly string[];
    readonly nextCursor?: string;
  };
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

const MAX = Number.MAX_SAFE_INTEGER;
const B = s.boolean();
const T = s.text(128);
const CATALOG_APP = s.doc(T, "Workshop app ID or short name");
const INSTALLED_APP = s.doc(T, "Installed app ID or short name");
const AA = s.object({
  app: CATALOG_APP,
  filesOnly: s.optional(s.doc(B, "Download the installed app for offline use without changing its settings.")),
});
const IA = s.object({ app: INSTALLED_APP });
const TA = s.object({
  app: CATALOG_APP,
  on: s.doc(B, "True to set the city catalog flag, false to clear it"),
});
const TOGGLE_RET = s.object({ id: s.string(), on: B });
const ENABLED_RET = s.object({ id: s.string(), enabled: B });

const listingOutSchema = s.object({
  id: s.string(),
  name: s.string(),
  title: s.string(),
  summary: s.string(),
  version: s.string(),
  category: s.string(),
  publisher: s.string(),
  byDefault: B,
  desk: B,
  installed: B,
  down: s.optional(B),
});

const installedOutSchema = s.object({
  id: s.string(),
  name: s.string(),
  title: s.string(),
  version: s.string(),
  publisher: s.string(),
  city: s.string(),
  enabled: B,
  byDefault: B,
  downloadable: s.optional(B),
  error: s.optional(s.string(MAX)),
  waitingVersion: s.optional(s.string()),
});

function paginateApps<T extends { readonly id: string }>(
  all: readonly T[],
  args: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
): { readonly apps: readonly T[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { apps: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => item.id === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const apps = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + apps.length >= all.length) return { apps };
  const last = apps.at(-1)?.id ?? "";
  const nextCursor = last !== "" && all.filter((item) => item.id === last).length === 1 ? last : String(start + apps.length);
  return { apps, nextCursor };
}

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

export const settingsCommands = ["installed", "enable", "disable", "setDefault", "setDesk"] as const satisfies readonly (keyof ReturnType<
  typeof workshopCommands
>)[];

export function workshopCommands(ops: WorkshopCommandOps) {
  const step = "workshop.installed";
  const onInst = async <TRes>(
    app: string,
    act: (id: string) => Promise<string | undefined>,
    ok: (id: string) => TRes,
  ): Promise<ActionOutcome<TRes>> => {
    if (!ops.market().read || ops.market().loading) await ops.open();
    const found = findBy(app, ops.device().apps);
    if (!found) return refused("not_found", "Not installed.", "app", step);
    const err = await act(found.id);
    return err ? refused("unavailable", err, "app", step) : { ok: true, data: ok(found.id) };
  };

  const toggle = async (app: string, on: boolean, act: (id: string, on: boolean) => Promise<void>) => {
    if (!ops.market().read) await ops.open();
    const m = ops.market();
    const id = findBy(app, [...m.listings, ...m.down], true)?.id ?? app.trim();
    await act(id, on);
    return { ok: true as const, data: { id, on } };
  };

  return defineCommands<Args, Ret>(
    {
      list: {
        doc: "List apps available in the current city Workshop catalog, with optional search and category filters.",
        effect: "read",
        args: s.object({
          search: s.optional(s.doc(s.string(128), "Optional keyword filter matching app name, title, or summary")),
          category: s.optional(s.doc(s.string(64), "Optional category filter")),
          includeDown: s.optional(s.doc(B, "Include listings taken down by city coordinators")),
          limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
          cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
        }),
        ret: s.object({
          city: s.string(),
          read: B,
          apps: s.array(listingOutSchema, MAX),
          nextCursor: s.optional(s.string()),
        }),
        async run({ search, category, includeDown, limit, cursor }) {
          if (!ops.market().read) await ops.open();
          const m = ops.market();
          const ids = new Set(ops.device().apps.map((a) => a.id));
          let rows = [
            ...m.listings.map((l) => serListing(m, ids, l)),
            ...(includeDown ? m.down.map((l) => serListing(m, ids, l, true)) : []),
          ];
          const cat = category?.trim().toLowerCase();
          if (cat) rows = rows.filter((x) => x.category.toLowerCase() === cat);
          const q = search?.trim().toLowerCase();
          if (q) rows = rows.filter((x) => `${x.name} ${x.title} ${x.summary}`.toLowerCase().includes(q));
          const page = paginateApps(rows, { limit, cursor });
          return {
            ok: true,
            data: {
              city: m.city || ops.cities().shown,
              read: m.read,
              apps: page.apps,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        },
      },
      installed: {
        doc: "List Workshop apps installed on this device along with active host services.",
        effect: "read",
        args: s.object({
          enabledOnly: s.optional(s.doc(B, "Return only currently enabled apps")),
          limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
          cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
        }),
        ret: s.object({
          apps: s.array(installedOutSchema, MAX),
          services: s.array(s.string(), MAX),
          nextCursor: s.optional(s.string()),
        }),
        async run({ enabledOnly, limit, cursor }) {
          if (!ops.market().read) await ops.open();
          const d = ops.device();
          const allApps = (enabledOnly ? d.apps.filter((a) => a.enabled) : d.apps).map(serInstalled);
          const allServices = [...d.services].sort();
          const raw = cursor?.trim() ?? "";
          if (limit === undefined && raw === "") {
            return { ok: true, data: { apps: allApps, services: allServices } };
          }
          const maxLen = Math.max(allApps.length, allServices.length);
          let start = 0;
          if (raw !== "") {
            const idx = allApps.findIndex((a) => a.id === raw);
            if (idx >= 0) {
              start = idx + 1;
            } else {
              const m = /^(?:offset:)?(\d+)$/.exec(raw);
              start = m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
            }
          }
          const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
          const end = cap !== undefined ? start + cap : undefined;
          const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
          return {
            ok: true,
            data: {
              apps: allApps.slice(start, end),
              services: allServices.slice(start, end),
              ...(nextCursor !== undefined ? { nextCursor } : {}),
            },
          };
        },
      },
      visit: {
        doc: "Switch the Workshop catalog view to browse another city by DID.",
        effect: "write",
        args: s.object({
          city: s.doc(T, "Target city DID to browse"),
        }),
        ret: s.object({ city: s.string() }),
        nextStep: "Pass DID.",
        async run({ city }) {
          const target = city.trim();
          await ops.visit(target);
          return { ok: true as const, data: { city: target } };
        },
      },
      install: {
        doc: "Install an app from the current city Workshop catalog onto this device.",
        effect: "write",
        args: AA,
        ret: s.object({ id: s.string(), name: s.string(), installed: B }),
        nextStep: "workshop.list",
        async run({ app, filesOnly }) {
          let target: AppStatus | Listing | undefined;
          if (filesOnly) {
            target = findBy(app, ops.device().apps, true);
            if (!target) return refused("not_found", "Not installed.", "app", step);
            if (!target.downloadable) return refused("unavailable", "App files are unavailable on this device.", "app", step);
          } else {
            if (!ops.market().read || ops.market().loading) await ops.open();
            target = findBy(app, ops.market().listings, true);
            if (!target) {
              await ops.open();
              target = findBy(app, ops.market().listings, true);
            }
            if (!target) return refused("not_found", "This app isn’t in the Workshop.", "app", "workshop.list");
          }
          const err = await ops.install(target.id, filesOnly);
          return err
            ? refused("unavailable", err, "app", step)
            : { ok: true as const, data: { id: target.id, name: target.name, installed: true } };
        },
      },
      enable: {
        doc: "Enable a disabled app that is already installed on this device.",
        effect: "write",
        args: IA,
        ret: ENABLED_RET,
        run: ({ app }) =>
          onInst(
            app,
            (id) => ops.setEnabled(id, true),
            (id) => ({ id, enabled: true }),
          ),
      },
      disable: {
        doc: "Disable an installed app on this device without removing its local data.",
        effect: "write",
        args: IA,
        ret: ENABLED_RET,
        run: ({ app }) =>
          onInst(
            app,
            (id) => ops.setEnabled(id, false),
            (id) => ({ id, enabled: false }),
          ),
      },
      remove: {
        doc: "Uninstall an app from this device by app ID or short name.",
        effect: "write",
        confirm: true,
        args: IA,
        ret: s.object({ id: s.string(), removed: B }),
        run: ({ app }) => onInst(app, ops.uninstall, (id) => ({ id, removed: true })),
      },
      update: {
        doc: "Update an installed app on this device to the latest approved Workshop release.",
        effect: "write",
        args: IA,
        ret: s.object({ id: s.string(), updated: B }),
        run: ({ app }) => onInst(app, ops.update, (id) => ({ id, updated: true })),
      },
      setDefault: {
        doc: "Add or remove a Workshop app from the city default auto-installed app set (coordinator only).",
        effect: "write",
        args: TA,
        ret: TOGGLE_RET,
        nextStep: "Check role.",
        run: ({ app, on }) => toggle(app, on, ops.setDefault),
      },
      setDesk: {
        doc: "Pin or unpin a Workshop app on the city home desk for residents (coordinator only).",
        effect: "write",
        args: TA,
        ret: TOGGLE_RET,
        nextStep: "Check role.",
        run: ({ app, on }) => toggle(app, on, ops.setDesk),
      },
      setDown: {
        doc: "Take down a Workshop app listing from the city catalog or restore it (coordinator only).",
        effect: "write",
        confirm: true,
        args: TA,
        ret: TOGGLE_RET,
        nextStep: "Check role.",
        run: ({ app, on }) => toggle(app, on, ops.setDown),
      },
    },
    { nextStep: step },
  );
}

export type WorkshopCommands = ReturnType<typeof workshopCommands>;
