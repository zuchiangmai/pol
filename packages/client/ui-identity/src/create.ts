import { SEAT_CLAIM_TYPE, SITE_NAME } from "@pol/app-kit";
import { identityOf } from "@pol/contract/identity";
import { domain } from "@pol/locale/words";
import {
  authorize,
  bodyCid,
  createGenesis,
  decode,
  deriveInitialVault,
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
  type ValueMap,
} from "@pol/zu";
import type { Held } from "./keys.ts";
import type { IdentityConfig, MakeFailure, NameCheck } from "./model.ts";
import type { PersonModel } from "./person.ts";

/** 新建身份 takes the person's name in the city (garden/name), a type its row is granted (packages/bundle-page). */
export const NAME_TYPE = "garden/name";
/** 新建身份 writes the person's initial display nickname to their city card (site/card) when filled in. */
export const CARD_TYPE = "site/card";

const MAX_NICKNAME = 40;
export const cleanNickname = (raw: string | undefined): string => (raw ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_NICKNAME);

const tId = domain("pol-identity");

const HELD_TRIES = 12;
const HELD_MS = 500;

/** What 新建身份 reaches: the keys, the city's names, the device's store, the kernel's keys, the directory. */
export interface CreateEnv {
  readonly load: () => Promise<Held | undefined>;
  readonly save: (held: Held) => Promise<void>;
  readonly committed?: ((did: string) => void) | undefined;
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
    | ((record: { type: string; key: string; to: string; body: ValueMap; confirmed: true }) => Promise<unknown>)
    | undefined;
  /**
   * Direct HTTP delivery to the city's zu-recs when adding a second account while another account's store is mounted,
   * so the new identity's name record never touches the previous account's local store or signing service.
   */
  readonly postRecords?: (body: Uint8Array) => Promise<Uint8Array>;
  /** The DID this page's stores were booted for; when another identity is made, its name goes via `postRecords`. */
  readonly bootedDid?: () => string | undefined;
  /** The reserved visa held on this device for the city, while no one has claimed it: its name and its claim's key and code. */
  readonly seat?: () => { readonly name: string; readonly key: string; readonly code: Uint8Array } | undefined;
  /** Unlocks an identity in the kernel's keys. */
  readonly unlock: (did: string, secret: Uint8Array, vault?: Uint8Array, recoveryAge?: string) => void;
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
  make(name: string, progress?: (phase: MakePhase) => void, adding?: boolean, nickname?: string): Promise<string>;
}

/** Whether a handle has the form of one: 2 to 32 lower-case letters, digits and -, not starting or ending with -. */
export const isHandle = (name: string): boolean => SITE_NAME.test(name);

const isUnsavedNew = (held: Held | undefined): held is Held =>
  held !== undefined && held.rotation !== undefined && held.saved === undefined;

interface PendingGenesis {
  readonly secret: Uint8Array;
  readonly rotationSecret: Uint8Array;
}

