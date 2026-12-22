import type { IdentityAuthState } from "@pol/contract/service-readiness";
import { type Context, Service } from "cordis";
import type {} from "./city.ts";
import type {} from "./keys.ts";
import type {} from "./link.ts";
import type { RegistrationState } from "./registration.ts";
import { VERSION } from "./version.ts";

export type { IdentityAuthState };

declare module "cordis" {
  interface Context {
    identitySession: IdentitySession;
  }
  interface Events {
    "identity/changed"(snapshot: IdentitySessionSnapshot): void;
    "identity/probe"(snapshot: IdentitySessionSnapshot): void;
  }
}

const DEFAULT_AUTH_RETRY_MS: readonly number[] = [1_000, 3_000, 10_000];
const MAX_RECOVERY_PROBES = 3;

export interface IdentitySessionConfig {
  readonly city?: string | undefined;
  readonly retryMs?: readonly number[] | undefined;
}

export interface AuthorizeOptions {
  readonly allowRecoveryProbe?: boolean | undefined;
}

export interface IdentitySessionSnapshot {
  readonly state: IdentityAuthState;
  readonly did: string | undefined;
  readonly pub: string | undefined;
  readonly city: string | undefined;
  readonly ownerEpoch: number;
  readonly credentialGeneration: number;
  readonly retryAt: number | undefined;
}

export interface AuthAttempt {
  readonly header: string | undefined;
  readonly did: string | undefined;
  readonly pub: string | undefined;
  readonly ownerEpoch: number;
  readonly credentialGeneration: number;
  readonly outcomeSeq: number;
  readonly hadHostClock: boolean;
}

export type UnauthorizedAction = "stale" | "retry_now" | "scheduled" | "terminal";

export class IdentitySession extends Service {
  static readonly about: { readonly title: string; readonly summary: string; readonly version: string } = {
    title: "Identity Session",
    summary: "Track identity authentication state and bounded recovery against the city host",
    version: VERSION,
  };

  private readonly home: Context;
  private cityHint: string | undefined;
  private retryMs: readonly number[];
  private authState: IdentityAuthState;
  private activeDid: string | undefined;
  private activePub: string | undefined;
  private activeCity: string | undefined;
  private epoch = 0;
  private generation = 0;
  private authOutcomeSeq = 0;
  private authFailures = 0;
  private clockRetriedGeneration = -1;
  private nextRetryAt: number | undefined;
  private lastRegistrationState: RegistrationState | undefined;
  private ownerController = new AbortController();
  private watchController = new AbortController();
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(ctx: Context, config: IdentitySessionConfig = {}) {
    super(ctx, "identitySession");
    this.home = ctx;
    this.cityHint = config.city;
    this.retryMs = config.retryMs ?? DEFAULT_AUTH_RETRY_MS;
    const keys = ctx.get("keys");
    this.activeDid = keys?.did?.();
    this.activePub = keys?.pub?.();
    this.activeCity = this.readCity();
    this.lastRegistrationState = this.readRegistrationState();
    this.authState = this.initialStateFor(this.activeDid, this.lastRegistrationState);

    ctx.on("keys/loaded", (nextDid) => {
      const keysSvc = this.home.get("keys");
      const nextPub = keysSvc?.pub?.();
      const didChanged = nextDid !== this.activeDid;
      this.activeDid = nextDid;
      this.activePub = nextPub;
      this.clearProbeTimer();
      this.authFailures = 0;
      this.clockRetriedGeneration = -1;
      if (didChanged) {
        this.bumpOwner("auth");
        this.authState = "authenticating";
      } else {
        this.bumpCredential("stale");
        this.authState = this.readRegistrationState() === "unregistered" ? "unregistered" : "authenticating";
      }
      this.emitChanged();
    });

    ctx.on("keys/unloaded", () => {
      const hadIdentity = this.activeDid !== undefined;
      this.activeDid = undefined;
      this.activePub = undefined;
      this.clearProbeTimer();
      this.authFailures = 0;
      this.clockRetriedGeneration = -1;
      if (hadIdentity) {
        this.bumpOwner("auth");
        this.authState = "anonymous";
        this.emitChanged();
      }
    });

    ctx.on("keys/vault", (did) => {
      if (this.activeDid === undefined || did !== this.activeDid) return;
      this.generation += 1;
      this.authOutcomeSeq += 1;
      this.emitChanged();
    });

    ctx.on("city/changed", () => {
      const nextCity = this.readCity();
      if (nextCity === this.activeCity) return;
      this.activeCity = nextCity;
      this.clearProbeTimer();
      this.authFailures = 0;
      this.clockRetriedGeneration = -1;
      this.bumpOwner("auth");
      this.authState = this.initialStateFor(this.activeDid, this.readRegistrationState());
      this.emitChanged();
    });

    ctx.on("registration/status", () => {
      const nextReg = this.readRegistrationState();
      const prevReg = this.lastRegistrationState;
      this.lastRegistrationState = nextReg;
      if (this.activeDid === undefined) return;
      if (nextReg === "unregistered") {
        this.clearProbeTimer();
        if (this.authState !== "unregistered") {
          this.authState = "unregistered";
          this.emitChanged();
        }
        return;
      }
      if (nextReg === "registering") {
        const hadRetryAt = this.nextRetryAt !== undefined;
        this.clearProbeTimer();
        this.authFailures = 0;
        if (this.authState === "unregistered") {
          this.authState = "authenticating";
          this.emitChanged();
        } else if (hadRetryAt) {
          this.emitChanged();
        }
        return;
      }
      if (nextReg === "registered" && prevReg !== "registered") {
        this.clearProbeTimer();
        this.authFailures = 0;
        this.clockRetriedGeneration = -1;
        this.generation += 1;
        this.authOutcomeSeq += 1;
        if (this.authState !== "authenticated") {
          this.authState = "authenticating";
        }
        this.emitChanged();
      }
    });

    ctx.on("link/state", (state, _was, origin) => {
      if (origin !== undefined && origin !== this.home.get("link")?.origin) return;
      if (state === "up") this.wakeRecovery();
    });

    ctx.on("link/woken", () => {
      this.wakeRecovery();
    });

    ctx.effect(
      () => () => {
        this.stopped = true;
        this.clearProbeTimer();
        this.ownerController.abort("auth");
        this.watchController.abort("auth");
      },
      "identitySession",
    );
  }

