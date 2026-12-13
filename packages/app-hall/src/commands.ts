import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, type Infer, refused, s } from "@pol/app-kit";
import { isAcceptedDid, isHandle } from "@pol/zu";
import {
  type Hall,
  type HallCity,
  type HallData,
  type HallFiles,
  type HallPreferences,
  type HallRecovered,
  type HallSpace,
  NO_POD,
  NOT_CLOSED,
  NOT_RESIDENT_SYNC,
  OFFLINE,
  SWITCH_SYNC_FIRST,
} from "./model.ts";

export type HallAddCityInput = {
  readonly did: string;
  readonly name?: string;
  readonly handle?: string;
  readonly host?: string;
};

const preferenceFields = {
  target: s.oneOf("browser", "terminal", "headless"),
  languageUse: s.oneOf("interface", "dates", "none"),
  language: s.string(),
  effectiveLanguage: s.string(),
  languages: s.optional(s.array(s.string())),
  theme: s.string(),
  themes: s.array(s.string()),
  developerMode: s.optional(s.boolean()),
  storage: s.oneOf("unavailable", "requestable", "persistent"),
};
const preferenceSchema = s.object(preferenceFields);

export type Preferences = Infer<typeof preferenceSchema>;

export interface HallCommandOps {
  preferences?(): HallPreferences | undefined;
  snapshot(): Hall;
  ready?(): Promise<void>;
  recover(): Promise<HallRecovered>;
  readSpace(): Promise<void>;
  addCity(input: HallAddCityInput): Promise<void>;
  quiet(did: string, on: boolean): Promise<void>;
  forgetCity(did: string): Promise<{ readonly removed: boolean }>;
  leave(did: string): Promise<void>;
  setSyncCity(did: string): Promise<void>;
  exportCity(did: string): Promise<readonly Uint8Array[]>;
  removeCity(did: string): Promise<number>;
  setAppEnabled(id: string, on: boolean): Promise<void>;
  updateApp(id: string): Promise<void>;
  uninstallApp(id: string): Promise<void>;
}

interface Args {
  readonly preferences: { readonly limit?: number; readonly cursor?: string };
  readonly setLanguage: { readonly language: string };
  readonly setTheme: { readonly theme: string };
  readonly setDeveloperMode: { readonly on: boolean };
  readonly keepStorage: Readonly<Record<string, never>>;
  readonly cities: { readonly limit?: number; readonly cursor?: string };
  readonly current: { readonly limit?: number; readonly cursor?: string };
  readonly switch: { readonly city: string };
  readonly addCity: HallAddCityInput;
  readonly quiet: { readonly city: string; readonly on: boolean };
  readonly forgetCity: { readonly city: string };
  readonly leave: { readonly city: string };
  readonly removeCity: { readonly city: string };
  readonly exportCity: { readonly city: string };
  readonly recover: Readonly<Record<string, never>>;
  readonly readSpace: Readonly<Record<string, never>>;
  readonly setAppEnabled: { readonly id: string; readonly on: boolean };
  readonly updateApp: { readonly id: string };
  readonly uninstallApp: { readonly id: string };
}

interface Ret {
  readonly preferences: Preferences & { readonly nextCursor?: string };
  readonly setLanguage: Preferences;
  readonly setTheme: Preferences;
  readonly setDeveloperMode: Preferences;
  readonly keepStorage: { readonly persisted: boolean };
  readonly cities: { readonly cities: readonly HallCity[]; readonly syncCity?: string; readonly nextCursor?: string };
  readonly current: {
    readonly city: string;
    readonly host: string;
    readonly syncCity?: string;
    readonly settled: boolean;
    readonly data: HallData;
    readonly files?: HallFiles;
    readonly space?: HallSpace;
    readonly services: readonly string[];
    readonly nextCursor?: string;
  };
  readonly switch: { readonly syncCity: string };
  readonly addCity: { readonly did: string };
  readonly quiet: { readonly city: string; readonly quiet: boolean };
  readonly forgetCity: { readonly city: string; readonly removed: boolean };
  readonly leave: { readonly city: string; readonly left: boolean };
  readonly removeCity: { readonly city: string; readonly removed: number };
  readonly exportCity: { readonly city: string; readonly car: Uint8Array; readonly bytes: number };
  readonly recover: { readonly before: number; readonly after: number };
  readonly readSpace: { readonly space?: HallSpace };
  readonly setAppEnabled: { readonly id: string; readonly enabled: boolean };
  readonly updateApp: { readonly id: string; readonly updated: boolean };
  readonly uninstallApp: { readonly id: string; readonly uninstalled: boolean };
}

