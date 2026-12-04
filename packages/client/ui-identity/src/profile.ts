import { type CardAvatar, Cards, cardAvatarSchema, isReadingBody, isStandIn, readV02, SITE_NAME, standIn } from "@pol/app-kit";
import type { AppStore } from "@pol/contract/app";
import type { KeptFile } from "@pol/contract/files";
import { domain } from "@pol/locale/words";
import { isValueMap, type ValueMap } from "@pol/zu";
import { NAME_TYPE } from "./create.ts";
import type { NameCheck } from "./model.ts";

const CARD_TYPE = "site/card";
const CARD_KEY = "card";
const tId = domain("pol-identity");

interface ProfileFiles {
  put(bytes: Uint8Array, type: string): Promise<KeptFile>;
}

interface ProfileGarden {
  find(name: string): Promise<string | undefined>;
  forget(did: string): void;
}

interface ProfileEnv {
  readonly did: () => string | undefined;
  readonly city: () => string;
  readonly currentHandle: () => string | null;
  readonly store: () => AppStore | undefined;
  readonly files: () => ProfileFiles | undefined;
  readonly garden: () => ProfileGarden | undefined;
  readonly refresh: () => Promise<void>;
}

interface CardProfile {
  readonly nickname: string | null;
  readonly avatar: CardAvatar | null;
}

/** Actions for reading and updating a person's display nickname, avatar, and `@handle` in Settings. */
export interface ProfileModel {
  readCard(did: string): Promise<CardProfile>;
  saveNickname(nickname: string): Promise<void>;
  saveAvatar(bytes: Uint8Array, mime: string): Promise<void>;
  clearAvatar(): Promise<void>;
  checkHandle(want: string): Promise<NameCheck>;
  saveHandle(want: string): Promise<void>;
}

interface StoredCardState {
  readonly hasOwn: boolean;
  readonly base: ValueMap;
}

function cleanBaseMap(raw: unknown): ValueMap {
  if (!isValueMap(raw)) return {};
  const { v02: _v02, ...rest } = raw;
  return rest;
}

function extractCardProfile(raw: ValueMap | undefined): CardProfile {
  if (!raw) return { nickname: null, avatar: null };
  const name = typeof raw.name === "string" && raw.name.trim() !== "" ? raw.name.trim() : null;
  const avatar = cardAvatarSchema.is(raw.avatar) ? raw.avatar : null;
  return { nickname: name, avatar };
}

function hasRemainingCardFields(body: ValueMap): boolean {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (name !== "") return true;
  if (body.avatar !== undefined) return true;
  const bio = typeof body.bio === "string" ? body.bio.trim() : "";
  if (bio !== "") return true;
  if (Array.isArray(body.links) && body.links.length > 0) return true;
  if (typeof body.direction === "string" && body.direction.trim() !== "") return true;
  if (Array.isArray(body.blocks) && body.blocks.length > 0) return true;
  return false;
}

function buildCardBody(base: ValueMap, updates: { readonly name?: string; readonly avatar?: CardAvatar | null }): ValueMap {
  const prevName = typeof base.name === "string" ? base.name : "";
  const nextName = updates.name !== undefined ? updates.name : prevName;
  const bio = typeof base.bio === "string" ? base.bio : "";
  const links = Array.isArray(base.links) ? base.links : [];
  const nextAvatar =
    updates.avatar !== undefined ? (updates.avatar ?? undefined) : cardAvatarSchema.is(base.avatar) ? base.avatar : undefined;
  const { name: _n, bio: _b, links: _l, avatar: _a, v02: _v, ...extra } = base;
  return {
    ...extra,
    name: nextName,
    bio,
    links,
    ...(nextAvatar !== undefined ? { avatar: nextAvatar } : {}),
  };
}

