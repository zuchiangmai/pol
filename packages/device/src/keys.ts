// The device's signing service (zumind 0019, 0121, 0132, 0137): the one place
// a signature is made. It holds the person's signer and never hands it out.
//
// What comes in:
//   - the person and their signer, from the kernel (`load`);
//   - how a record type reads in the dialog, from the kernel-side plugin that
//     owns the type (`describe`);
//   - a record to sign, and its body, from any plugin (`sign`);
//   - the person's yes or no, through the optional `confirm` service.
// What goes out:
//   - the signed header, or a KeyError saying why not;
//   - the log of what was signed (`signed`);
//   - for the kernel only, an authentication statement for one request to
//     the city's host (`authorize`, specs/auth.md), without a dialog;
//   - for the kernel only, bytes sealed for the person alone and opened again
//     (`sealOwn`, `openOwn`, `slotOf`; self-key.ts): the key that seals stays
//     here as the signer does.
//
// Each signature is decided here, in the operation that makes it:
//   - the record is the person's;
//   - its type is one the person granted the calling plugin (`intercept.keys.types`);
//   - a body, when given, is the one the record names;
//   - a sensitive type also needs the person's yes in the kernel's own dialog;
//     without that service, no.
// The dialog's words belong to the record type, not to whoever asks: they come
// from the type's form and from the record and body being signed. A type with
// no form gets the kernel's own sentence. Apps see only `sign` (appSurface).

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import type { AppKeys } from "@pol/contract/app";
import type { Identity, SelfKey } from "@pol/contract/identity";
import { batch } from "@pol/contract/source";
import { authorize, bodyCid, type Header, type RecordInput, signRecord, type ValueMap } from "@pol/zu";
import { type Context, Service } from "cordis";
import { grantedList, grantOf } from "./grant.ts";
import { VERSION } from "./version.ts";

export { type Identity, identityOf } from "@pol/contract/identity";

declare module "cordis" {
  interface Context {
    keys: KeyService;
  }
  interface Events {
    /** A run event: the person on this device is known now, or is another person now. */
    "keys/loaded"(did: string): void;
  }
}

export interface KeyServiceConfig {
  /** Record types that need the person's confirmation each time. */
  readonly sensitive: readonly string[];
}

/**
 * What the dialog shows for one signature: a heading, label and value rows,
 * and the word on the yes button. Without it the dialog says which plugin asks
 * for which record type.
 */
export interface Prompt {
  readonly title: string;
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly yes: string;
}

/**
 * How one record type reads in the dialog, written once by the plugin that
 * owns the type. It is given the record about to be signed and its body, so
 * what the person reads is what they sign. It throws when it cannot say.
 */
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

/** One signature, as the settings page lists it. */
export interface SignedEntry {
  readonly plugin: string;
  readonly type: string;
  readonly key: string;
  readonly at: number;
}

export class KeyError extends Error {
  override name = "KeyError";
}

interface KeyVault {
  identity: Identity | undefined;
  readonly forms: Map<string, { readonly plugin: string; readonly form: Form }>;
  readonly log: SignedEntry[];
}

/** Unforgeable capability lock so `identity` and `signer` stay inside the constructor closure, never on `KeyService` fields. */
const VAULT_LOCK = Symbol("pol.keys.vault");

export class KeyService extends Service implements AppFacing, AppKeys {
  static readonly about = { title: "签名", summary: "保管本人的密钥，签每一条记录", version: VERSION };

  static readonly Config = fields<KeyServiceConfig>({ sensitive: field.strings([]) });

  readonly [appSurface] = ["sign"];
  // Inherited across Cordis caller-derived prototypes (`Object.create(service)`), while `vault` stays sealed in closure.
  private readonly config: KeyServiceConfig;
  private readonly openVault: (lock: symbol) => KeyVault;

  constructor(ctx: Context, config: KeyServiceConfig) {
    super(ctx, "keys");
    this.config = config;
    const vault: KeyVault = { identity: undefined, forms: new Map(), log: [] };
    this.openVault = (lock) => {
      if (lock !== VAULT_LOCK) throw new KeyError("key vault is sealed");
      return vault;
    };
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
    // `this.ctx` is the caller's context, so the check is per plugin.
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
    if (this.config.sensitive.includes(input.type)) {
      const prompt = this.read(input, body);
      const confirmer = this.ctx.get("confirm") as Confirmer | undefined;
      const yes = (await confirmer?.confirm({ plugin, record: input, ...(prompt ? { prompt } : {}) })) ?? false;
      if (!yes) throw new KeyError(`the person did not confirm ${input.type} for ${plugin}`);
    }
    const header = await signRecord(input, identity.signer);
    st.log.push({ plugin, type: input.type, key: input.key, at: Date.now() });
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
    return authorize(identity.did, url, identity.signer);
  }

  /**
   * Kernel only: seals bytes for the person alone, to be kept at `bound` (self-key.ts). Apps never reach this
   * (it is not in appSurface): what a person seals for themselves is read by the kernel, not by what they install.
   */
  async sealOwn(plain: Uint8Array, bound: Uint8Array): Promise<Uint8Array> {
    return this.own().seal(plain, bound);
  }

  /** Kernel only: what was sealed at `bound`; undefined when this person's key did not seal it. */
  async openOwn(sealed: Uint8Array, bound: Uint8Array): Promise<Uint8Array | undefined> {
    return this.own().open(sealed, bound);
  }

  /** Kernel only: the record key of the person's slot with this name; it does not give the name away. */
  async slotOf(name: string): Promise<string> {
    return this.own().slot(name);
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

  /** What the type's form says of this record; nothing when the type has no form. */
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