const MAX = Number.MAX_SAFE_INTEGER;
const B = s.boolean();
const T = s.text(128);
const CITY_REF = s.doc(T, "City DID, domain handle, or display name");
const APP_ID = s.doc(T, "Installed app ID");
const E = s.object({});
const PAGE_ARGS = s.object({
  limit: s.optional(s.doc(s.int(), "Maximum number of items to return")),
  cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
});
const CA = s.object({ city: CITY_REF });
const IA = s.object({ id: APP_ID });

const hallStandingSchema = s.oneOf("coordinator", "curator", "resident", "waiting", "visitor");
const hallCitySchema = s.object({
  did: s.string(),
  name: s.string(),
  handle: s.optional(s.string()),
  about: s.optional(s.string()),
  host: s.optional(s.string()),
  standing: s.optional(hallStandingSchema),
  own: B,
  shown: B,
  quiet: B,
  records: s.int(),
  lastCoordinator: B,
  closed: s.optional(s.int()),
  days: s.optional(s.int()),
});
const hallDataSchema = s.object({
  records: s.int(),
  mine: s.int(),
  pending: s.int(),
  refused: s.int(),
});
const hallFilesSchema = s.object({
  kept: s.int(),
  pending: s.int(),
});
const hallSpaceSchema = s.object({
  used: s.int(),
  quota: s.int(),
});

