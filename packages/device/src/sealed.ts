// A person's own private records (zumind 0163): what only they read, and what
// follows them to each of their devices. A slot is one path of the person's
// own records, type me/box, written to nobody. Its body is `{ v: 1, box }`:
// the value, sealed with the person's self key (self-key.ts) and bound to the
// path. Its key is worked out from the slot's name with the same key, so the
// path does not say what the slot is for. Outside the person's devices a slot
// is a record that changes: who signed it, when, and how many kibibytes.
//
// The type is in the clear, so it says no more than that (zumind 0164): the
// class `me` holds only what a person seals for themselves, apart from the
// public classes (an app watching `id/*` or `app/*` is not woken by it), and
// every slot, whatever it is for, is the one type me/box.
//
// A sealed record is an ordinary record: signed here, kept here first, given
// to the person's host when it can be reached, and kept in line with the host
// as any set is (sync.ts). So it is written with no network, and it is on the
// person's other devices as soon as they hear of it.
//
// Reading gives every version held, not only the one the path refers to. Two
// devices that wrote at the same time leave two versions that neither
// replaces; whoever reads puts them together as the slot's content allows,
// and writes the result after both (records.ts `sign`: `prev` names every
// current record of the path).

import { compareRecent, decode, encode, type Header, resolvePath, utf8, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";

export const SEALED_TYPE = "me/box";

export interface Slot {
  /** What each version held here says, the newest first; a version this person's key does not open is left out. */
  read(): Promise<ValueMap[]>;
  /** Seals `value` and signs it as the newest version, after every version known here. */
  write(value: ValueMap): Promise<void>;
  /** Calls `changed` when a sealed record of the person arrives or is written, for as long as the caller stays loaded. */
  watch(changed: () => void): () => void;
  /**
   * The host's word for the newest version written here, when it turned that version down and no version held here
   * is newer; undefined otherwise. A version turned down answers no query (records.ts), so `read` does not show it.
   */
  refused(): Promise<string | undefined>;
}

function isMap(v: Value | undefined): v is ValueMap {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
}

/**
 * The person's slot with this name. `ctx` is the caller's own context: its row must let it sign me/box. With no
 * identity on the device, or one that cannot seal, a slot reads as empty and refuses to be written.
 */
export function sealedSlot(ctx: Context, name: string): Slot {
  let cached: { did: string; key: string; bound: Uint8Array } | undefined;
  const place = async (): Promise<{ did: string; key: string; bound: Uint8Array } | undefined> => {
    const keys = ctx.get("keys");
    const did = keys?.did();
    if (!keys || did === undefined || !keys.seals()) return undefined;
    if (cached && cached.did === did) return cached;
    const key = await keys.slotOf(name);
    cached = { did, key, bound: utf8(`${did}\n${SEALED_TYPE}\n${key}`) };
    return cached;
  };
  return {
    async read() {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) return [];
      const allHeld = await store.query({ by: at.did, type: SEALED_TYPE, key: at.key, all: true });
      if (allHeld.length === 0) return [];
      const byCid = new Map<string, Header>();
      const validHeld = [];
      const heldByCid = new Map<string, (typeof allHeld)[number]>();
      for (const held of allHeld) {
        const id = held.cid.toString();
        byCid.set(id, held.header);
        if (held.header.to === undefined && held.body?.box instanceof Uint8Array) {
          validHeld.push(held);
          heldByCid.set(id, held);
        }
      }
      if (validHeld.length === 0) return [];
      const frontier = [...resolvePath(validHeld, (id) => byCid.get(id)).current].sort(compareRecent);
      const out: ValueMap[] = [];
      for (const tip of frontier) {
        const held = heldByCid.get(tip.cid.toString());
        const box = held?.body?.box;
        if (!(box instanceof Uint8Array)) continue;
        const plain = await keys.openOwn(box, at.bound);
        if (!plain) continue;
        try {
          const value = decode(plain);
          if (isMap(value)) out.push(value);
        } catch {}
      }
      return out;
    },
    async write(value) {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) throw new Error("this device cannot seal for the person");
      const box = await keys.sealOwn(encode(value), at.bound);
      await store.write({ type: SEALED_TYPE, key: at.key, body: { v: 1, box } });
    },
    watch(changed) {
      let active = true;
      const off = ctx.effect(() => {
        const offKeys = ctx.on("keys/loaded", () => {
          if (active) changed();
        });
        const offBatch = ctx.on("store/batch", (headers) => {
          if (!headers.some((h) => h.type === SEALED_TYPE && h.to === undefined)) return;
          void place().then((at) => {
            if (!active || !at) return;
            if (headers.some((h) => h.by === at.did && h.type === SEALED_TYPE && h.key === at.key && h.to === undefined)) {
              changed();
            }
          });
        });
        return () => {
          active = false;
          offKeys();
          offBatch();
        };
      }, `sealed.watch(${name})`);
      return () => {
        active = false;
        off();
      };
    },
    async refused() {
      const at = await place();
      const store = ctx.get("store");
      if (!at || !store) return undefined;
      let newest: { at: bigint; word: string } | undefined;
      for (const { entry, word } of store.refused()) {
        const h = entry.header;
        if (h.by !== at.did || h.type !== SEALED_TYPE || h.key !== at.key || h.to !== undefined) continue;
        if (!newest || BigInt(h.at) > newest.at) newest = { at: BigInt(h.at), word };
      }
      if (!newest) return undefined;
      const since = newest.at;
      const held = await store.query({ by: at.did, type: SEALED_TYPE, key: at.key, all: true });
      return held.some((r) => BigInt(r.header.at) > since) ? undefined : newest.word;
    },
  };
}
