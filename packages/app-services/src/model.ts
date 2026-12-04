import type { Source } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";

export type { SocialPlatform };

declare module "cordis" {
  interface Context {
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

/** Connection state of one of the six external social platforms (bsky, farcaster, x, ins, fb, threads). */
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

/** Device-local BYOK or local-model (Ollama/vLLM) AI endpoint configuration stored only on this device. */
export interface PersonalAiConfig {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly hasKey: boolean;
}

/** Input for saving a device-local BYOK or Ollama AI source (`Own > City`). */
export interface PersonalAiInput {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly key?: string;
  readonly activate?: boolean;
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
  /** Device-local BYOK / Ollama AI source currently configured on this device, if any. */
  readonly personalAi?: PersonalAiConfig;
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
  /** Configures a device-local BYOK or Ollama OpenAI-compatible AI source offering `svc.ai` offline/independently. */
  configurePersonalAi?(input: PersonalAiInput): Promise<void>;
  /** Clears the device-local BYOK / Ollama AI source and returns `svc.ai` to default if it was selected. */
  clearPersonalAi?(): Promise<void>;
}
