// 新建身份: a handle, then the identity (zumind 0161). The handle is the
// person's name in this city (garden/name, which anyone may take), so the
// identity is readable from its first moment; then the recovery key is saved
// (/new/key). A device left part-way with an unnamed unsaved identity takes
// only the name; when an established account is already signed in (or the
// person explicitly adds another account), a brand-new identity is created
// alongside the existing ones in the keyring.

import { SITE_NAME } from "@pol/app-kit";
import { identityOf } from "@pol/contract/identity";
import { domain } from "@pol/locale/words";
import {
  authorize,
  bodyCid,
  createGenesis,
  decode,
  encode,
  isValueMap,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  toMultikey,
} from "@pol/zu";
import type { Held } from "./keys.ts";
import type { IdentityConfig, MakeFailure, NameCheck } from "./model.ts";
import type { PersonModel } from "./person.ts";

/** 新建身份 takes the person's name in the city (garden/name), a type its row is granted alone (packages/bundle-page). */
export const NAME_TYPE = "garden/name";

const tId = domain("pol-identity");

/** How often, and how long apart, the city is asked whether a name just written is the person's. */
const HELD_TRIES = 12;
const HELD_MS = 500;

/** What 新建身份 reaches: the keys, the city's names, the device's store, the kernel's keys, the directory. */
export interface CreateEnv {
  readonly load: () => Promise<Held | undefined>;
  readonly save: (held: Held) => Promise<void>;
  readonly person: Pick<PersonModel, "refresh" | "readKeys" | "person">;
  /** The city's names (ctx.garden); undefined without the garden row. */
  readonly garden: () =>
    | {
        find(name: string): Promise<string | undefined>;
        mine(): Promise<{ readonly name: string | null } | undefined>;
        forget(did: string): void;
      }
    | undefined;
  /** Writes a record and waits for the host's word (ctx.store); undefined without a store. */
  readonly write: () =>
    | ((record: { type: string; key: string; to: string; body: Record<string, never>; confirmed: true }) => Promise<unknown>)
    | undefined;
  /**
   * Direct HTTP delivery to the city's zu-recs when adding a second account while another account's store is mounted,
   * so the new identity's name record never touches the previous account's local store or signing service.
   */
  readonly postRecords?: (body: Uint8Array) => Promise<Uint8Array>;
  /** The DID this page's stores were booted for; when another identity is made, its name goes via `postRecords`. */
  readonly bootedDid?: () => string | undefined;
  /** Unlocks an identity in the kernel's keys. */
  readonly unlock: (did: string, secret: Uint8Array) => void;
  /** The city the name is written to. */
  readonly city: string;
  readonly config: IdentityConfig;
  readonly fetch?: typeof fetch;
  readonly wait?: (ms: number) => Promise<void>;
}

/** How far `make` is: the keys being made here, the identity being registered in the directory, the name being taken. */
export type MakePhase = "keys" | "directory" | "name";

export interface CreateModel {
  /**
   * Where the page leads instead of its form, or undefined to show the form: an unfinished unsaved identity that
   * already took its name goes straight to `/new/key` unless `adding` explicitly asks to make another account.
   */
  opening(adding?: boolean): Promise<string | undefined>;
  /** Whether a handle can be taken; empty is not asked. */
  check(name: string, adding?: boolean): Promise<NameCheck>;
  /**
   * Makes a new identity (or finishes naming an unnamed unsaved identity left here part-way), takes the name and waits
   * for the city's word on it; returns where to go next ("/new/key" while the recovery key is unsaved, else "/").
   */
  make(name: string, progress?: (phase: MakePhase) => void, adding?: boolean): Promise<string>;
}

/** Whether a handle has the form of one: 2 to 32 lower-case letters, digits and -, not starting or ending with -. */
export const isHandle = (name: string): boolean => SITE_NAME.test(name);

/** True only for an identity created on this device whose recovery key has not been saved yet. */
const isUnsavedNew = (held: Held | undefined): held is Held =>
  held !== undefined && held.rotation !== undefined && held.saved === undefined;

