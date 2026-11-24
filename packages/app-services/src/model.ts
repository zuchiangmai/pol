// What 「服务」's two sides share (packages/ui/README.md): the object layer
// (index.ts, table.ts) reads the device's service table and variable store
// and provides this model as the service `model.services`; the interface
// plugin (client/) draws it as 设置's 服务 section in hall.section. Types
// only; neither side imports the other's code.
//
// Each service an app needs, with who provides it; each source on its own
// card with the API keys it may use (a key belongs to the source that may use
// it, not to a list of its own); a key no source may use yet on its own.

import type { Source } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";

export type { SocialPlatform };

declare module "cordis" {
  interface Context {
    /** 「服务」's model, provided by the plugin itself (it is a row of pol's own tree, with its real ctx). */
    "model.services": ServicesModel;
  }
}

/** Who provides a service: the city's host, something on this device, or an app. */
export type SourceKind = "city" | "local" | "app";

export interface ServiceSource {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
}

export interface ServiceRow {
  /** The service's name, such as "ai". */
  readonly name: string;
  readonly sources: readonly ServiceSource[];
  /** The source the person chose; undefined when they left it to the default. */
  readonly chosen: string | undefined;
  /** The source that provides it now; undefined when nothing does. */
  readonly active: string | undefined;
}

/** A value a source uses, from the device's variable store. */
export interface SourceKey {
  readonly name: string;
  /** A secret is never read back; only whether it is set. */
  readonly secret: boolean;
  /** The value of one that is not secret, such as an address. */
  readonly value: string | undefined;
  readonly set: boolean;
  /** The hosts a secret may be sent to. */
  readonly hosts: readonly string[];
}

/** One source with the services it offers and the keys it may use. */
export interface SourceCard {
  readonly source: ServiceSource;
  readonly services: readonly string[];
  readonly keys: readonly SourceKey[];
}

/** Connection state of one of the four external social platforms (bsky, farcaster, x, ins). */
export interface SocialAccountState {
  readonly platform: SocialPlatform;
  readonly on: boolean;
  readonly broken: boolean;
  readonly authKind: string;
  readonly queued: number;
  readonly account?: {
    readonly id: string;
    readonly handle: string;
    readonly name: string;
    readonly avatar?: string;
  };
}

export interface SocialAuthStart {
  readonly kind: string;
  readonly url?: string;
  readonly state?: string;
  readonly publicKey?: string;
}

export interface SocialLoginInput {
  readonly kind: string;
  readonly handle?: string;
  readonly secret?: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly state?: string;
}

/** The table as the device holds it now. A part that did not change keeps its reference. */
export interface Services {
  /** Each service that has a source or a choice, by name. */
  readonly rows: readonly ServiceRow[];
  /** Each source on its own card. */
  readonly cards: readonly SourceCard[];
  /** Keys no source may use yet: set before the source that uses them came. */
  readonly loose: readonly SourceKey[];
  /** Connected state of active social publishing services, when offered. */
  readonly social?: readonly SocialAccountState[];
}

export interface ServicesModel {
  readonly sources: { readonly services: Source<Services> };
  /** Picks who provides a service; undefined goes back to the default (the city's). Done once the table has settled. */
  choose(service: string, source: string | undefined): Promise<void>;
  /** Sets a key's value; a secret stays one, and keeps the hosts it may go to. */
  setKey(name: string, value: string): Promise<void>;
  /** Removes a key from this device's variable store. */
  deleteKey(name: string): Promise<void>;
  /** Takes the variables of a .env file; how many it took. */
  importEnv(text: string): Promise<number>;
  /** Starts an authorization flow on one of the four social platforms. */
  socialAuth?(platform: SocialPlatform, redirectUri?: string): Promise<SocialAuthStart>;
  /** Signs the resident in on one of the four social platforms. */
  socialLogin?(platform: SocialPlatform, input: SocialLoginInput): Promise<void>;
  /** Disconnects the resident's account on one of the four social platforms. */
  socialLogout?(platform: SocialPlatform): Promise<void>;
}
