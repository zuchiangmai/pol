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
export const NO_MATCH = "The recovery key doesn’t match.";
/** What the person reads when the directory did not take the registration. */
export const NO_PLC = "Can’t connect to PLC. This step needs an internet connection.";
/** What the person reads when there is no identity on this device to register. */
export const NO_IDENTITY = "Sign in first.";

declare module "cordis" {
  interface Context {
    registration: RegistrationService;
  }
  interface Events {
    "registration/status"(): void;
    "registration/needed"(): void;
    "registration/ask"(did: string): Promise<"there" | "missing"> | undefined;
    "registration/recovery-key"(did: string): Promise<RecoveryKey | undefined> | undefined;
    "registration/submit"(did: string, genesis: PlcOperation): Promise<void> | undefined;
  }
}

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
  return Math.min(5_000 * 2 ** Math.min(tries, 10), 300_000);
}

export class RegistrationService extends Service {
  static readonly about = {
    title: "Identity Registration",
    summary: "Verify this device’s identity on PLC and re-register before syncing to the city",
    version: VERSION,
  };

  static readonly inject = ["keys", "store"];

  static readonly Config = fields<RegistrationConfig>({
    recheckMs: field.integer(0, 3_600_000, 30_000),
  });

  private readonly config: RegistrationConfig;
  private readonly home: Context;
  private readonly w = {
    status: { state: "unknown" } as RegistrationStatus,
    did: undefined as string | undefined,
    running: undefined as Promise<void> | undefined,
    again: false,
    tries: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    askedAt: 0,
    backAt: undefined as number | undefined,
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
    ctx.on("sync/refused", (header, word) => {
      const did = this.home.keys.did();
      if (word !== "bad" || did === undefined || header.by !== did) return;
      const { state } = this.w.status;
      if (state === "unregistered" || state === "registering") void this.waitAgain(did).catch(() => undefined);
      else if (this.w.backAt !== undefined && Date.now() - this.w.backAt < STRAGGLER_MS) void this.oncemore(header).catch(() => undefined);
      else this.doubt();
    });
    ctx.on("store/refused", (header, word) => {
      if (word === "bad" && header.by === this.home.keys.did() && this.w.status.state !== "unregistered") this.doubt();
    });
    ctx.effect(() => {
      void this.check();
      return () => {
        this.w.stopped = true;
        clearTimeout(this.w.timer);
        this.w.status = { state: "unknown" };
        ctx.emit("sync/go");
      };
    }, "registration");
  }

  private doubt(): void {
    if (Date.now() - this.w.askedAt >= this.config.recheckMs) void this.check();
  }

  /**
   * Something the person did needs the identity registered (for example, pressing the unregistered notice or a button
   * that needs the city's answer): whoever can ask them for the recovery key is told. Nothing when the identity is not
   * theirs to put back.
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
    this.set(did, was === "registered" || was === "unknown" ? "unregistered" : was);
    await this.check();
    if (this.w.status.state !== "registered") throw refusal(NO_PLC);
  }

  private async once(): Promise<void> {
    const did = this.home.keys.did();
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
    this.set(did, genesis ? "registering" : "unregistered");
    await this.waitAgain(did);
    if (!genesis) return;
    if (await this.submit(did, genesis)) await this.back(did);
    else this.later();
  }

  private async back(did: string): Promise<void> {
    this.w.backAt = Date.now();
    await this.waitAgain(did);
    this.settled(did);
  }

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
    this.home.emit("sync/go");
  }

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

  private async genesis(did: string, key: RecoveryKey): Promise<PlcOperation | undefined> {
    const pub = this.home.keys.pub();
    if (pub === undefined) return undefined;
    try {
      return await genesisOf(did, rotationKey(key.curve, key.secret), pub);
    } catch {
      return undefined;
    }
  }

  private async oncemore(header: Parameters<typeof recordCid>[0]): Promise<void> {
    const id = recordCid(header).toString();
    if (this.w.given.has(id)) return;
    this.w.given.add(id);
    await this.home.store.queueAll([id]);
    this.home.emit("sync/go");
  }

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
