// Whether the directory still has the identity on this device,
// `ctx.registration`.
//
// A host keeps a record only when it can read the signer's keys from the
// did:zu directory (PLC). A directory that lost an identity (restored from an
// older copy; a test directory emptied) leaves the device signing records the
// host answers "bad" to, one after another, with nothing on the page to say
// why. So the device asks the directory about its own DID when the page
// opens, when the keys are unlocked, when the way to the host is back, and
// when the host turns down a record of the person's as "bad":
//
//   there          nothing to do, nothing to say;
//   cannot ask     no conclusion: what was known stands, and it asks again
//                  later (`againIn`);
//   missing        the identity is registered again. A did:zu is the hash of
//                  its signed genesis, and the signature is deterministic, so
//                  the recovery key and this device's Zu key make the same
//                  genesis again (@pol/zu `genesisOf`). When the device still
//                  holds the recovery key (`registration/recovery-key`: the
//                  page's key store, while the person has not saved it) it
//                  does so by itself, "registering"; when it does not, it is
//                  "unregistered" until the person gives the key (`register`).
//
// While the identity is missing the queue is held (sync.ts `sync/held`): what
// the person writes waits as it does with no network, and nothing is refused.
// Records the host turned down as "bad" before the device knew wait again
// with them, and all go out once the identity is registered. A request that
// was on its way when the queue was held, or when the identity came back, may
// still be answered "bad" afterwards: such a record waits again too, once.
//
// A DID the directory has, with another Zu key than this device's (the person
// recovered on another device), is "there": that this device signs nothing
// the host keeps then is not this service's to say yet.

import { field, fields } from "@pol/boot/config";
import { refusal } from "@pol/contract/refusal";
import type { Source } from "@pol/contract/source";
import { genesisOf, type PlcOperation, recordCid, rotationKey, submitOperation } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

/** The recovery key of a did:zu (its rotation key), as the page's key store keeps it. */
export interface RecoveryKey {
  readonly curve: "p256" | "k256";
  readonly secret: Uint8Array;
}

/**
 * How the identity on this device stands with the directory: "unknown" before the directory has answered (and with
 * no identity, or one that is not a did:zu), "registering" while it is being put back, "unregistered" when only the
 * person can put it back.
 */
export type RegistrationState = "unknown" | "registered" | "registering" | "unregistered";

export interface RegistrationStatus {
  readonly state: RegistrationState;
}

/** What the person reads when the key they gave does not make this identity (the page's sentence for a key that does not belong). */
export const NO_MATCH = "恢复密钥不匹配";
/** What the person reads when the directory did not take the registration. */
export const NO_PLC = "无法连接到 PLC。这一步需要联网。";
/** What the person reads when there is no identity on this device to register. */
export const NO_IDENTITY = "要先登录。";

declare module "cordis" {
  interface Context {
    registration: RegistrationService;
  }
  interface Events {
    /** A run event: what `ctx.registration.status()` says has changed. */
    "registration/status"(): void;
    /** A run event: something the person did needs the identity registered, and only they can do it (`need`): the page asks them for the recovery key. */
    "registration/needed"(): void;
    /**
     * A capability event: a plugin that knows another way whether the directory has a DID answers with a promise of
     * "there" or "missing" (rejected: it could not be asked); undefined leaves it to the directory.
     */
    "registration/ask"(did: string): Promise<"there" | "missing"> | undefined;
    /**
     * A capability event: a plugin that keeps the recovery key of the identity on this device (the page's key store,
     * while the person has not saved it elsewhere) answers with a promise of it, or of undefined when it keeps none.
     */
    "registration/recovery-key"(did: string): Promise<RecoveryKey | undefined> | undefined;
    /** A capability event: a plugin that reaches the directory another way gives it a genesis; undefined leaves it to the directory. */
    "registration/submit"(did: string, genesis: PlcOperation): Promise<void> | undefined;
  }
}

/**
 * For this long after the identity is back in the directory, a record of the person's the host answers "bad" to was
 * given to it before then: it is given once more.
 */
const STRAGGLER_MS = 60_000;

export interface RegistrationConfig {
  /** The directory is not asked again because the host turned a record down sooner than this after it was last asked. */
  readonly recheckMs: number;
}

/**
 * How long until the directory is asked again after it could not be asked, or did not take a registration:
 * `tries` is how many times in a row that has happened (0 the first time).
 */
export function againIn(tries: number): number {
  // Soon at first, for a directory that only stumbled; then twice as long each time, so that the devices of a whole
  // city do not all keep asking a directory that is down; and never longer than five minutes, so that a page left
  // open finds the directory back without being opened again.
  return Math.min(5_000 * 2 ** Math.min(tries, 10), 300_000);
}

