// The device's signing service (zumind 0019, 0121, 0132). It holds the
// person's signer and never hands it out. Each signature is decided here, in
// the operation that makes it:
//   - the record is the person's;
//   - its type is one the person granted the calling plugin (`intercept.keys.types`);
//   - a sensitive type also needs the person's yes in the kernel's own dialog,
//     through the optional `confirm` service; without that service, no.
// Apps see only `sign` (appSurface). `load` and `signed` are for the kernel.

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { type Header, type RecordInput, type Signer, signRecord } from "@pol/zu";
import { type Context, Service } from "cordis";
import { grantedList, grantOf } from "./grant.ts";

declare module "cordis" {
  interface Context {
    keys: KeyService;
  }
}

export interface KeyServiceConfig {
  /** Record types that need the person's confirmation each time. */
  readonly sensitive: readonly string[];
}

/** The person on this device: their DID and the signer of their key. */
export interface Identity {
  readonly did: string;
  readonly signer: Signer;
}

/**
 * What the dialog shows for one signature, in the calling plugin's words: a
 * heading, label and value rows, and the word on the yes button. Without it
 * the dialog says which plugin asks for which record type.
 */
export interface Prompt {
  readonly title: string;
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly yes: string;
}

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

export class KeyService extends Service implements AppFacing {
  static readonly Config = fields<KeyServiceConfig>({ sensitive: field.strings([]) });

  readonly [appSurface] = ["sign"];
  // Ordinary fields, not #private: Cordis calls a service method on an object
  // derived from the instance, for the caller, and #private fields do not carry over.
  private readonly config: KeyServiceConfig;
  private identity: Identity | undefined;
  private readonly log: SignedEntry[] = [];

  constructor(ctx: Context, config: KeyServiceConfig) {
    super(ctx, "keys");
    this.config = config;
  }

  /** Kernel only: the person and their signer, once the identity is unlocked. */
  load(identity: Identity): void {
    this.identity = identity;
  }

  /** Kernel only: the DID of the person on this device, once loaded. */
  did(): string | undefined {
    return this.identity?.did;
  }

  /** Signs a record for the calling plugin, if the person allowed it; `prompt` is what the dialog shows for a sensitive type. */
  async sign(input: RecordInput, prompt?: Prompt): Promise<Header> {
    // `this.ctx` is the caller's context, so the check is per plugin.
    const plugin = this.ctx.fiber.name;
    const types = grantedList(grantOf(this.ctx, "keys"), "types");
    if (!types.includes(input.type)) throw new KeyError(`${plugin} may not sign ${input.type}`);
    const identity = this.identity;
    if (!identity) throw new KeyError("the keys are locked");
    if (input.by !== identity.did) throw new KeyError(`${plugin} asked to sign as ${input.by}`);
    if (this.config.sensitive.includes(input.type)) {
      const confirmer = this.ctx.get("confirm") as Confirmer | undefined;
      const yes = (await confirmer?.confirm({ plugin, record: input, ...(prompt ? { prompt } : {}) })) ?? false;
      if (!yes) throw new KeyError(`the person did not confirm ${input.type} for ${plugin}`);
    }
    const header = await signRecord(input, identity.signer);
    this.log.push({ plugin, type: input.type, key: input.key, at: Date.now() });
    return header;
  }

  /** Kernel only: what was signed, oldest first. */
  signed(): readonly SignedEntry[] {
    return [...this.log];
  }
}