export function createModel(env: CreateEnv): CreateModel {
  const wait = env.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /** An identity created during an `adding` flow that still needs its name if the first name attempt failed. */
  let pendingAddDid: string | undefined;

  const next = (): string => (env.person.person.getSnapshot()?.recovery === "unsaved" ? "/new/key" : "/");

  async function currentUnnamed(adding: boolean): Promise<Held | undefined> {
    const held = await env.load();
    if (!isUnsavedNew(held)) return undefined;
    if (adding && held.did !== pendingAddDid) return undefined;
    if (held.name) return undefined;
    const named = await env
      .garden()
      ?.mine()
      .catch(() => undefined);
    return named?.name ? undefined : held;
  }

  async function deliverDirect(me: Held, name: string): Promise<void> {
    const post = env.postRecords;
    if (!post) throw new Error(tId("无法取名字"));
    const empty: Record<string, never> = {};
    const bCid = bodyCid(empty);
    const header = await signRecord(
      { by: me.did, to: env.city, type: NAME_TYPE, key: name, at: Date.now(), body: bCid },
      secretKeySigner(me.secret),
    );
    const cid = recordCid(header).toString();
    const raw = await post(encode({ recs: [header], blocks: { [bCid.toString()]: empty } }).slice());
    const answer = decode(raw);
    const stat = isValueMap(answer) && isValueMap(answer.stat) ? answer.stat[cid] : undefined;
    if (stat !== "ok" && stat !== "want") {
      const word = typeof stat === "string" ? stat : undefined;
      throw Object.assign(new Error(word ?? tId("无法取名字")), word ? { word } : {});
    }
  }

  async function nameHeld(name: string, did: string): Promise<void> {
    const garden = env.garden();
    if (!garden) return;
    for (let i = 0; i < HELD_TRIES; i++) {
      const holder = await garden.find(name).catch(() => undefined);
      if (holder === did) break;
      if (holder !== undefined) throw Object.assign(new Error("deny"), { word: "deny" });
      await wait(HELD_MS);
    }
    garden.forget(did);
  }

  return {
    async opening(adding = false) {
      if (adding) {
        pendingAddDid = undefined;
        return undefined;
      }
      const held = await env.load();
      if (!isUnsavedNew(held)) return undefined;
      if (held.name) return "/new/key";
      const named = await env
        .garden()
        ?.mine()
        .catch(() => undefined);
      return named?.name ? "/new/key" : undefined;
    },

    async check(name, adding = false) {
      if (!SITE_NAME.test(name)) return "bad";
      const holder = await env
        .garden()
        ?.find(name)
        .then(
          (did) => did,
          () => null,
        );
      if (holder === null) return "unknown";
      const unnamed = await currentUnnamed(adding);
      return holder !== undefined && holder !== unnamed?.did ? "taken" : "free";
    },

    async make(name, progress, adding = false) {
      const { directory, dev, host } = env.config;
      let createdDid: string | undefined;
      try {
        let me = await currentUnnamed(adding);
        if (!me) {
          progress?.("keys");
          const secret = randomSecretKey();
          const rotationSecret = randomRotationSecret("p256");
          const devHandle = `${name}.localhost`;
          const { did, op } = await createGenesis({
            rotation: rotationKey("p256", rotationSecret),
            zuKeys: [toMultikey(publicKeyOf(secret))],
            handles: dev ? [devHandle] : [],
          });
          progress?.("directory");
          await submitOperation(directory, did, op);
          if (dev) {
            const url = `${host}/.well-known/dev-handle`;
            await (env.fetch ?? fetch)(url, {
              method: "POST",
              body: devHandle,
              headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
            });
          }
          me = {
            did,
            secret,
            rotation: { curve: "p256", secret: rotationSecret },
            ...(env.city !== "" ? { homeCity: env.city } : {}),
          };
          createdDid = did;
          if (adding) pendingAddDid = did;
          await env.save(me);
          const booted = env.bootedDid?.();
          if (booted === undefined || booted === did) env.unlock(did, secret);
          await env.person.readKeys();
        }
        progress?.("name");
        const booted = env.bootedDid?.();
        if (booted !== undefined && booted !== me.did && env.postRecords) {
          await deliverDirect(me, name);
        } else {
          const write = env.write();
          if (!write) throw new Error(tId("无法取名字"));
          await write({ type: NAME_TYPE, key: name, to: env.city, body: {}, confirmed: true });
        }
        await nameHeld(name, me.did);
        await env.save({
          ...me,
          name,
          ...(env.city !== ""
            ? {
                homeCity: me.homeCity ?? env.city,
                profiles: { ...(me.profiles ?? {}), [env.city]: { name } },
              }
            : {}),
        });
        pendingAddDid = undefined;
        await env.person.refresh();
        return next();
      } catch (err) {
        const current = await env.load();
        const made = createdDid !== undefined || current !== undefined;
        const word = (err as { word?: unknown } | null)?.word;
        const failure: MakeFailure = {
          made,
          word: typeof word === "string" ? word : undefined,
          why: err instanceof Error ? err.message : String(err),
        };
        throw Object.assign(new Error(failure.why), failure);
      }
    },
  };
}

/** The kernel's unlock of an identity, as the row gives it to 新建身份 and 找回 (identityOf). */
export const unlockWith =
  (keys: { load(identity: ReturnType<typeof identityOf>): void } | undefined) =>
  (did: string, secret: Uint8Array): void =>
    keys?.load(identityOf(did, secret));