export function createModel(env: CreateEnv): CreateModel {
  const wait = env.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let pendingAddDid: string | undefined;
  let pendingGenesis: PendingGenesis | undefined;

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

  const seatFor = (name: string): { readonly key: string; readonly code: Uint8Array } | undefined => {
    const seat = env.seat?.();
    return seat?.name === name ? seat : undefined;
  };

  async function post(recs: Awaited<ReturnType<typeof signRecord>>[], blocks: Record<string, ValueMap>): Promise<string | undefined> {
    const send = env.postRecords;
    if (!send) throw new Error(tId("Couldn’t claim this name"));
    const first = recs[0];
    const cid = first ? recordCid(first).toString() : "";
    const answer = decode(await send(encode({ recs, blocks }).slice()));
    const stat = isValueMap(answer) && isValueMap(answer.stat) ? answer.stat[cid] : undefined;
    return stat === "ok" || stat === "want" ? undefined : typeof stat === "string" ? stat : "";
  }

  async function deliverDirect(me: Held, name: string, nick: string): Promise<void> {
    if (!env.postRecords) throw new Error(tId("Couldn’t claim this name"));
    const signer = secretKeySigner(me.secret);
    const seat = seatFor(name);
    if (seat) {
      const claim: ValueMap = { code: seat.code };
      const claimCid = bodyCid(claim);
      const header = await signRecord(
        { by: me.did, to: env.city, type: SEAT_CLAIM_TYPE, key: seat.key, at: Date.now(), body: claimCid },
        signer,
      );
      await post([header], { [claimCid.toString()]: claim });
    }
    const empty: ValueMap = {};
    const nameBodyCid = bodyCid(empty);
    const at = Date.now();
    const nameHeader = await signRecord({ by: me.did, to: env.city, type: NAME_TYPE, key: name, at, body: nameBodyCid }, signer);
    const recs = [nameHeader];
    const blocks: Record<string, ValueMap> = { [nameBodyCid.toString()]: empty };
    if (nick !== "") {
      const cardBody: ValueMap = { name: nick, bio: "", links: [] };
      const cardBodyCid = bodyCid(cardBody);
      const cardHeader = await signRecord(
        { by: me.did, to: env.city, type: CARD_TYPE, key: "card", at: at + 1, body: cardBodyCid },
        signer,
      );
      recs.push(cardHeader);
      blocks[cardBodyCid.toString()] = cardBody;
    }
    const word = await post(recs, blocks);
    if (word !== undefined) throw Object.assign(new Error(word || tId("Couldn’t claim this name")), word ? { word } : {});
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
        pendingGenesis = undefined;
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
      if (seatFor(name)) return "free";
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

    async make(name, progress, adding = false, nickname) {
      const { directory, dev, host } = env.config;
      const nick = cleanNickname(nickname);
      let createdDid: string | undefined;
      let notified = false;
      try {
        let me = await currentUnnamed(adding);
        if (!me) {
          progress?.("keys");
          pendingGenesis ??= {
            secret: randomSecretKey(),
            rotationSecret: randomRotationSecret("p256"),
          };
          const { secret, rotationSecret } = pendingGenesis;
          const devHandle = `${name}.localhost`;
          const { did, op } = await createGenesis({
            rotation: rotationKey("p256", rotationSecret),
            zuKeys: [toMultikey(publicKeyOf(secret))],
            handles: dev ? [devHandle] : [],
          });
          progress?.("directory");
          await submitOperation(directory, did, op, env.fetch);
          if (dev) {
            const url = `${host}/.well-known/dev-handle`;
            await (env.fetch ?? fetch)(url, {
              method: "POST",
              body: devHandle,
              headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
            });
          }
          const vault = await deriveInitialVault(did, rotationSecret);
          me = {
            did,
            secret,
            vault,
            rotation: { curve: "p256", secret: rotationSecret },
            ...(env.city !== "" ? { homeCity: env.city } : {}),
          };
          createdDid = did;
          if (adding) pendingAddDid = did;
          await env.save(me);
          pendingGenesis = undefined;
          const booted = env.bootedDid?.();
          if (booted === undefined || booted === did) env.unlock(did, secret, vault);
          await env.person.readKeys();
          env.committed?.(did);
          notified = true;
        }
        progress?.("name");
        const booted = env.bootedDid?.();
        if (booted !== undefined && booted !== me.did && env.postRecords) {
          await deliverDirect(me, name, nick);
        } else {
          const write = env.write();
          if (!write) throw new Error(tId("Couldn’t claim this name"));
          const seat = seatFor(name);
          if (seat) {
            await write({ type: SEAT_CLAIM_TYPE, key: seat.key, to: env.city, body: { code: seat.code }, confirmed: true }).catch(
              () => undefined,
            );
          }
          await write({ type: NAME_TYPE, key: name, to: env.city, body: {}, confirmed: true });
          if (nick !== "") {
            await write({
              type: CARD_TYPE,
              key: "card",
              to: env.city,
              body: { name: nick, bio: "", links: [] },
              confirmed: true,
            });
          }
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
        if (!notified) env.committed?.(me.did);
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
  (did: string, secret: Uint8Array, vault?: Uint8Array, recoveryAge?: string): void =>
    keys?.load(identityOf(did, secret, vault, recoveryAge));
