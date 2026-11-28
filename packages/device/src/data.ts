// The device's data for apps (ARCHITECTURE.md "Kernel and default plugins": device-data), `ctx.data`.
// One instance per space; a group row with `isolate: { data: "health" }`
// gives its apps the health space's instance, and no app outside the group
// can reach it (zumind 0132). Everything is kept sealed with the space's own
// AES-GCM key, which never leaves this service. Grants come from the caller's
// row (`intercept.data.read` / `.write`, record types). As in HealthKit, a
// type the caller may not read looks the same as one with nothing in it.
//
// What is kept stays between visits (data-db.ts): in a browser the sealed
// items and the space's key are in IndexedDB, the key as the browser's own
// object, which cannot be taken out. It is never sent anywhere: this is the
// device's own, not a record.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppData } from "@pol/contract/app";
import { encodePodDataKey, filterPodDataItems, type PodKernelBridge } from "@pol/contract/pod";
import { decode, encode, utf8, type ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import { type DataDb, openDataDb, type Sealed } from "./data-db.ts";
import { grantedList, grantOf } from "./grant.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    data: DataService;
  }
  interface Events {
    /** A capability event: a plugin that keeps data another way gives the database for a space; undefined leaves it to `keep`. */
    "data/db"(name: string): DataDb | undefined;
    /** Metadata-only run event: items in a device-local space changed (holds only the space name, never values). */
    "data/changed"(space: string): void;
  }
}

export interface DataItem {
  readonly type: string;
  readonly key: string;
  readonly value: ValueMap;
}

export interface DataTypeStat {
  readonly type: string;
  readonly count: number;
  readonly bytes: number;
}

/** Kernel-only handle for inspecting, exporting, restoring, and clearing one isolated `ctx.data` space. */
export interface DataSpaceHandle {
  readonly space: string;
  stats(caller: Context): Promise<readonly DataTypeStat[]>;
  exportItems(caller: Context): Promise<readonly DataItem[]>;
  importItems(caller: Context, items: readonly DataItem[]): Promise<number>;
  clearType(caller: Context, type: string): Promise<number>;
}

function assertKernelCaller(caller: Context, op: string): void {
  const name = (caller as { fiber?: { name?: unknown } }).fiber?.name;
  if (typeof name === "string" && name.startsWith("@app/")) {
    throw new DataError(`${name} may not call kernel data operation ${op}`);
  }
}

export interface DataConfig {
  /** Which space this instance keeps, such as "personal" or "health". */
  readonly space: string;
  /** Where the data is kept between visits: "auto" (IndexedDB where the page has it), "indexeddb" or "memory". */
  readonly keep: string;
  /** The name of the database on this device; the space's name is added to it. */
  readonly name: string;
  /** Whether this space attaches to the Personal Pod (`false` for standalone isolated spaces such as `health`). */
  readonly attachToPod?: boolean;
}

export type { Sealed } from "./data-db.ts";

export class DataError extends Error {
  override name = "DataError";
}

export class DataService extends Service implements AppFacing, AppData {
  static readonly about = { title: "数据", summary: "应用存在本机的数据，按空间加密", version: VERSION };

  static readonly Config = fields<DataConfig>({
    space: field.string("personal"),
    keep: field.string("auto"),
    name: field.string("pol-data"),
    attachToPod: field.boolean(true),
  });

  readonly [appSurface] = ["read", "write", "remove"];
  readonly space: string;
  private readonly home: Context;
  private readonly dbName: string;
  private readonly keepMode: string;
  private db: DataDb | undefined;
  private key: Promise<CryptoKey> | undefined;
  private readonly items = new Map<string, Sealed>();
  private loaded: Promise<void> | undefined;

  constructor(ctx: Context, config: DataConfig) {
    super(ctx, "data");
    this.home = ctx;
    this.space = config.space;
    this.dbName = `${config.name}:${config.space}`;
    this.keepMode = config.keep;
    let unregister: (() => void) | undefined;
    if (config.attachToPod !== false) {
      const handle = this.spaceHandle();
      unregister = ctx.get("store")?.registerDataSpace(handle);
      ctx.on("internal/service", (svc) => {
        if (svc === "store" && !unregister) unregister = ctx.get("store")?.registerDataSpace(handle);
      });
    }
    ctx.effect(
      () => () => {
        unregister?.();
        unregister = undefined;
        this.db?.close();
        this.db = undefined;
      },
      "data.db",
    );
  }

