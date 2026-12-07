import type { Source } from "@pol/app-kit";
import type { SocialPlatform } from "@pol/contract/svc/social";
import type { ServicesCommands } from "./commands.ts";

export type { SocialPlatform };

declare module "cordis" {
  interface Context {
    "model.services": ServicesModel;
  }
}

export type SourceKind = "city" | "local" | "app";

export interface ServiceSource {
  readonly id: string;
  readonly kind: SourceKind;
  readonly label: string;
}

export interface ServiceRow {
  readonly name: string;
  readonly sources: readonly ServiceSource[];
  readonly chosen: string | undefined;
  readonly active: string | undefined;
}

export interface SourceKey {
  readonly name: string;
  readonly secret: boolean;
  readonly value: string | undefined;
  readonly set: boolean;
  readonly hosts: readonly string[];
}

export interface SourceCard {
  readonly source: ServiceSource;
  readonly services: readonly string[];
  readonly keys: readonly SourceKey[];
}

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

export interface PersonalAiConfig {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly hasKey: boolean;
}

export interface PersonalAiInput {
  readonly label: string;
  readonly baseUrl: string;
  readonly model: string;
  readonly key?: string;
  readonly activate?: boolean;
}

export interface Services {
  readonly rows: readonly ServiceRow[];
  readonly cards: readonly SourceCard[];
  readonly loose: readonly SourceKey[];
  readonly social?: readonly SocialAccountState[];
  readonly personalAi?: PersonalAiConfig;
}

export interface ServicesModel {
  readonly sources: { readonly services: Source<Services> };
  readonly commands: ServicesCommands;
  choose(service: string, source: string | undefined): Promise<void>;
  setKey(name: string, value: string): Promise<void>;
  deleteKey(name: string): Promise<void>;
  importEnv(text: string): Promise<number>;
  configurePersonalAi?(input: PersonalAiInput): Promise<void>;
  clearPersonalAi?(): Promise<void>;
}