export class RegistrationService extends Service {
  static readonly about = {
    title: "身份注册",
    summary: "问 PLC 这台设备的身份还在不在；不在时重新注册，注册好之前不往城里发",
    version: VERSION,
  };

  static readonly inject = ["keys", "store"];

  static readonly Config = fields<RegistrationConfig>({
    recheckMs: field.integer(0, 3_600_000, 30_000),
  });

  private readonly config: RegistrationConfig;
  /** The context this service was made in: its events and its work belong to it, not to a caller. */
  private readonly home: Context;
  // One object for what changes, so that a call made for another plugin reads and writes the same state.
  private readonly w = {
    status: { state: "unknown" } as RegistrationStatus,
    /** The DID the status is of. */
    did: undefined as string | undefined,
    running: undefined as Promise<void> | undefined,
    again: false,
    /** How many times in a row the directory could not be asked, or did not take a registration. */
    tries: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    askedAt: 0,
    /** When the identity came back to the directory after this page had found it missing. */
    backAt: undefined as number | undefined,
    /** Records given to the host once more since then, each once. */
    given: new Set<string>(),
    stopped: false,
  };

  constructor(ctx: Context, config: RegistrationConfig) {
    super(ctx, "registration");
    this.home = ctx;
    this.config = config;
    ctx.on("sync/held", () => {
      const { state } = this.w.status;
      return state === "unregistered" || state === "registering" ? state : undefined;
    });
    ctx.on("keys/loaded", () => void this.check());
    ctx.on("link/state", (state) => {
      if (state === "up") void this.check();
    });
    // "bad" for a record of the person's own is what a host says of a signer it cannot find.
    ctx.on("sync/refused", (header, word) => {
      const did = this.home.keys.did();
      if (word !== "bad" || did === undefined || header.by !== did) return;
      const { state } = this.w.status;
      // On its way when the queue was held: it waits again with the rest. Nothing is sent while held, so this ends.
      if (state === "unregistered" || state === "registering") void this.waitAgain(did).catch(() => undefined);
      else if (this.w.backAt !== undefined && Date.now() - this.w.backAt < STRAGGLER_MS) void this.oncemore(header).catch(() => undefined);
      else this.doubt();
    });
    // The same word for a write that still waited for it: that record is forgotten and its writer told, so there
    // is nothing to put back; the directory is asked all the same.
    ctx.on("store/refused", (header, word) => {
      if (word === "bad" && header.by === this.home.keys.did() && this.w.status.state !== "unregistered") this.doubt();
    });
    ctx.effect(() => {
      void this.check();
      return () => {
        this.w.stopped = true;
        clearTimeout(this.w.timer);
        // The queue this service held goes on without it.
        this.w.status = { state: "unknown" };
        ctx.emit("sync/go");
      };
    }, "registration");
  }

  /** The host could not find the signer of a record of the person's: the directory is asked, unless it just was. */
  private doubt(): void {
    if (Date.now() - this.w.askedAt >= this.config.recheckMs) void this.check();
  }

  /**
   * Something the person did needs the identity registered (a press on 身份未注册, a button that needs the city's
   * answer): whoever can ask them for the recovery key is told. Nothing when the identity is not theirs to put back.
   */
  need(): void {
    if (this.w.status.state === "unregistered") this.home.emit("registration/needed");
  }

  /** How the identity on this device stands with the directory; the same object until it changes. */
  status(): RegistrationStatus {
    return this.w.status;
  }

  /**
   * The same as a source (the contract's Source), for an interface plugin to hand its components as it is
   * (`inject: () => ({ hooks: { registration: ctx.registration.source } })` gives them `useRegistration`).
   */
  readonly source: Source<RegistrationStatus> = {
    getSnapshot: () => this.w.status,
    subscribe: (listener) => {
      const off = this.home.on("registration/status", listener);
      return () => void off();
    },
  };

  /**
   * Asks the directory about the identity on this device, and puts it back when it is missing and the device holds
   * what that takes. Resolves once that is done or could not be done now; one asking at a time, and one asked for
   * while another runs is run after it.
   */
  check(): Promise<void> {
    this.w.again = true;
    this.w.running ??= (async () => {
      try {
        while (this.w.again && !this.w.stopped) {
          this.w.again = false;
          await this.once();
        }
      } catch (err) {
        this.home.logger("registration").warn(err);
      } finally {
        this.w.running = undefined;
      }
    })();
    return this.w.running;
  }

