// The device's data for apps (ARCHITECTURE.md "内核": device-data), `ctx.data`.
// One instance per space; a group row with `isolate: { data: "health" }`
// gives its apps the health space's instance, and no app outside the group
// can reach it (zumind 0132). Everything is kept sealed with the space's own
// AES-GCM key, which never leaves this service. Grants come from the caller's
// row (`intercept.data.read` / `.write`, record types). As in HealthKit, a
// type the caller may not read looks the same as one with nothing in it.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { decode, encode, utf8, type ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import { grantedList, grantOf } from "./grant.ts";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    data: DataService;
  }
}

export interface DataConfig {
  /** Which space this instance keeps, such as "personal" or "health". */
  readonly space: string;
}

/** One item as it is kept: only the type and key are in the clear. */
export interface Sealed {
  readonly type: string;
  readonly key: string;
  readonly iv: Uint8Array;
  readonly ciphertext: Uint8Array;
}

export class DataError extends Error {
  override name = "DataError";
}

export class DataService extends Service implements AppFacing {
  static readonly about = { title: "数据", summary: "应用存在本机的数据，按空间加密", version: VERSION };

  static readonly Config = fields<DataConfig>({ space: field.string("personal") });

  readonly [appSurface] = ["read", "write"];
  readonly space: string;
  private readonly key: Promise<CryptoKey>;
  private readonly items = new Map<string, Sealed>();

  constructor(ctx: Context, config: DataConfig) {
    super(ctx, "data");
    this.space = config.space;
    this.key = crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }

  /** Keeps one item, if the calling app may write this type. */
  async write(type: string, key: string, value: ValueMap): Promise<void> {
    if (!grantedList(grantOf(this.ctx, "data"), "write").includes(type)) {
      throw new DataError(`${this.ctx.fiber.name} may not write ${type}`);
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: this.label(type, key) },
      await this.key,
      encode(value).slice(),
    );
    this.items.set(`${type}\u0000${key}`, { type, key, iv, ciphertext: new Uint8Array(sealed) });
  }

  /** The items of a type, if the calling app may read it; otherwise none. */
  async read(type: string): Promise<{ key: string; value: ValueMap }[]> {
    if (!grantedList(grantOf(this.ctx, "data"), "read").includes(type)) return [];
    const out: { key: string; value: ValueMap }[] = [];
    for (const item of this.items.values()) {
      if (item.type !== type) continue;
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: item.iv.slice(), additionalData: this.label(item.type, item.key) },
        await this.key,
        item.ciphertext.slice(),
      );
      out.push({ key: item.key, value: decode(new Uint8Array(plain)) as ValueMap });
    }
    return out;
  }

  /** Kernel only: what is kept, as it is kept. */
  sealed(): readonly Sealed[] {
    return [...this.items.values()];
  }

  // The space, type and key are bound to each ciphertext, so an item cannot be moved to another.
  private label(type: string, key: string): Uint8Array<ArrayBuffer> {
    return utf8(`${this.space}\u0000${type}\u0000${key}`).slice();
  }
}
