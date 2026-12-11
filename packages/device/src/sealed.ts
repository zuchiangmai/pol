import {
  type BlobRef,
  compareRecent,
  decode,
  encode,
  findBlobRefs,
  type Header,
  resolvePath,
  utf8,
  type Value,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";

/** Record type for a person's self-sealed private records. */
export const SEALED_TYPE = "me/box";

export interface Slot {
  read(options?: { readonly localOnly?: boolean }): Promise<ValueMap[]>;
  write(value: ValueMap, blobs?: readonly BlobRef[]): Promise<void>;
  watch(changed: () => void): () => void;
  refused(options?: { readonly localOnly?: boolean }): Promise<string | undefined>;
}

function isMap(v: Value | undefined): v is ValueMap {
  return v !== null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Uint8Array);
}

function mergeBlobRefs(embedded: readonly BlobRef[], explicit: readonly BlobRef[] | undefined): BlobRef[] {
  const seen = new Set<string>();
  const out: BlobRef[] = [];
  for (const list of [embedded, explicit ?? []]) {
    for (const b of list) {
      const key = b.ref.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(b);
    }
  }
  return out;
}

function kvOfBody(body: ValueMap | undefined): number | undefined {
  const raw = body?.kv;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  }
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
}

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
    async read(options?: { readonly localOnly?: boolean }) {
      const at = await place();
      const keys = ctx.get("keys");
      const store = ctx.get("store");
      if (!at || !keys || !store) return [];
      const q = { by: at.did, type: SEALED_TYPE, key: at.key, all: true };
      const allHeld = options?.localOnly ? await store.localQuery(q) : await store.query(q);
      const decodedEntries: { at: bigint; cid: string; value: ValueMap }[] = [];

      if (allHeld.length > 0) {
        const byCid = new Map<string, Header>();
        const pathHeld = [];
        const heldByCid = new Map<string, (typeof allHeld)[number]>();
        for (const held of allHeld) {
          const id = held.cid.toString();
          byCid.set(id, held.header);
          if (held.header.to === undefined) {
            pathHeld.push(held);
            if (held.body?.box instanceof Uint8Array) heldByCid.set(id, held);
          }
        }
        if (pathHeld.length > 0) {
          const frontier = [...resolvePath(pathHeld, (id) => byCid.get(id)).current].sort(compareRecent);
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
        const legacyQ = { by: at.did, type: SEALED_TYPE, key: at.legacyKey, all: true };
        const legacyHeld = options?.localOnly ? await store.localQuery(legacyQ) : await store.query(legacyQ);
        if (legacyHeld.length > 0) {
          const byCid = new Map<string, Header>();
          const pathLegacy = [];
          const heldByCid = new Map<string, (typeof legacyHeld)[number]>();
          for (const held of legacyHeld) {
            const id = held.cid.toString();
            byCid.set(id, held.header);
            if (held.header.to === undefined) {
              pathLegacy.push(held);
              if (held.body?.box instanceof Uint8Array) heldByCid.set(id, held);
            }
          }
          if (pathLegacy.length > 0) {
            const legacyBound = utf8(`${at.did}\n${SEALED_TYPE}\n${at.legacyKey}`);
            const frontier = [...resolvePath(pathLegacy, (id) => byCid.get(id)).current].sort(compareRecent);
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
      const mergedBlobs = mergeBlobRefs(findBlobRefs(value), blobs);
      const hasBlobs = mergedBlobs.length > 0;
      const body: ValueMap =
        kv > 1 || hasBlobs
          ? {
              v: 2,
              kv,
              box,
              ...(hasBlobs
                ? {
                    blobs: mergedBlobs.map((b) => ({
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
    async refused(options?: { readonly localOnly?: boolean }) {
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
      const q = { by: at.did, type: SEALED_TYPE, key: at.key, all: true };
      const held = options?.localOnly ? await store.localQuery(q) : await store.query(q);
      return held.some((r) => BigInt(r.header.at) > since) ? undefined : newest.word;
    },
  };
}
