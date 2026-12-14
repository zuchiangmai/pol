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
    "data/db"(name: string, keep?: string): DataDb | undefined;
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
  readonly space: string;
  readonly keep: string;
  readonly name: string;
  readonly attachToPod?: boolean;
}

interface OpenData {
  readonly db: DataDb;
  readonly key: Promise<CryptoKey>;
  readonly loaded: Promise<void>;
}

export type { Sealed } from "./data-db.ts";

export class DataError extends Error {
  override name = "DataError";
}

export class DataService extends Service implements AppFacing, AppData {
  static readonly about = { title: "Data", summary: "Encrypted per-space local app storage", version: VERSION };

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
  private unwatchDb: (() => void) | undefined;
  private key: Promise<CryptoKey> | undefined;
  private readonly items = new Map<string, Sealed>();
  private loaded: Promise<void> | undefined;
  private syncChain: Promise<void> = Promise.resolve();
  private readonly active = new Set<Promise<unknown>>();
  private closing = false;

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
      () => async () => {
        this.closing = true;
        unregister?.();
        unregister = undefined;
        this.unwatchDb?.();
        this.unwatchDb = undefined;
        await Promise.allSettled([this.key, this.loaded, this.syncChain, ...this.active]);
        const db = this.db;
        this.items.clear();
        this.db = undefined;
        this.key = undefined;
        this.loaded = undefined;
        if (db?.closeAsync) await db.closeAsync();
        else db?.close();
      },
      "data.db",
    );
  }

  private async withDb<T>(run: (opened: OpenData) => Promise<T>): Promise<T> {
    if (this.closing) throw new DataError("This data space has closed.");
    const operation = run(this.ensureOpen());
    this.active.add(operation);
    try {
      return await operation;
    } finally {
      this.active.delete(operation);
    }
  }

  private ensureOpen(): OpenData {
    if (!this.db || !this.key || !this.loaded) {
      const db = this.home.bail("data/db", this.dbName, this.keepMode) ?? openDataDb(this.keepMode, this.dbName, { space: this.space });
      this.db = db;
      this.key = db.key(() => crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
      const items = this.items;
      const initialLoad = db.load().then((kept) => {
        items.clear();
        for (const item of kept) items.set(`${item.type}\u0000${item.key}`, item);
      });
      initialLoad.catch(() => undefined);
      this.loaded = initialLoad;
      this.syncChain = initialLoad.then(
        () => undefined,
        () => undefined,
      );
      this.key.catch(() => undefined);
      this.unwatchDb?.();
      this.unwatchDb = db.watch?.(() => this.reloadFromExternal());
    }
    return { db: this.db, key: this.key, loaded: this.loaded };
  }

  private async waitLoaded(): Promise<void> {
    while (this.loaded) {
      const cur = this.loaded;
      await cur;
      if (this.loaded === cur) break;
    }
  }

  private enqueueSync<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.syncChain.then(fn);
    this.syncChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private reloadFromExternal(): void {
    if (this.closing || !this.db) return;
    const db = this.db;
    const reloadTask = this.enqueueSync(async () => {
      if (this.closing || this.db !== db) return;
      const kept = await db.load();
      if (this.closing || this.db !== db) return;
      this.items.clear();
      for (const item of kept) this.items.set(`${item.type}\u0000${item.key}`, item);
      this.home.emit("data/changed", this.space);
    });
    reloadTask.catch(() => undefined);
    this.loaded = reloadTask;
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
    return this.withDb(async (opened) => {
      const storedKey = this.resolveKey(key);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: this.label(type, storedKey) },
        await opened.key,
        encode(value).slice(),
      );
      await this.waitLoaded();
      const item: Sealed = { type, key: storedKey, iv, ciphertext: new Uint8Array(sealed) };
      await this.enqueueSync(async () => {
        this.items.set(`${type}\u0000${storedKey}`, item);
        await opened.db.put(item);
      });
      this.home.emit("data/changed", this.space);
    });
  }

  /** Drops one item, if the calling app may write this type. Dropping what is not there does nothing. */
  async remove(type: string, key: string): Promise<void> {
    if (!grantedList(grantOf(this.ctx, "data"), "write").includes(type)) {
      throw new DataError(`${this.ctx.fiber.name} may not write ${type}`);
    }
    return this.withDb(async (opened) => {
      const storedKey = this.resolveKey(key);
      await this.waitLoaded();
      const had = await this.enqueueSync(async () => {
        const existed = this.items.delete(`${type}\u0000${storedKey}`);
        await opened.db.remove(type, storedKey);
        return existed;
      });
      if (had) this.home.emit("data/changed", this.space);
    });
  }

  /** The items of a type, if the calling app may read it; otherwise none. */
  async read(type: string): Promise<{ key: string; value: ValueMap }[]> {
    if (!grantedList(grantOf(this.ctx, "data"), "read").includes(type)) return [];
    return this.withDb(async (opened) => {
      await this.waitLoaded();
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
    });
  }

  /** Kernel only: what is kept, as it is kept. */
  sealed(): readonly Sealed[] {
    assertKernelCaller(this.ctx, "sealed");
    return [...this.items.values()];
  }

  private spaceHandle(): DataSpaceHandle {
    return {
      space: this.space,
      stats: async (caller) => {
        assertKernelCaller(caller, "stats");
        return this.withDb(async () => {
          await this.waitLoaded();
          const grouped = new Map<string, { count: number; bytes: number }>();
          for (const item of this.items.values()) {
            const prev = grouped.get(item.type) ?? { count: 0, bytes: 0 };
            grouped.set(item.type, { count: prev.count + 1, bytes: prev.bytes + item.ciphertext.length });
          }
          return [...grouped.entries()]
            .map(([type, { count, bytes }]) => ({ type, count, bytes }))
            .sort((a, b) => a.type.localeCompare(b.type));
        });
      },
      exportItems: async (caller) => {
        assertKernelCaller(caller, "exportItems");
        return this.withDb(async (opened) => {
          await this.waitLoaded();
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
        });
      },
      importItems: async (caller, incoming) => {
        assertKernelCaller(caller, "importItems");
        return this.withDb(async (opened) => {
          await this.waitLoaded();
          const key = await opened.key;
          const kept = await this.enqueueSync(async () => {
            let count = 0;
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
              count += 1;
            }
            return count;
          });
          if (kept > 0) this.home.emit("data/changed", this.space);
          return kept;
        });
      },
      clearType: async (caller, type) => {
        assertKernelCaller(caller, "clearType");
        return this.withDb(async (opened) => {
          await this.waitLoaded();
          const removed = await this.enqueueSync(async () => {
            let count = 0;
            for (const item of [...this.items.values()]) {
              if (item.type !== type) continue;
              this.items.delete(`${item.type}\u0000${item.key}`);
              await opened.db.remove(item.type, item.key);
              count += 1;
            }
            return count;
          });
          if (removed > 0) this.home.emit("data/changed", this.space);
          return removed;
        });
      },
    };
  }

  private label(type: string, key: string): Uint8Array<ArrayBuffer> {
    return utf8(`${this.space}\u0000${type}\u0000${key}`).slice();
  }
}
