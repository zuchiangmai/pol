import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppKeys } from "@pol/contract/app";
import { type Identity, type KeyringKv, type SelfKey, vaultSelfKey } from "@pol/contract/identity";
import type { PodScope } from "@pol/contract/pod";
import { batch } from "@pol/contract/source";
import {
  authorize,
  bodyCid,
  encodeVaultKeyring,
  type Header,
  openVaultKeychain,
  originOf,
  type RecordInput,
  signRecord,
  type ValueMap,
  type VaultKeyring,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { grantedList, grantOf } from "./grant.ts";
import type {} from "./link.ts";
import { deviceClockNow, wallClockNow } from "./now.ts";
import { openKeyringKv } from "./opfs-aux.ts";
import { mayKeepOpfs } from "./opfs-db.ts";
import { KEYRING_DB } from "./sqlite-aux.ts";
import { VERSION } from "./version.ts";

export { type Identity, identityOf, type KeyringKv, vaultSelfKey } from "@pol/contract/identity";
export { openKeyringKv } from "./opfs-aux.ts";

declare module "cordis" {
  interface Context {
    keys: KeyService;
    activePod: PodScope;
    podSession: {
      activate(did: string | undefined, change: () => void, homeCity?: string): Promise<void>;
      settle(): Promise<void>;
    };
  }
  interface Events {
    "keys/loaded"(did: string): void;
    "keys/unloaded"(did: string): void;
    "keys/keyring"(): KeyringKv | undefined;
    "identity/keyring"(): KeyringKv | undefined;
    "keys/vault"(did: string, vault: Uint8Array): void;
    "keys/recovery-cleared"(did: string): void;
  }
}

export interface KeyServiceConfig {
  readonly sensitive: Volatile<readonly string[]>;
}

export interface Prompt {
  readonly title: string;
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly yes: string;
}

export type Form = (record: RecordInput, body: ValueMap | undefined) => Prompt;

export interface ConfirmRequest {
  readonly plugin: string;
  readonly record: RecordInput;
  readonly prompt?: Prompt;
}

/** The kernel's dialog: asks the person, shown above everything plugins draw. */
export interface Confirmer {
  confirm(request: ConfirmRequest): Promise<boolean>;
}

export interface SignedEntry {
  readonly plugin: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
}

export class KeyError extends Error {
  override name = "KeyError";
  readonly word?: string;
  readonly nextStep?: string;

  constructor(message: string, details?: { readonly word?: string; readonly nextStep?: string }) {
    super(message);
    if (details?.word !== undefined) this.word = details.word;
    if (details?.nextStep !== undefined) this.nextStep = details.nextStep;
  }
}

interface KeyVault {
  identity: Identity | undefined;
  readonly forms: Map<string, { readonly plugin: string; readonly form: Form }>;
  readonly log: SignedEntry[];
}

const VAULT_LOCK = Symbol("pol.keys.vault");

interface ClosableKeyringKv extends KeyringKv {
  closeAsync?(): Promise<void>;
}

export class KeyService extends Service implements AppFacing, AppKeys {
  static readonly about = { title: "Signing", summary: "Hold the user’s keys and sign every record", version: VERSION };

  static readonly Config = fields<KeyServiceConfig>({ sensitive: field.volatile(field.strings([])) });

  readonly [appSurface] = ["sign"];
  private readonly config: LiveFields<KeyServiceConfig>;
  private readonly openVault: (lock: symbol) => KeyVault;
  private keyringKv: ClosableKeyringKv | undefined;

  constructor(ctx: Context, config: LiveFields<KeyServiceConfig>, givenKeyring?: KeyringKv) {
    super(ctx, "keys");
    this.config = config;
    this.keyringKv = givenKeyring;
    const vault: KeyVault = { identity: undefined, forms: new Map(), log: [] };
    this.openVault = (lock) => {
      if (lock !== VAULT_LOCK) throw new KeyError("key vault is sealed");
      return vault;
    };
    ctx.on("identity/keyring", () => this.keyring());
    ctx.effect(
      () => () => {
        const kv = this.keyringKv;
        this.keyringKv = undefined;
        if (!kv) return;
        if (typeof kv.closeAsync === "function") return kv.closeAsync();
        kv.close();
      },
      "keys.keyring",
    );
  }

  /** Kernel only: the OPFS SQLite `KeyringKv` when this device supports OPFS Workers (or an injected `keys/keyring`). */
  keyring(): KeyringKv | undefined {
    const given = this.ctx.bail("keys/keyring");
    if (given) return given;
    if (this.keyringKv) return this.keyringKv;
    if (!mayKeepOpfs()) return undefined;
    this.keyringKv = openKeyringKv("auto", KEYRING_DB);
    return this.keyringKv;
  }

  private state(): KeyVault {
    return this.openVault(VAULT_LOCK);
  }

  /** Kernel only: the person and their signer, once the identity is unlocked. */
  load(identity: Identity): void {
    this.state().identity = identity;
    batch(() => {
      this.ctx.emit("keys/loaded", identity.did);
    });
  }

  unload(): void {
    const st = this.state();
    const prev = st.identity?.did;
    if (prev === undefined) return;
    st.identity = undefined;
    batch(() => {
      this.ctx.emit("keys/unloaded", prev);
    });
  }

  /** Kernel only: the DID of the person on this device, once loaded. */
  did(): string | undefined {
    return this.state().identity?.did;
  }

  /** Kernel only: the public key that signs here, so the store can tell which records this key signed before. */
  pub(): string | undefined {
    return this.state().identity?.signer.pub;
  }

  /**
   * Kernel only: how a record type reads in the dialog, for as long as the
   * calling plugin stays loaded. A type has one form; a second is refused.
   */
  describe(type: string, form: Form): () => void {
    const plugin = this.ctx.fiber.name;
    const forms = this.state().forms;
    return this.ctx.effect(() => {
      const held = forms.get(type);
      if (held) throw new KeyError(`${plugin} describes ${type}, which ${held.plugin} describes already`);
      forms.set(type, { plugin, form });
      return () => forms.delete(type);
    }, `keys.describe(${type})`);
  }

  /** Signs a record for the calling plugin, if the person allowed it; `body` is what a sensitive type's form reads. */
  async sign(input: RecordInput, body?: ValueMap): Promise<Header> {
    const plugin = this.ctx.fiber.name;
    const types = grantedList(grantOf(this.ctx, "keys"), "types");
    if (!types.includes(input.type)) throw new KeyError(`${plugin} may not sign ${input.type}`);
    const st = this.state();
    const identity = st.identity;
    if (!identity) throw new KeyError("the keys are locked");
    if (input.by !== identity.did) throw new KeyError(`${plugin} asked to sign as ${input.by}`);
    if (body !== undefined && bodyCid(body).toString() !== input.body?.toString()) {
      throw new KeyError(`${plugin} gave a body that is not the one its ${input.type} record names`);
    }
    if (readLive(this.config.sensitive).includes(input.type)) {
      const prompt = this.read(input, body);
      const confirmer = this.ctx.get("confirm") as Confirmer | undefined;
      const yes = (await confirmer?.confirm({ plugin, record: input, ...(prompt ? { prompt } : {}) })) ?? false;
      if (!yes) {
        throw new KeyError(`the person did not confirm ${input.type} for ${plugin}`, {
          word: "needs_approval",
          nextStep: `Confirm signing ${input.type} interactively or run with an explicit approval policy.`,
        });
      }
    }
    const header = await signRecord(input, identity.signer);
    st.log.push({ plugin, type: input.type, key: input.key, at: deviceClockNow(this.ctx) });
    return header;
  }

  /**
   * Kernel only: an Authorization header value for one request to `url`, a
   * statement signed as the person (specs/auth.md); undefined while the keys
   * are locked. No dialog and no log (zumind 0142): a statement is no record,
   * it lets the host know who asks and nothing more. The spec uses each
   * statement for one request, so every call gets a new one. Apps never reach
   * this (it is not in appSurface): the kernel signs for the city's host it is
   * linked to.
   */
  async authorize(url: string): Promise<string | undefined> {
    const identity = this.state().identity;
    if (!identity) return undefined;
    const link = this.ctx.get("link");
    const hostNow = link && originOf(url) === link.origin ? link.hostNow() : undefined;
    const now = Math.trunc(hostNow ?? wallClockNow());
    return authorize(identity.did, url, identity.signer, { now });
  }

  /**
   * Kernel only: seals bytes for the person alone, to be kept at `bound` (self-key.ts). Apps never reach this
   * (it is not in appSurface): what a person seals for themselves is read by the kernel, not by what they install.
   */
  async sealOwn(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array> {
    return this.own().seal(plain, bound);
  }

  /** Kernel only: what was sealed at `bound`; undefined when this person's key did not seal it. */
  async openOwn(sealed: Uint8Array, bound: Uint8Array, kv?: number): Promise<Uint8Array | undefined> {
    return this.own().open(sealed, bound, kv);
  }

  /** Kernel only: opens pre-vault `me/box` ciphertext sealed directly with this device's signing key. */
  async openLegacyOwn(sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined> {
    const legacy = this.state().identity?.legacySelf;
    return legacy ? legacy.open(sealed, bound) : undefined;
  }

  /** Kernel only: the record key of the person's slot with this name; it does not give the name away. */
  async slotOf(name: string): Promise<string> {
    return this.own().slot(name);
  }

  /** Kernel only: legacy slot key derived from this device's signing key when migrating pre-vault slots. */
  async legacySlotOf(name: string): Promise<string | undefined> {
    const legacy = this.state().identity?.legacySelf;
    return legacy ? legacy.slot(name) : undefined;
  }

  /** Kernel only: active sealing key generation (`1` initially; incremented on vault rotation). */
  kv(): number {
    return this.own().kv ?? 1;
  }

  /** Kernel only: active decoupled `VaultKeyring` when present. */
  vaultKeyring(): VaultKeyring | undefined {
    return this.state().identity?.self?.keyring;
  }

  /** Kernel only: unwraps an `age`-encrypted `me/box("keychain")` payload using this device's signing or recovery key. */
  async openKeychain(cipher: Uint8Array): Promise<VaultKeyring | undefined> {
    const identity = this.state().identity;
    if (!identity) return undefined;
    const candidates: string[] = [];
    if (identity.ageIdentity) candidates.push(identity.ageIdentity);
    if (identity.recoveryAgeIdentity) candidates.push(identity.recoveryAgeIdentity);
    if (candidates.length === 0) return undefined;
    return openVaultKeychain(cipher, candidates);
  }

  /** Kernel only: installs or upgrades the active person's decoupled `VaultKeyring`. */
  adoptKeyring(ring: VaultKeyring): void {
    const st = this.state();
    const identity = st.identity;
    if (!identity) throw new KeyError("the keys are locked");
    const legacySelf = identity.legacySelf ?? (identity.self?.keyring ? undefined : identity.self);
    st.identity = {
      ...identity,
      self: vaultSelfKey(ring),
      ...(legacySelf ? { legacySelf } : {}),
    };
    this.ctx.emit("keys/vault", identity.did, encodeVaultKeyring(ring));
  }

  /** Kernel only: whether transient recovery `age` key material is still held on this device. */
  hasRecoveryAge(): boolean {
    return Boolean(this.state().identity?.recoveryAgeIdentity);
  }

  /** Kernel only: scrubs transient recovery `age` key material once this device's own `#zu-*` key is enrolled. */
  clearRecoveryAge(): void {
    const st = this.state();
    const identity = st.identity;
    if (!identity?.recoveryAgeIdentity) return;
    const { recoveryAgeIdentity: _dropped, ...rest } = identity;
    st.identity = rest;
    this.ctx.emit("keys/recovery-cleared", identity.did);
  }

  /** Whether this device can seal and open for the person: their keys are loaded, with the key that seals. */
  seals(): boolean {
    return this.state().identity?.self !== undefined;
  }

  private own(): SelfKey {
    const identity = this.state().identity;
    if (!identity) throw new KeyError("the keys are locked");
    if (!identity.self) throw new KeyError("this device holds no key to seal with");
    return identity.self;
  }

  private read(input: RecordInput, body: ValueMap | undefined): Prompt | undefined {
    const held = this.state().forms.get(input.type);
    if (!held) return undefined;
    try {
      return held.form(input, body);
    } catch (err) {
      throw new KeyError(
        `${held.plugin} could not say what this ${input.type} record is: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Kernel only: what was signed, oldest first. */
  signed(): readonly SignedEntry[] {
    return [...this.state().log];
  }
}

export function keyServiceWithKeyring(keyring: KeyringKv, onAdopted?: () => void): typeof KeyService {
  return class extends KeyService {
    constructor(ctx: Context, config: LiveFields<KeyServiceConfig>) {
      onAdopted?.();
      super(ctx, config, keyring);
    }
  };
}
