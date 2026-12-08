import { type ActionErrorCode, type ActionOutcome, actionErrorOf, defineCommands, refused, s } from "@pol/app-kit";
import {
  type Hall,
  type HallCity,
  type HallData,
  type HallFiles,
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

export interface HallCommandOps {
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
  readonly cities: Readonly<Record<string, never>>;
  readonly current: Readonly<Record<string, never>>;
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
  readonly cities: { readonly cities: readonly HallCity[]; readonly syncCity?: string };
  readonly current: {
    readonly city: string;
    readonly host: string;
    readonly syncCity?: string;
    readonly settled: boolean;
    readonly data: HallData;
    readonly files?: HallFiles;
    readonly space?: HallSpace;
    readonly services: readonly string[];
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

const B = s.boolean();
const T = s.text(128);
const CITY_REF = s.doc(T, "City DID, domain handle, or display name");
const APP_ID = s.doc(T, "Installed app ID");
const E = s.object({});
const CA = s.object({ city: CITY_REF });
const IA = s.object({ id: APP_ID });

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

export function hallCommands(ops: HallCommandOps) {
  const cityOf = (ref: string): string => {
    const q = ref.trim();
    if (!q || q.startsWith("did:")) return q;
    const low = q.toLowerCase();
    return ops.snapshot().cities.find((c) => c.handle?.toLowerCase() === low || c.name.toLowerCase() === low)?.did ?? q;
  };
  const prep = async (): Promise<Hall> => {
    await ops.ready?.();
    return ops.snapshot();
  };
  const onCity = <TRes>(city: string, fn: (did: string) => Promise<TRes>, step = "hall.cities") =>
    tryRun(
      async () => {
        await ops.ready?.();
        return fn(cityOf(city));
      },
      step,
      "city",
    );
  const onId = <TRes>(fn: () => Promise<TRes>) => tryRun(fn, "Check ID.", "id");
  return defineCommands<Args, Ret>({
    cities: {
      doc: "List known cities on this device and the active Sync city.",
      effect: "read",
      args: E,
      async run() {
        const { cities, syncCity } = await prep();
        return { ok: true as const, data: { cities, ...(syncCity !== undefined ? { syncCity } : {}) } };
      },
    },
    current: {
      doc: "Show the current city, Sync anchor, local record counts, storage quota, and active services.",
      effect: "read",
      args: E,
      async run() {
        const { city, host, syncCity, settled, data, files, space, services } = await prep();
        return {
          ok: true as const,
          data: {
            city,
            host,
            settled,
            data,
            services,
            ...(syncCity !== undefined ? { syncCity } : {}),
            ...(files !== undefined ? { files } : {}),
            ...(space !== undefined ? { space } : {}),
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
      run: ({ city }) => onCity(city, (syncCity) => ops.setSyncCity(syncCity).then(() => ({ syncCity }))),
    },
    addCity: {
      doc: "Add a city DID to this device with an optional display name, handle, and host URL.",
      effect: "write",
      args: s.object({
        did: s.doc(T, "City DID starting with did:"),
        name: s.optional(s.doc(s.string(80), "Optional city display name")),
        handle: s.optional(s.doc(s.string(128), "Optional city domain handle")),
        host: s.optional(s.doc(s.string(256), "Optional city host URL")),
      }),
      async run(input) {
        const did = input.did.trim();
        if (!did.startsWith("did:")) return refused("invalid", "Invalid DID.", "did", "Pass did:.");
        return tryRun(() => ops.addCity({ ...input, did }).then(() => ({ did })), "Check DID.", "did");
      },
    },
    quiet: {
      doc: "Mute or unmute notifications and activity for a city on this device.",
      effect: "write",
      args: s.object({
        city: CITY_REF,
        on: s.doc(B, "True to mute the city, false to unmute"),
      }),
      run: ({ city, on }) => onCity(city, (did) => ops.quiet(did, on).then(() => ({ city: did, quiet: on }))),
    },
    forgetCity: {
      doc: "Remove a visited city bookmark from this device without revoking residency.",
      effect: "write",
      args: CA,
      run: ({ city }) => onCity(city, async (did) => ({ city: did, removed: (await ops.forgetCity(did)).removed })),
    },
    leave: {
      doc: "Leave residency in a city and switch Sync if it was the active Sync anchor.",
      effect: "write",
      confirm: true,
      args: CA,
      run: ({ city }) => onCity(city, (did) => ops.leave(did).then(() => ({ city: did, left: true }))),
    },
    removeCity: {
      doc: "Delete local Vault records and files for a closed city from this device.",
      effect: "write",
      confirm: true,
      args: CA,
      run: ({ city }) => onCity(city, async (did) => ({ city: did, removed: await ops.removeCity(did) }), "Switch Sync."),
    },
    exportCity: {
      doc: "Export all local Vault records and files for a closed city as CAR bytes.",
      effect: "read",
      args: CA,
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
      run: () => tryRun(() => ops.recover(), "Reconnect."),
    },
    readSpace: {
      doc: "Refresh and return the storage quota and usage reported by the Sync city host.",
      effect: "write",
      args: E,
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
      run: ({ id, on }) => onId(() => ops.setAppEnabled(id, on).then(() => ({ id, enabled: on }))),
    },
    updateApp: {
      doc: "Apply a pending update for an installed app on this device by app ID.",
      effect: "write",
      args: IA,
      run: ({ id }) => onId(() => ops.updateApp(id).then(() => ({ id, updated: true }))),
    },
    uninstallApp: {
      doc: "Uninstall an app from this device by app ID.",
      effect: "write",
      confirm: true,
      args: IA,
      run: ({ id }) => onId(() => ops.uninstallApp(id).then(() => ({ id, uninstalled: true }))),
    },
  });
}

export type HallCommands = ReturnType<typeof hallCommands>;
