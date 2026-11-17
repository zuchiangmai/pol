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
  /** The person's DID; every record signed here is theirs. */
  readonly did: string;
  /** Record types that need the person's confirmation each time. */
  readonly sensitive: readonly string[];
}

/** The kernel's dialog: asks the person, shown above everything plugins draw. */
export interface Confirmer {
  confirm(request: { readonly plugin: string; readonly record: RecordInput }): Promise<boolean>;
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
  static readonly Config = fields<KeyServiceConfig>({ did: field.string(), sensitive: field.strings([]) });

  readonly [appSurface] = ["sign"];
  // Ordinary fields, not #private: Cordis calls a service method on an object
  // derived from the instance, for the caller, and #private fields do not carry over.
  private readonly config: KeyServiceConfig;
  private signer: Signer | undefined;
  private readonly log: SignedEntry[] = [];

  constructor(ctx: Context, config: KeyServiceConfig) {
    super(ctx, "keys");
    this.config = config;
  }

  /** Kernel only: the person's signer, once unlocked. */
  load(signer: Signer): void {
    this.signer = signer;
  }

  /** Signs a record for the calling plugin, if the person allowed it. */
  async sign(input: RecordInput): Promise<Header> {
    // `this.ctx` is the caller's context, so the check is per plugin.
    const plugin = this.ctx.fiber.name;
    const types = grantedList(grantOf(this.ctx, "keys"), "types");
    if (!types.includes(input.type)) throw new KeyError(`${plugin} may not sign ${input.type}`);
    if (input.by !== this.config.did) throw new KeyError(`${plugin} asked to sign as ${input.by}`);
    const signer = this.signer;
    if (!signer) throw new KeyError("the keys are locked");
    if (this.config.sensitive.includes(input.type)) {
      const confirmer = this.ctx.get("confirm") as Confirmer | undefined;
      const yes = (await confirmer?.confirm({ plugin, record: input })) ?? false;
      if (!yes) throw new KeyError(`the person did not confirm ${input.type} for ${plugin}`);
    }
    const header = await signRecord(input, signer);
    this.log.push({ plugin, type: input.type, key: input.key, at: Date.now() });
    return header;
  }

  /** Kernel only: what was signed, oldest first. */
  signed(): readonly SignedEntry[] {
    return [...this.log];
  }
}
