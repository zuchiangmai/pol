import {
  applySettings,
  nextStamp,
  readSyncState,
  type Settings,
  type SettingsApplied,
  type Stamp,
  type StoppedSetting,
  type SyncState,
} from "./lib/health/db/sync.ts";
import type { ProfileStore } from "./profile.ts";

interface Scratch {
  get(k: string): Promise<unknown>;
  set(k: string, v: unknown): Promise<unknown>;
}
interface Box {
  seal(v: unknown): Promise<unknown>;
  open(b: unknown): Promise<unknown>;
}

export interface SyncStore {
  /** This device's id, made on first use */
  deviceId(): Promise<string>;
  state(): Promise<SyncState>;
  /** Replaces the sync state */
  save(s: SyncState): Promise<void>;
  /** Read, change and write the sync state, one change at a time */
  update<T>(fn: (s: SyncState) => T): Promise<T>;
  /** The settings as the `settings` message carries them, and their inventory lines' source */
  settings(): Promise<Settings>;
  /** The stamp for a change made here: above every HLC this device has seen */
  stamp(): Promise<Stamp>;
  /** WHOOP stopped here (disconnected, or its data deleted): stamp the stop so other devices stop too */
  stopWhoop(): Promise<void>;
  /** Takes the settings another device sent (untrusted; applySettings checks them) */
  apply(incoming: Settings): Promise<SettingsApplied>;
}

export function createSyncStore(d: {
  scratch: Scratch;
  own: Scratch;
  box: Box;
  profile: Pick<ProfileStore, "synced" | "take">;
  whoop: { connection(): Promise<{ connectedAt?: number } | null>; disconnect(): Promise<void> };
  nextAt(now: number): Promise<string>;
  now(): number;
  random?: (n: number) => Uint8Array;
}): SyncStore {
  const random = d.random ?? ((n: number) => crypto.getRandomValues(new Uint8Array(n)));
  const open = async (s: Scratch, k: string): Promise<unknown> => {
    const raw = await s.get(k);
    if (raw == null) return undefined;
    try {
      return await d.box.open(raw);
    } catch {
      return undefined;
    }
  };
  const put = async (s: Scratch, k: string, v: unknown) => void (await s.set(k, v === undefined ? undefined : await d.box.seal(v)));
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };

  let device: Promise<string> | null = null;
  const deviceId = (): Promise<string> => {
    device ??= (async () => {
      const v = await open(d.scratch, "sync-device");
      if (typeof v === "string" && /^[0-9a-f]{32}$/.test(v)) return v;
      const id = [...random(16)].map((b) => b.toString(16).padStart(2, "0")).join("");
      await put(d.scratch, "sync-device", id);
      return id;
    })();
    device.catch(() => {
      device = null;
    });
    return device;
  };
  const stopped = async (): Promise<StoppedSetting | undefined> => {
    const v = (await open(d.scratch, "whoop-stop")) as StoppedSetting | undefined;
    return v && typeof v.set_at === "string" && typeof v.set_by === "string" && Number.isSafeInteger(v.at) ? v : undefined;
  };
  const settings = async (): Promise<Settings> => {
    const profile = await d.profile.synced();
    const whoop_stopped = await stopped();
    return { ...(profile ? { profile } : {}), ...(whoop_stopped ? { whoop_stopped } : {}) };
  };
  const stamp = async (): Promise<Stamp> => {
    const at = nextStamp(BigInt(await d.nextAt(d.now())), await settings());
    return { set_at: at.toString(), set_by: await deviceId() };
  };

  return {
    deviceId,
    state: async () => readSyncState(await open(d.own, "sync")),
    save: (s) => serial(() => put(d.own, "sync", s)),
    update: (fn) =>
      serial(async () => {
        const s = readSyncState(await open(d.own, "sync"));
        const out = fn(s);
        await put(d.own, "sync", s);
        return out;
      }),
    settings,
    stamp,
    stopWhoop: () =>
      serial(async () => {
        const s = await stamp();
        await d.whoop.disconnect();
        await put(d.scratch, "whoop-stop", { at: d.now(), ...s });
      }),
    apply: (incoming) =>
      serial(async () => {
        const here = { ...(await settings()), whoop: await d.whoop.connection() };
        const { next, applied } = applySettings(here, incoming, d.now());
        if (applied.profile && next.profile) await d.profile.take(next.profile);
        if (applied.whoop_stopped && next.whoop_stopped) await put(d.scratch, "whoop-stop", next.whoop_stopped);
        if (applied.whoop_disconnected) await d.whoop.disconnect();
        return applied;
      }),
  };
}