async function loadStoredCard(store: AppStore, city: string, did: string): Promise<StoredCardState> {
  const held = await store.query({ by: did, to: city, type: CARD_TYPE, key: CARD_KEY });
  const own = held
    .filter((r) => r.header.by === did && r.header.key === CARD_KEY && !(r.header.by === city && isReadingBody(r.body)))
    .sort((a, b) => Number(b.header.at) - Number(a.header.at))[0];
  if (own) return { hasOwn: true, base: cleanBaseMap(own.body) };
  const v02 = await readV02(store, city, [CARD_TYPE]);
  const linkedOld = isStandIn(did) ? undefined : v02.links.old(did);
  const oldId = isStandIn(did) ? did : linkedOld === undefined ? undefined : standIn(linkedOld);
  const archived = oldId === undefined ? undefined : v02.of(Cards).find((c) => c.by === oldId);
  return { hasOwn: false, base: archived ? cleanBaseMap(archived.body) : {} };
}

/** Creates the identity profile model managing `site/card` (nickname + avatar) and `garden/name` (`@handle`). */
export function profileModel(env: ProfileEnv): ProfileModel {
  const requireWriteTarget = (): { readonly store: AppStore; readonly did: string; readonly city: string } => {
    const store = env.store();
    const did = env.did();
    const city = env.city();
    if (!store || !did || city === "") throw new Error(tId("There’s no identity on this device yet."));
    return { store, did, city };
  };

  const writeOrRemoveCard = async (store: AppStore, city: string, hadOwn: boolean, next: ValueMap): Promise<void> => {
    if (!hasRemainingCardFields(next)) {
      if (hadOwn) await store.remove({ type: CARD_TYPE, key: CARD_KEY, to: city });
      return;
    }
    await store.write({ type: CARD_TYPE, key: CARD_KEY, to: city, body: next });
  };

  return {
    async readCard(did) {
      const store = env.store();
      const city = env.city();
      if (!store || !did || city === "") return { nickname: null, avatar: null };
      const { base } = await loadStoredCard(store, city, did);
      return extractCardProfile(Object.keys(base).length > 0 ? base : undefined);
    },

    async saveNickname(nickname) {
      const { store, did, city } = requireWriteTarget();
      const clean = nickname.trim().slice(0, 40);
      const { hasOwn, base } = await loadStoredCard(store, city, did);
      const next = buildCardBody(base, { name: clean });
      await writeOrRemoveCard(store, city, hasOwn, next);
      await env.refresh();
    },

    async saveAvatar(bytes, mime) {
      const { store, did, city } = requireWriteTarget();
      const files = env.files();
      if (!files) throw new Error(tId("Couldn’t save avatar"));
      const kept = await files.put(bytes, mime);
      const { hasOwn, base } = await loadStoredCard(store, city, did);
      const avatar: CardAvatar = {
        file: { hash: kept.cid, mime: kept.type, size: kept.size, blob: kept.ref },
      };
      const next = buildCardBody(base, { avatar });
      await writeOrRemoveCard(store, city, hasOwn, next);
      await env.refresh();
    },

    async clearAvatar() {
      const { store, did, city } = requireWriteTarget();
      const { hasOwn, base } = await loadStoredCard(store, city, did);
      const next = buildCardBody(base, { avatar: null });
      await writeOrRemoveCard(store, city, hasOwn, next);
      await env.refresh();
    },

    async checkHandle(want) {
      const clean = want.trim().toLowerCase();
      if (!SITE_NAME.test(clean)) return "bad";
      if (clean === env.currentHandle()) return "free";
      const garden = env.garden();
      if (!garden) return "unknown";
      const holder = await garden.find(clean).then(
        (found) => found,
        () => null,
      );
      if (holder === null) return "unknown";
      const me = env.did();
      return holder !== undefined && holder !== me ? "taken" : "free";
    },

    async saveHandle(want) {
      const { store, did, city } = requireWriteTarget();
      const clean = want.trim().toLowerCase();
      if (!SITE_NAME.test(clean)) {
        throw Object.assign(new Error(tId("2 to 32 characters: lowercase letters, numbers and hyphens")), { word: "bad" });
      }
      const previous = env.currentHandle();
      if (clean === previous) return;
      await store.write({ type: NAME_TYPE, key: clean, to: city, body: {}, confirmed: true });
      if (previous && previous !== clean) {
        await store.remove({ type: NAME_TYPE, key: previous, to: city }).catch(() => undefined);
      }
      env.garden()?.forget(did);
      await env.refresh();
    },
  };
}