  get state(): IdentityAuthState {
    return this.authState;
  }

  get ownerEpoch(): number {
    return this.epoch;
  }

  get credentialGeneration(): number {
    return this.generation;
  }

  configure(options: IdentitySessionConfig): void {
    if (options.retryMs !== undefined) {
      this.retryMs = options.retryMs;
    }
    if (options.city !== undefined && options.city !== "") {
      this.cityHint = options.city;
      const resolved = this.readCity();
      if (resolved !== this.activeCity) {
        const hadActiveCity = this.activeCity !== undefined;
        this.activeCity = resolved;
        if (hadActiveCity) {
          this.clearProbeTimer();
          this.authFailures = 0;
          this.clockRetriedGeneration = -1;
          this.bumpOwner("auth");
          this.authState = this.initialStateFor(this.activeDid, this.readRegistrationState());
        }
        this.emitChanged();
      }
    }
  }

  snapshot(): IdentitySessionSnapshot {
    return Object.freeze({
      state: this.authState,
      did: this.activeDid,
      pub: this.activePub,
      city: this.activeCity,
      ownerEpoch: this.epoch,
      credentialGeneration: this.generation,
      retryAt: this.nextRetryAt,
    });
  }

  ownerSignal(): AbortSignal {
    return this.ownerController.signal;
  }

  watchSignal(): AbortSignal {
    return this.watchController.signal;
  }

  async authorize(origin: string, options?: AuthorizeOptions): Promise<AuthAttempt> {
    const keys = this.home.get("keys");
    const did = keys?.did?.();
    const pub = keys?.pub?.();
    const ownerEpoch = this.epoch;
    const credentialGeneration = this.generation;
    const outcomeSeq = this.authOutcomeSeq;
    const hadHostClock = this.home.get("link")?.hostNow() !== undefined;
    if (
      did === undefined ||
      this.authState === "anonymous" ||
      this.authState === "unregistered" ||
      this.authState === "revoked" ||
      (this.authState === "auth_failed" && !options?.allowRecoveryProbe)
    ) {
      return {
        header: undefined,
        did,
        pub,
        ownerEpoch,
        credentialGeneration,
        outcomeSeq,
        hadHostClock,
      };
    }
    const header = await keys?.authorize(origin);
    return {
      header,
      did,
      pub,
      ownerEpoch,
      credentialGeneration,
      outcomeSeq,
      hadHostClock,
    };
  }