  private ensureOpen(): { readonly db: DataDb; readonly key: Promise<CryptoKey>; readonly loaded: Promise<void> } {
    if (!this.db || !this.key || !this.loaded) {
      const db = this.home.bail("data/db", this.dbName) ?? openDataDb(this.keepMode, this.dbName);
      this.db = db;
      this.key = db.key(() => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
      const items = this.items;
      this.loaded = db.load().then((kept) => {
        for (const item of kept) items.set(`${item.type}\u0000${item.key}`, item);
      });
      this.loaded.catch(() => undefined);
      this.key.catch(() => undefined);
    }
    return { db: this.db, key: this.key, loaded: this.loaded };
  }

  private resolveKey(key: string): string {
    const caller = this.ctx.fiber.name;
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    if (pod) return pod.encodeDataKey(caller, this.space, key);
    const places = this.home.get("places") as { readonly shown?: string; readonly own?: string } | undefined;
    const activeCity = places?.shown || (this.home.get("city")?.now().did ?? "");
    const ownCity = places?.own || activeCity;
    return encodePodDataKey(caller, this.space, activeCity, ownCity, key);
  }

  private filterItems(items: readonly { readonly key: string; readonly value: ValueMap }[]): { key: string; value: ValueMap }[] {
    const caller = this.ctx.fiber.name;
    const pod = this.home.get("pod") as PodKernelBridge | undefined;
    if (pod) return pod.filterDataItems(caller, this.space, items);
    const places = this.home.get("places") as { readonly shown?: string; readonly own?: string } | undefined;
    const activeCity = places?.shown || (this.home.get("city")?.now().did ?? "");
    const ownCity = places?.own || activeCity;
    return filterPodDataItems(caller, this.space, activeCity, ownCity, items);
  }

  /** Keeps one item, if the calling app may write this type. */
  async write(type: string, key: string, value: ValueMap): Promise<void> {
    if (!grantedList(grantOf(this.ctx, "data"), "write").includes(type)) {
      throw new DataError(`${this.ctx.fiber.name} may not write ${type}`);
    }
    const opened = this.ensureOpen();
    const storedKey = this.resolveKey(key);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this.label(type, storedKey) },
      await opened.key,
      encode(value).slice(),
    );
    await opened.loaded;
    const item: Sealed = { type, key: storedKey, iv, ciphertext: new Uint8Array(sealed) };
    this.items.set(`${type}\u0000${storedKey}`, item);
    await opened.db.put(item);
    this.home.emit("data/changed", this.space);
  }

  /** Drops one item, if the calling app may write this type. Dropping what is not there does nothing. */
  async remove(type: string, key: string): Promise<void> {
    if (!grantedList(grantOf(this.ctx, "data"), "write").includes(type)) {
      throw new DataError(`${this.ctx.fiber.name} may not write ${type}`);
    }
    const opened = this.ensureOpen();
    const storedKey = this.resolveKey(key);
    await opened.loaded;
    const had = this.items.delete(`${type}\u0000${storedKey}`);
    await opened.db.remove(type, storedKey);
    if (had) this.home.emit("data/changed", this.space);
  }

  /** The items of a type, if the calling app may read it; otherwise none. */
  async read(type: string): Promise<{ key: string; value: ValueMap }[]> {
    if (!grantedList(grantOf(this.ctx, "data"), "read").includes(type)) return [];
    const opened = this.ensureOpen();
    await opened.loaded;
    const raw: { key: string; value: ValueMap }[] = [];
    for (const item of this.items.values()) {
      if (item.type !== type) continue;
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: item.iv.slice(), additionalData: this.label(item.type, item.key) },
        await opened.key,
        item.ciphertext.slice(),
      );
      raw.push({ key: item.key, value: decode(new Uint8Array(plain)) as ValueMap });
    }
    return this.filterItems(raw);
  }

  /** Kernel only: what is kept, as it is kept. */
  sealed(): readonly Sealed[] {
    assertKernelCaller(this.ctx, "sealed");
    return [...this.items.values()];
  }

  /** Kernel-only vault operations used by Pod to count, export, restore, and clean up isolated spaces. */
  private spaceHandle(): DataSpaceHandle {
    return {
      space: this.space,
      stats: async (caller) => {
        assertKernelCaller(caller, "stats");
        const opened = this.ensureOpen();
        await opened.loaded;
        const grouped = new Map<string, { count: number; bytes: number }>();
        for (const item of this.items.values()) {
          const prev = grouped.get(item.type) ?? { count: 0, bytes: 0 };
          grouped.set(item.type, { count: prev.count + 1, bytes: prev.bytes + item.ciphertext.length });
        }
        return [...grouped.entries()]
          .map(([type, { count, bytes }]) => ({ type, count, bytes }))
          .sort((a, b) => a.type.localeCompare(b.type));
      },
      exportItems: async (caller) => {
        assertKernelCaller(caller, "exportItems");
        const opened = this.ensureOpen();
        await opened.loaded;
        const key = await opened.key;
        const out: DataItem[] = [];
        for (const item of this.items.values()) {
          const plain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: item.iv.slice(), additionalData: this.label(item.type, item.key) },
            key,
            item.ciphertext.slice(),
          );
          out.push({ type: item.type, key: item.key, value: decode(new Uint8Array(plain)) as ValueMap });
        }
        return out.sort((a, b) => a.type.localeCompare(b.type) || a.key.localeCompare(b.key));
      },
      importItems: async (caller, incoming) => {
        assertKernelCaller(caller, "importItems");
        const opened = this.ensureOpen();
        await opened.loaded;
        const key = await opened.key;
        let kept = 0;
        for (const entry of incoming) {
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const sealed = await crypto.subtle.encrypt(
            { name: "AES-GCM", iv, additionalData: this.label(entry.type, entry.key) },
            key,
            encode(entry.value).slice(),
          );
          const item: Sealed = { type: entry.type, key: entry.key, iv, ciphertext: new Uint8Array(sealed) };
          this.items.set(`${entry.type}\u0000${entry.key}`, item);
          await opened.db.put(item);
          kept += 1;
        }
        if (kept > 0) this.home.emit("data/changed", this.space);
        return kept;
      },
      clearType: async (caller, type) => {
        assertKernelCaller(caller, "clearType");
        const opened = this.ensureOpen();
        await opened.loaded;
        let removed = 0;
        for (const item of [...this.items.values()]) {
          if (item.type !== type) continue;
          this.items.delete(`${item.type}\u0000${item.key}`);
          await opened.db.remove(item.type, item.key);
          removed += 1;
        }
        if (removed > 0) this.home.emit("data/changed", this.space);
        return removed;
      },
    };
  }

  // The space, type and key are bound to each ciphertext, so an item cannot be moved to another.
  private label(type: string, key: string): Uint8Array<ArrayBuffer> {
    return utf8(`${this.space}\u0000${type}\u0000${key}`).slice();
  }
}
