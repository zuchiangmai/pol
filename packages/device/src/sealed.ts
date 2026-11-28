import { type BlobRef, compareRecent, decode, encode, type Header, resolvePath, utf8, type Value, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";

/** Record type for a person's self-sealed private records. */
export const SEALED_TYPE = "me/box";

/** Read, write, and watch operations over one named `me/box` slot. */
export interface Slot {
  /** Decrypted causal-maximal frontier versions held locally, newest first. */
  read(): Promise<ValueMap[]>;
  /** Seals `value` (and optional encrypted `blobs`) and signs it after every known version of this slot. */
  write(value: ValueMap, blobs?: readonly BlobRef[]): Promise<void>;
  /** Subscribes to updates affecting this slot while the caller remains loaded. */
  watch(changed: () => void): () => void;
  /** Host refusal word for the newest local write when no newer accepted version exists. */
  refused(): Promise<string | undefined>;
}

function isMap(v: Value | undefined): v is ValueMap {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
}

function kvOfBody(body: ValueMap | undefined): number | undefined {
  const raw = body?.kv;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  }
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
}

/** Opens a named `me/box` slot bound to the calling plugin's context. */
export function sealedSlot(ctx: Context, name: string): Slot {
  let cached: { did: string; key: string; bound: Uint8Array; legacyKey: string | undefined } | undefined;
  const place = async (): Promise<{ did: string; key: string; bound: Uint8Array; legacyKey: string | undefined } | undefined> => {
    const keys = ctx.get("keys");
    const did = keys?.did();
    if (!keys || did === undefined || !keys.seals()) return undefined;
    const [key, legacyKey] = await Promise.all([keys.slotOf(name), keys.legacySlotOf(name)]);
    if (cached && cached.did === did && cached.key === key && cached.legacyKey === legacyKey) return cached;
    cached = { did, key, bound: utf8(`${did}\n${SEALED_TYPE}\n${key}`), legacyKey };
    return cached;
  };
  return {
    async read() {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) return [];
      const allHeld = await store.query({ by: at.did, type: SEALED_TYPE, key: at.key, all: true });
      const decodedEntries: { at: bigint; cid: string; value: ValueMap }[] = [];

      if (allHeld.length > 0) {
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
        if (validHeld.length > 0) {
          const frontier = [...resolvePath(validHeld, (id) => byCid.get(id)).current].sort(compareRecent);
          for (const tip of frontier) {
            const held = heldByCid.get(tip.cid.toString());
            const box = held?.body?.box;
            if (!(box instanceof Uint8Array)) continue;
            const plain = await keys.openOwn(box, at.bound, kvOfBody(held?.body));
            if (!plain) continue;
            try {
              const value = decode(plain);
              if (isMap(value)) decodedEntries.push({ at: BigInt(tip.header.at), cid: tip.cid.toString(), value });
            } catch {}
          }
        }
      }

      if (at.legacyKey !== undefined) {
        const legacyHeld = await store.query({ by: at.did, type: SEALED_TYPE, key: at.legacyKey, all: true });
        if (legacyHeld.length > 0) {
          const byCid = new Map<string, Header>();
          const validLegacy = [];
          const heldByCid = new Map<string, (typeof legacyHeld)[number]>();
          for (const held of legacyHeld) {
            const id = held.cid.toString();
            byCid.set(id, held.header);
            if (held.header.to === undefined && held.body?.box instanceof Uint8Array) {
              validLegacy.push(held);
              heldByCid.set(id, held);
            }
          }
          if (validLegacy.length > 0) {
            const legacyBound = utf8(`${at.did}\n${SEALED_TYPE}\n${at.legacyKey}`);
            const frontier = [...resolvePath(validLegacy, (id) => byCid.get(id)).current].sort(compareRecent);
            for (const tip of frontier) {
              const held = heldByCid.get(tip.cid.toString());
              const box = held?.body?.box;
              if (!(box instanceof Uint8Array)) continue;
              const plain = await keys.openLegacyOwn(box, legacyBound);
              if (!plain) continue;
              try {
                const value = decode(plain);
                if (isMap(value)) decodedEntries.push({ at: BigInt(tip.header.at), cid: tip.cid.toString(), value });
              } catch {}
            }
          }
        }
      }

      decodedEntries.sort((a, b) => (b.at !== a.at ? (b.at > a.at ? 1 : -1) : b.cid.localeCompare(a.cid)));
      return decodedEntries.map((e) => e.value);
    },
    async write(value, blobs) {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) throw new Error("this device cannot seal for the person");
      const kv = keys.kv();
      const box = await keys.sealOwn(encode(value), at.bound);
      const hasBlobs = blobs !== undefined && blobs.length > 0;
      const body: ValueMap =
        kv > 1 || hasBlobs
          ? {
              v: 2,
              kv,
              box,
              ...(hasBlobs
                ? {
                    blobs: blobs.map((b) => ({
                      $type: "blob",
                      ref: b.ref,
                      mime: b.mime,
                      size: b.size,
                    })),
                  }
                : {}),
            }
          : { v: 1, box };
      await store.write({ type: SEALED_TYPE, key: at.key, body });
      if (at.legacyKey !== undefined) {
        const activeLegacy = await store.localQuery({ by: at.did, type: SEALED_TYPE, key: at.legacyKey });
        if (activeLegacy.length > 0) {
          await store.remove({ type: SEALED_TYPE, key: at.legacyKey });
        }
      }
    },
    watch(changed) {
      let active = true;
      const off = ctx.effect(() => {
        const offKeys = ctx.on("keys/loaded", () => {
          cached = undefined;
          if (active) changed();
        });
        const offVault = ctx.on("keys/vault", () => {
          cached = undefined;
          if (active) changed();
        });
        const offBatch = ctx.on("store/batch", (headers) => {
          if (!headers.some((h) => h.type === SEALED_TYPE && h.to === undefined)) return;
          void place().then((at) => {
            if (!active || !at) return;
            if (
              headers.some(
                (h) =>
                  h.by === at.did &&
                  h.type === SEALED_TYPE &&
                  (h.key === at.key || (at.legacyKey !== undefined && h.key === at.legacyKey)) &&
                  h.to === undefined,
              )
            ) {
              changed();
            }
          });
        });
        return () => {
          active = false;
          offKeys();
          offVault();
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
