import type { MainProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { SolaAccount, SolaBoard, SolaCity, SolaLayer, SolaModel, SolaRemote } from "../model.ts";
import type { Group, MemberGroup, Peeked } from "./lib/sola.ts";
import type { SolaStoreProps } from "./store.ts";

export interface Names {
  of(did: string): string;
}

type Acts = Pick<
  SolaModel,
  | "save"
  | "choose"
  | "setRule"
  | "pick"
  | "bindGroup"
  | "unbindGroup"
  | "follow"
  | "unfollow"
  | "skip"
  | "follow2"
  | "autoOn"
  | "autoOff"
  | "linkAccount"
  | "unlinkAccount"
  | "connectWallet"
  | "requestCode"
  | "login"
  | "logout"
  | "retry"
>;

export interface SolaFace extends Acts {
  readonly hooks: {
    readonly layer: Source<SolaLayer>;
    readonly board: Source<SolaBoard>;
    readonly now: Source<number>;
    readonly names: Source<Names>;
  };
  take(c: SolaCity, list: readonly SolaRemote[]): Promise<boolean>;

  group(id: string): Promise<Group | null>;
  searchGroups(q: string): Promise<readonly Group[]>;
  accountGroups(account: SolaAccount | null): Promise<readonly MemberGroup[]>;
  upcoming(gid: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  between(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  month(gid: string, from: string, to: string, tags: readonly string[]): Promise<readonly SolaRemote[]>;
  peek(id: string): Promise<Peeked | null>;
  tagsOf(gid: string): Promise<readonly string[]>;

  readonly origin: string;
  readonly host: string;
  ours(url: string): boolean;
  copy(text: string): Promise<boolean>;
}

export type SolaProps = MainProps<SolaFace, "sola">;
export type SolaPageProps = SolaProps & SolaStoreProps;
export type T = SolaProps["t"];