function paginate<T>(
  all: readonly T[],
  args: { readonly limit?: number; readonly cursor?: string },
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const raw = args.cursor?.trim() ?? "";
  if (args.limit === undefined && raw === "") return { items: all };
  let start = 0;
  if (raw !== "") {
    const idx = all.findIndex((item) => keyOf(item) === raw);
    if (idx >= 0) {
      start = idx + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(raw);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = args.limit !== undefined ? Math.max(1, Math.trunc(args.limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  if (start + items.length >= all.length) return { items };
  const last = items.at(-1);
  const key = last !== undefined ? keyOf(last) : "";
  const nextCursor = key !== "" && all.filter((item) => keyOf(item) === key).length === 1 ? key : String(start + items.length);
  return { items, nextCursor };
}

const joinBytes = (chunks: readonly Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
};

const tryRun = async <TRes>(fn: () => Promise<TRes>, nextStep: string, field?: string): Promise<ActionOutcome<TRes>> => {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    const base = actionErrorOf(err);
    const raw = err instanceof Error ? err.message : "";
    const code: ActionErrorCode | undefined =
      raw === OFFLINE
        ? "offline"
        : raw === NO_POD
          ? "unavailable"
          : raw === NOT_CLOSED || raw === NOT_RESIDENT_SYNC || raw === SWITCH_SYNC_FIRST
            ? "conflict"
            : undefined;
    return {
      ok: false,
      error: {
        ...base,
        ...(code ? { code, retryable: code === "offline" } : {}),
        ...(field ? { field } : {}),
        messageKey: raw && base.messageKey === "Something went wrong here." ? raw : base.messageKey,
        nextStep: base.nextStep ?? nextStep,
      },
    };
  }
};

export const settingsCommands = [
  "preferences",
  "setLanguage",
  "setTheme",
  "setDeveloperMode",
  "keepStorage",
  "current",
  "cities",
  "addCity",
  "switch",
  "quiet",
  "forgetCity",
  "setAppEnabled",
] as const satisfies readonly (keyof ReturnType<typeof hallCommands>)[];

export function hallCommands(ops: HallCommandOps) {
  const unavailable = () =>
    refused("unavailable", "This setting isn’t available on this device.", undefined, "Open Settings in the browser you want to change.");
  const readBack = async (controls: HallPreferences, saved?: (current: Preferences) => boolean): Promise<ActionOutcome<Preferences>> => {
    const data = await controls.read();
    if (saved && !saved(data))
      return refused("conflict", "The setting didn’t change.", undefined, "Run hall.preferences to check the current value.");
    return { ok: true, data };
  };
  const prep = async (): Promise<Hall> => {
    await ops.ready?.();
    return ops.snapshot();
  };
  const onCity = async <TRes>(city: string, fn: (did: string) => Promise<TRes>, step = "hall.cities"): Promise<ActionOutcome<TRes>> => {
    const { cities } = await prep();
    const q = city.trim();
    if (q === "" || q.startsWith("did:")) return tryRun(() => fn(q), step, "city");
    const low = q.toLowerCase();
    const matches = cities.filter((c) => c.handle?.toLowerCase() === low || c.name.toLowerCase() === low);
    if (!matches[0]) return refused("not_found", "City not found.", "city", "Run pol hall cities.");
    if (matches.length > 1) return refused("conflict", "More than one city matches.", "city", "Use the DID from pol hall cities.");
    const did = matches[0].did;
    return tryRun(() => fn(did), step, "city");
  };
  const onId = <TRes>(fn: () => Promise<TRes>) => tryRun(fn, "Check ID.", "id");
  return defineCommands<Args, Ret>({
    preferences: {
      doc: "Show language, theme and storage settings for this browser or terminal. Page through themes first, then languages.",
      effect: "read",
      args: PAGE_ARGS,
      ret: s.object({ ...preferenceFields, nextCursor: s.optional(s.string()) }),
      async run(args) {
        const controls = ops.preferences?.();
        if (controls) {
          if (args.limit === undefined && !args.cursor) return readBack(controls);
          const data = await controls.read();
          const choices = [
            ...data.themes.map((id) => ({ kind: "theme", id })),
            ...(data.languages ?? []).map((id) => ({ kind: "language", id })),
          ];
          const { items, nextCursor } = paginate(choices, args, ({ kind, id }) => `${kind}:${id}`);
          return {
            ok: true,
            data: {
              ...data,
              themes: items.filter(({ kind }) => kind === "theme").map(({ id }) => id),
              ...(data.languages ? { languages: items.filter(({ kind }) => kind === "language").map(({ id }) => id) } : {}),
              ...(nextCursor ? { nextCursor } : {}),
            },
          };
        }
        return {
          ok: true,
          data: {
            target: "headless",
            languageUse: "none",
            language: "",
            effectiveLanguage: "",
            theme: "",
            themes: [],
            storage: "unavailable",
          },
        };
      },
    },
    setLanguage: {
      doc: "Set the browser interface language or terminal date format on this device.",
      effect: "write",
      args: s.object({ language: s.doc(T, "Language tag, such as fr or zh-Hans, or auto to follow the device") }),
      ret: preferenceSchema,
      async run({ language }) {
        const controls = ops.preferences?.();
        if (!controls) return unavailable();
        const tag = language.trim();
        if (!(await controls.chooseLanguage(tag)))
          return refused("invalid", "Choose a supported language.", "language", "Check hall.preferences or use auto.");
        return readBack(controls, (current) => current.language === tag);
      },
    },
    setTheme: {
      doc: "Choose a theme offered by this browser or terminal.",
      effect: "write",
      args: s.object({ theme: s.doc(T, "Theme ID from hall.preferences or default to reset") }),
      ret: preferenceSchema,
      async run({ theme }) {
        const controls = ops.preferences?.();
        if (!controls) return unavailable();
        const current = await controls.read();
        const id = theme.trim();
        if (current.themes.length === 0) return unavailable();
        if (current.target === "browser" && id !== "default" && !current.developerMode) {
          return refused("forbidden", "Turn on Developer mode to choose a theme.", "theme", "Open Settings in this browser.");
        }
        const chosen = controls.chooseTheme(id);
        if (chosen === undefined) return refused("invalid", "Choose an available theme.", "theme", "Check hall.preferences for theme IDs.");
        return readBack(controls, (value) => value.theme === chosen);
      },
    },
    setDeveloperMode: {
      doc: "Show or hide experimental themes in this browser. Turning this off restores the default theme.",
      effect: "write",
      args: s.object({ on: s.doc(B, "Turn Developer mode on or off") }),
      ret: preferenceSchema,
      async run({ on }) {
        const controls = ops.preferences?.();
        if (!controls?.setDeveloperMode) return unavailable();
        controls.setDeveloperMode(on);
        return readBack(controls, (current) => current.developerMode === on);
      },
    },
    keepStorage: {
      doc: "Ask this browser to keep local data after a user action in Settings.",
      effect: "write",
      args: E,
      ret: s.object({ persisted: B }),
      async run() {
        const controls = ops.preferences?.();
        if (!controls?.keepStorage) return unavailable();
        const persisted = await controls.keepStorage();
        if (!persisted)
          return refused(
            "forbidden",
            "The browser didn’t allow this, so it may clear this data when space runs low.",
            undefined,
            "Request storage in this browser’s Data settings.",
          );
        return { ok: true, data: { persisted } };
      },
    },
    cities: {
      doc: "List known cities on this device and the active Sync city.",
      effect: "read",
      args: PAGE_ARGS,
      ret: s.object({
        cities: s.array(hallCitySchema, MAX),
        syncCity: s.optional(s.string()),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const { cities, syncCity } = await prep();
        const page = paginate(cities, args, (c) => c.did);
        return {
          ok: true as const,
          data: {
            cities: page.items,
            ...(syncCity !== undefined ? { syncCity } : {}),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    current: {
      doc: "Show the current city, Sync anchor, local record counts, storage quota, and active services.",
      effect: "read",
      args: PAGE_ARGS,
      ret: s.object({
        city: s.string(),
        host: s.string(),
        syncCity: s.optional(s.string()),
        settled: B,
        data: hallDataSchema,
        files: s.optional(hallFilesSchema),
        space: s.optional(hallSpaceSchema),
        services: s.array(s.string(), MAX),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        const { city, host, syncCity, settled, data, files, space, services } = await prep();
        const page = paginate(services, args, (svc) => svc);
        return {
          ok: true as const,
          data: {
            city,
            host,
            settled,
            data,
            services: page.items,
            ...(syncCity !== undefined ? { syncCity } : {}),
            ...(files !== undefined ? { files } : {}),
            ...(space !== undefined ? { space } : {}),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    switch: {
      doc: "Switch the active Sync city anchor by city DID, handle, or display name.",
      effect: "write",
      args: s.object({
        city: s.doc(s.string(128), "Target Sync city DID, handle, or display name (empty string clears Sync)"),
      }),
      ret: s.object({ syncCity: s.string() }),
      run: ({ city }) => onCity(city, (syncCity) => ops.setSyncCity(syncCity).then(() => ({ syncCity }))),
    },
    addCity: {
      doc: "Save a city bookmark for the signed-in account with an optional display name, handle, and host.",
      effect: "write",
      args: s.object({
        did: s.doc(T, "City DID using did:zu or did:web"),
        name: s.optional(s.doc(s.string(80), "Optional city display name")),
        handle: s.optional(s.doc(s.string(128), "Optional city domain handle")),
        host: s.optional(s.doc(s.string(256), "Optional HTTPS origin of the city host")),
      }),
      ret: s.object({ did: s.string() }),
      async run(input) {
        const did = input.did.trim();
        if (!isAcceptedDid(did)) return refused("invalid", "Invalid DID.", "did", "Use a did:zu or did:web city ID.");
        const handle = input.handle?.trim().toLowerCase();
        if (handle !== undefined && !isHandle(handle)) return refused("invalid", "Invalid city handle.", "handle", "Use a domain name.");
        const host = input.host === undefined ? undefined : URL.parse(input.host);
        if (
          host !== undefined &&
          (host?.protocol !== "https:" || host.username || host.password || host.pathname !== "/" || host.search || host.hash)
        ) {
          return refused("invalid", "Invalid city host.", "host", "Use an HTTPS origin.");
        }
        await ops.ready?.();
        return tryRun(
          async () => {
            await ops.addCity({
              did,
              ...(input.name?.trim() ? { name: input.name.trim() } : {}),
              ...(handle ? { handle } : {}),
              ...(host ? { host: host.origin } : {}),
            });
            return { did };
          },
          "Check DID.",
          "did",
        );
      },
    },
    quiet: {
      doc: "Mute or unmute notifications and activity for a city on this device.",
      effect: "write",
      args: s.object({
        city: CITY_REF,
        on: s.doc(B, "True to mute the city, false to unmute"),
      }),
      ret: s.object({ city: s.string(), quiet: B }),
      run: ({ city, on }) => onCity(city, (did) => ops.quiet(did, on).then(() => ({ city: did, quiet: on }))),
    },
    forgetCity: {
      doc: "Remove a visited city bookmark from this device without revoking residency.",
      effect: "write",
      args: CA,
      ret: s.object({ city: s.string(), removed: B }),
      run: ({ city }) => onCity(city, async (did) => ({ city: did, removed: (await ops.forgetCity(did)).removed })),
    },
    leave: {
      doc: "Leave residency in a city and switch Sync if it was the active Sync anchor.",
      effect: "write",
      confirm: true,
      args: CA,
      ret: s.object({ city: s.string(), left: B }),
      run: ({ city }) => onCity(city, (did) => ops.leave(did).then(() => ({ city: did, left: true }))),
    },
    removeCity: {
      doc: "Delete local Vault records and files for a closed city from this device.",
      effect: "write",
      confirm: true,
      args: CA,
      ret: s.object({ city: s.string(), removed: s.int() }),
      run: ({ city }) => onCity(city, async (did) => ({ city: did, removed: await ops.removeCity(did) }), "Switch Sync."),
    },
    exportCity: {
      doc: "Export all local Vault records and files for a closed city as CAR bytes.",
      effect: "read",
      args: CA,
      ret: s.object({ city: s.string(), car: s.bytes(MAX), bytes: s.int() }),
      run: ({ city }) =>
        onCity(
          city,
          async (did) => {
            const car = joinBytes(await ops.exportCity(did));
            return { city: did, car, bytes: car.byteLength };
          },
          "Close first.",
        ),
    },
    recover: {
      doc: "Recover missing records for the active identity from the Sync city host.",
      effect: "write",
      args: E,
      ret: s.object({ before: s.int(), after: s.int() }),
      run: () => tryRun(() => ops.recover(), "Reconnect."),
    },
    readSpace: {
      doc: "Refresh and return the storage quota and usage reported by the Sync city host.",
      effect: "write",
      args: E,
      ret: s.object({ space: s.optional(hallSpaceSchema) }),
      run: () =>
        tryRun(async () => {
          await ops.readSpace();
          const { space } = ops.snapshot();
          return { ...(space ? { space } : {}) };
        }, "Reconnect."),
    },
    setAppEnabled: {
      doc: "Enable or disable an installed app on this device by app ID.",
      effect: "write",
      args: s.object({
        id: APP_ID,
        on: s.doc(B, "True to enable the app, false to disable"),
      }),
      ret: s.object({ id: s.string(), enabled: B }),
      run: ({ id, on }) => onId(() => ops.setAppEnabled(id, on).then(() => ({ id, enabled: on }))),
    },
    updateApp: {
      doc: "Apply a pending update for an installed app on this device by app ID.",
      effect: "write",
      args: IA,
      ret: s.object({ id: s.string(), updated: B }),
      run: ({ id }) => onId(() => ops.updateApp(id).then(() => ({ id, updated: true }))),
    },
    uninstallApp: {
      doc: "Uninstall an app from this device by app ID.",
      effect: "write",
      confirm: true,
      args: IA,
      ret: s.object({ id: s.string(), uninstalled: B }),
      run: ({ id }) => onId(() => ops.uninstallApp(id).then(() => ({ id, uninstalled: true }))),
    },
  });
}

export type HallCommands = ReturnType<typeof hallCommands>;