  /**
   * Registers the identity on this device again with the recovery key the person gave. Throws a sentence for them
   * when the key does not make this identity (NO_MATCH) or the directory did not take it (NO_PLC).
   */
  async register(key: RecoveryKey): Promise<void> {
    const did = this.home.keys.did();
    if (did === undefined) throw refusal(NO_IDENTITY);
    const genesis = await this.genesis(did, key);
    if (!genesis) throw refusal(NO_MATCH);
    const was = this.w.status.state;
    this.set(did, "registering");
    if (await this.submit(did, genesis)) {
      await this.back(did);
      return;
    }
    // Not taken: it may be there all the same (another device of theirs was first), so the directory is asked.
    this.set(did, was === "registered" || was === "unknown" ? "unregistered" : was);
    await this.check();
    if (this.w.status.state !== "registered") throw refusal(NO_PLC);
  }

  private async once(): Promise<void> {
    const did = this.home.keys.did();
    // No identity here, or one the did:zu directory does not keep (did:web, in development).
    if (did === undefined || !did.startsWith("did:zu:")) {
      this.set(did, "unknown");
      return;
    }
    if (did !== this.w.did) this.set(did, "unknown");
    this.w.askedAt = Date.now();
    const answer = await this.ask(did);
    if (this.w.stopped || did !== this.home.keys.did()) return;
    if (answer === undefined) {
      this.later();
      return;
    }
    if (answer === "there") {
      this.settled(did);
      return;
    }
    const key = await this.home.bail("registration/recovery-key", did)?.catch(() => undefined);
    const genesis = key && (await this.genesis(did, key));
    // Held from here on, and only then: what was turned down as "bad" waits again instead of being refused again.
    this.set(did, genesis ? "registering" : "unregistered");
    await this.waitAgain(did);
    if (!genesis) return;
    if (await this.submit(did, genesis)) await this.back(did);
    else this.later();
  }

  /** The identity is in the directory again: what the host turned down meanwhile waits once more, then the queue goes. */
  private async back(did: string): Promise<void> {
    this.w.backAt = Date.now();
    await this.waitAgain(did);
    this.settled(did);
  }

  /** The directory has the identity: the queue goes, and nothing waits to be asked again. */
  private settled(did: string): void {
    this.w.tries = 0;
    clearTimeout(this.w.timer);
    this.w.timer = undefined;
    this.set(did, "registered");
  }

  private set(did: string | undefined, state: RegistrationState): void {
    this.w.did = did;
    if (this.w.status.state === state) return;
    this.w.status = { state };
    this.home.emit("registration/status");
    // Whether the queue is held has changed with it.
    this.home.emit("sync/go");
  }

  /** Asks again after a while, when asking or registering did not get through. */
  private later(): void {
    if (this.w.stopped || this.w.timer !== undefined) return;
    this.w.timer = setTimeout(
      () => {
        this.w.timer = undefined;
        void this.check();
      },
      againIn(this.w.tries++),
    );
  }

  private async ask(did: string): Promise<"there" | "missing" | undefined> {
    try {
      const told = this.home.bail("registration/ask", did);
      if (told !== undefined) return await told;
      const res = await fetch(`${this.home.store.directory.replace(/\/$/, "")}/${did}`, { headers: { accept: "application/json" } });
      // 410: an identity its owner ended. It is there, and ended; nothing to register again.
      if (res.ok || res.status === 410) return "there";
      return res.status === 404 ? "missing" : undefined;
    } catch {
      return undefined;
    }
  }

  private async submit(did: string, genesis: PlcOperation): Promise<boolean> {
    try {
      const told = this.home.bail("registration/submit", did, genesis);
      if (told !== undefined) await told;
      else await submitOperation(this.home.store.directory, did, genesis);
      return true;
    } catch (err) {
      this.home.logger("registration").debug(err);
      return false;
    }
  }

  /** The genesis these keys make, when it is this identity's. */
  private async genesis(did: string, key: RecoveryKey): Promise<PlcOperation | undefined> {
    const pub = this.home.keys.pub();
    if (pub === undefined) return undefined;
    try {
      return await genesisOf(did, rotationKey(key.curve, key.secret), pub);
    } catch {
      // not a key on its curve
      return undefined;
    }
  }

  /** Gives the host once more a record it answered "bad" to just after the identity came back. */
  private async oncemore(header: Parameters<typeof recordCid>[0]): Promise<void> {
    const id = recordCid(header).toString();
    if (this.w.given.has(id)) return;
    this.w.given.add(id);
    await this.home.store.queueAll([id]);
    this.home.emit("sync/go");
  }

  /** Puts back in the queue what the host turned down as "bad" from this identity: it could not find the signer. */
  private async waitAgain(did: string): Promise<void> {
    const store = this.home.store;
    await store.ready();
    const ids = store
      .refused()
      .filter(({ entry, word }) => word === "bad" && entry.header.by === did)
      .map(({ entry }) => entry.id);
    if (ids.length > 0) await store.queueAll(ids);
  }
}