  reportAuthorized(attempt: AuthAttempt): void {
    if (
      this.stopped ||
      !attempt.header ||
      attempt.ownerEpoch !== this.epoch ||
      attempt.credentialGeneration !== this.generation ||
      attempt.outcomeSeq !== this.authOutcomeSeq
    ) {
      return;
    }
    const changed = this.authState !== "authenticated" || this.nextRetryAt !== undefined || this.authFailures !== 0;
    this.clearProbeTimer();
    this.authFailures = 0;
    this.clockRetriedGeneration = -1;
    this.authState = "authenticated";
    if (changed) this.emitChanged();
  }

  reportUnauthorized(attempt: AuthAttempt): UnauthorizedAction {
    if (this.stopped || !attempt.header || attempt.ownerEpoch !== this.epoch || attempt.credentialGeneration !== this.generation) {
      return "stale";
    }
    this.authOutcomeSeq += 1;

    const link = this.home.get("link");
    if (
      this.authState !== "revoked" &&
      !attempt.hadHostClock &&
      link?.hostNow() !== undefined &&
      this.clockRetriedGeneration < attempt.credentialGeneration
    ) {
      this.clearProbeTimer();
      this.clockRetriedGeneration = this.generation + 1;
      this.generation += 1;
      this.authState = "authenticating";
      this.emitChanged();
      return "retry_now";
    }

    if (this.readRegistrationState() === "unregistered") {
      this.clearProbeTimer();
      this.authState = "unregistered";
      this.emitChanged();
      return "terminal";
    }

    this.authFailures += 1;
    const delay = this.authFailures <= MAX_RECOVERY_PROBES ? this.retryMs[this.authFailures - 1] : undefined;
    if (delay === undefined || this.authFailures > MAX_RECOVERY_PROBES) {
      this.clearProbeTimer();
      this.authState = "revoked";
      this.emitChanged();
      return "terminal";
    }

    this.clearProbeTimer();
    this.authState = "auth_failed";
    this.nextRetryAt = Date.now() + delay;
    const timerEpoch = this.epoch;
    const timerGen = this.generation;
    const timer = setTimeout(() => {
      this.probeTimer = undefined;
      this.nextRetryAt = undefined;
      if (this.stopped || this.epoch !== timerEpoch || this.generation !== timerGen || this.authState !== "auth_failed") return;
      this.home.emit("identity/probe", this.snapshot());
    }, delay);
    (timer as { unref?: () => void }).unref?.();
    this.probeTimer = timer;
    this.emitChanged();
    return "scheduled";
  }

  private wakeRecovery(): void {
    if (this.stopped || this.authState !== "auth_failed") return;
    if (this.authFailures > MAX_RECOVERY_PROBES) return;
    this.clearProbeTimer();
    this.home.emit("identity/probe", this.snapshot());
  }

  private initialStateFor(did: string | undefined, regState: RegistrationState | undefined): IdentityAuthState {
    if (did === undefined) return "anonymous";
    if (regState === "unregistered") return "unregistered";
    return "authenticating";
  }

  private readCity(): string | undefined {
    const fromService = this.home.get("city")?.now().did;
    if (fromService !== undefined && fromService !== "") return fromService;
    return this.cityHint !== undefined && this.cityHint !== "" ? this.cityHint : undefined;
  }

  private readRegistrationState(): RegistrationState | undefined {
    return this.home.get("registration")?.status().state;
  }

  private bumpOwner(reason: "auth"): void {
    this.epoch += 1;
    this.generation += 1;
    this.authOutcomeSeq += 1;
    const prevOwner = this.ownerController;
    const prevWatch = this.watchController;
    this.ownerController = new AbortController();
    this.watchController = new AbortController();
    prevOwner.abort(reason);
    prevWatch.abort(reason);
  }

  private bumpCredential(watchReason: "stale"): void {
    this.generation += 1;
    this.authOutcomeSeq += 1;
    const prevWatch = this.watchController;
    this.watchController = new AbortController();
    prevWatch.abort(watchReason);
  }

  private clearProbeTimer(): void {
    if (this.probeTimer !== undefined) {
      clearTimeout(this.probeTimer);
      this.probeTimer = undefined;
    }
    this.nextRetryAt = undefined;
  }

  private emitChanged(): void {
    if (this.stopped) return;
    this.home.emit("identity/changed", this.snapshot());
  }
}
