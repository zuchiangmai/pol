// 新建身份: a handle, then the identity (zumind 0161). The handle is the
// person's name in this city (garden/name, which anyone may take), so the
// identity is readable from its first moment; then the recovery key is saved
// (/new/key). A device that already holds an identity with no name, left here
// part-way, only takes the name. Whether a name is free is the city's to say;
// while it cannot be asked, nothing is made: no identity without its name.

import { SITE_NAME } from "@pol/app-kit";
import { identityOf } from "@pol/contract/identity";
import { domain } from "@pol/locale/words";
import {
  authorize,
  createGenesis,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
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
  /** Where the page leads instead of its form, or undefined to show the form: a named identity has nothing to make. */
  opening(): Promise<string | undefined>;
  /** Whether a handle can be taken; empty is not asked. */
  check(name: string): Promise<NameCheck>;
  /**
   * Makes the identity when there is none here, then takes the name and waits for the city's word on it; where to go
   * next ("/new/key" while the recovery key is unsaved, else "/"). Rejects with a MakeFailure. `progress` is told each
   * part as it begins (no keys nor directory for a device that holds an identity already, only the name).
   */
  make(name: string, progress?: (phase: MakePhase) => void): Promise<string>;
}

/** Whether a handle has the form of one: 2 to 32 lower-case letters, digits and -, not starting or ending with -. */
export const isHandle = (name: string): boolean => SITE_NAME.test(name);

export function createModel(env: CreateEnv): CreateModel {
  const wait = env.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const next = (): string => (env.person.person.getSnapshot()?.recovery === "unsaved" ? "/new/key" : "/");

  /**
   * Waits until the city says the name is this person's. A new identity's records can be queued before its link to
   * the city is up, and then the write returns before the host has its word; a name someone else took first is
   * refused here. Gives up waiting after a few seconds: the record is on its way, and the name shows once it arrives.
   */
  async function nameHeld(name: string, did: string): Promise<void> {
    const garden = env.garden();
    if (!garden) return;
    for (let i = 0; i < HELD_TRIES; i++) {
      const holder = await garden.find(name).catch(() => undefined);
      if (holder === did) break;
      if (holder !== undefined) throw Object.assign(new Error("deny"), { word: "deny" });
      await wait(HELD_MS);
    }
    // What garden read of this person while the name was on its way is from before.
    garden.forget(did);
  }

  return {
    async opening() {
      const held = await env.load();
      if (!held) return undefined;
      const named = await env
        .garden()
        ?.mine()
        .catch(() => undefined);
      return named?.name ? next() : undefined;
    },

    async check(name) {
      if (!SITE_NAME.test(name)) return "bad";
      const holder = await env
        .garden()
        ?.find(name)
        .then(
          (did) => did,
          () => null,
        );
      // The city cannot be asked: nothing is made until it can.
      if (holder === null) return "unknown";
      const held = await env.load();
      return holder !== undefined && holder !== held?.did ? "taken" : "free";
    },

    async make(name, progress) {
      const { directory, dev, host } = env.config;
      try {
        let me = await env.load();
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
            // development only: the dev host lets a DID take a .localhost handle on its word
            const url = `${host}/.well-known/dev-handle`;
            await (env.fetch ?? fetch)(url, {
              method: "POST",
              body: devHandle,
              headers: { authorization: await authorize(did, url, secretKeySigner(secret)) },
            });
          }
          me = { did, secret, rotation: { curve: "p256", secret: rotationSecret } };
          await env.save(me);
          env.unlock(did, secret);
          await env.person.readKeys();
        }
        progress?.("name");
        const write = env.write();
        if (!write) throw new Error(tId("无法取句柄"));
        // The host's word is waited for: a name someone else took first is refused here, not later.
        await write({ type: NAME_TYPE, key: name, to: env.city, body: {}, confirmed: true });
        await nameHeld(name, me.did);
        await env.person.refresh();
        return next();
      } catch (err) {
        const made = (await env.load()) !== undefined;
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
