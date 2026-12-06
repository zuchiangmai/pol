import { personSlug, resolvePersonSlug } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { RefObject } from "react";
import type { Embassy, EmbassyCity, EmbassyModel, EmbassyPlaces, EmbassySocialAuthOut, SocialPlatform } from "../model.ts";
import type { EmbassyQuota } from "../quota.ts";
import type { Open } from "./sheets.tsx";
import type { EmbassyStoreProps } from "./store.ts";

export interface EmbassySocialReturn {
  readonly connected?: SocialPlatform;
  readonly reason?: string;
  readonly platform?: SocialPlatform;
}

export interface Names {
  of(did: string): string;
  handle?(did: string): string | undefined;
  didOfHandle?(handle: string): string | undefined;
}

export const personSegment = (c: EmbassyCity, names: Names, did: string, extra?: Iterable<string>): string =>
  personSlug(did, names.handle?.(did), extra ? [...c.members, ...extra] : c.members);

export const resolvePersonSegment = (param: string, candidates: Iterable<string>, names: Names): string | undefined =>
  resolvePersonSlug(param, candidates, {
    handleOf: (did) => names.handle?.(did),
    didOfHandle: (handle) => names.didOfHandle?.(handle),
  });

export interface EmbassyFace {
  readonly hooks: {
    readonly embassy: Source<Embassy>;
    readonly names: Source<Names>;
    readonly probing: Source<ReadonlySet<string>>;
    readonly switching: Source<ReadonlySet<string>>;
    readonly socialReturn: Source<EmbassySocialReturn | null>;
    readonly quota: Source<EmbassyQuota>;
  };

  readonly invite: EmbassyModel["invite"];
  readonly codeOf: EmbassyModel["codeOf"];
  readonly revoke: EmbassyModel["revoke"];
  readonly admit: EmbassyModel["admit"];
  readonly appoint: EmbassyModel["appoint"];
  readonly vote: EmbassyModel["vote"];
  readonly remove: EmbassyModel["remove"];
  readonly resign: EmbassyModel["resign"];
  readonly edit: EmbassyModel["edit"];
  readonly setAdmit: EmbassyModel["setAdmit"];
  readonly logo: EmbassyModel["logo"];
  readonly setOpen: EmbassyModel["setOpen"];
  readonly setClosed: EmbassyModel["setClosed"];
  readonly setKey: EmbassyModel["setKey"];
  readonly setAppKeys: EmbassyModel["setAppKeys"];
  readonly setProviderCredentials?: NonNullable<EmbassyModel["setProviderCredentials"]>;
  readonly probeProvider?: NonNullable<EmbassyModel["probeProvider"]>;
  readonly setRoutes?: NonNullable<EmbassyModel["setRoutes"]>;
  readonly saveCustomProvider?: NonNullable<EmbassyModel["saveCustomProvider"]>;
  readonly removeCustomProvider?: NonNullable<EmbassyModel["removeCustomProvider"]>;
  readonly refreshSocialAccounts: EmbassyModel["refreshSocialAccounts"];
  readonly startSocialAuth: (platform: SocialPlatform) => Promise<EmbassySocialAuthOut>;
  readonly createSocialConnectLink: (platform: SocialPlatform) => Promise<{ readonly url: string; readonly state: string }>;
  readonly connectSocialAccount: EmbassyModel["connectSocialAccount"];
  readonly disconnectSocialAccount: EmbassyModel["disconnectSocialAccount"];
  readonly setSocialGrant: EmbassyModel["setSocialGrant"];
  readonly saveSocialEntity: EmbassyModel["saveSocialEntity"];
  readonly removeSocialEntity: EmbassyModel["removeSocialEntity"];
  readonly clearSocialReturn: () => void;
  readonly openExternal: (url: string) => void;
  readonly decline: EmbassyModel["decline"];
  readonly object: EmbassyModel["object"];
  readonly rename: EmbassyModel["rename"];
  readonly rekey: EmbassyModel["rekey"];
  readonly visa: EmbassyModel["visa"];
  readonly readQuota: EmbassyModel["readQuota"];
  readonly readQuotaPerson: EmbassyModel["readQuotaPerson"];
  readonly setQuotaLimit: EmbassyModel["setQuotaLimit"];
  readonly resetQuota: EmbassyModel["resetQuota"];
  readonly grantQuota: EmbassyModel["grantQuota"];
  readonly revokeQuota: EmbassyModel["revokeQuota"];
  readonly revokeGarden?: EmbassyModel["revokeGarden"];
  probeKey(kind: string): Promise<void>;
  setService(id: string, on: boolean): Promise<void>;

  origin(): string;
  host(): string;
  readonly canShare: boolean;
  share(title: string, url: string): Promise<void>;
  copy(text: string): Promise<boolean>;
  download(name: string, text: string, type: string): void;
  shrink(file: File): Promise<string>;
  lens(box: HTMLElement, onHit: (code: string) => void): () => void;
  openLink(code: string): string | boolean;
  keys(heard: (e: KeyboardEvent) => void): () => void;
}

export type EmbassyProps = EntryProps<"main", EmbassyFace, keyof EmbassyPlaces, "embassy"> & EmbassyStoreProps;
export type T = EmbassyProps["t"];

export interface Desk {
  readonly props: EmbassyProps;
  readonly c: EmbassyCity;
  readonly me: string;
  readonly base: string;
  readonly cityHandle?: string;
  readonly names: Names;
  readonly t: T;
  readonly steward: boolean;
  readonly closed: boolean;
  readonly run: (fn: () => unknown) => () => Promise<void>;
  readonly open: (sheet: Open) => void;
  readonly sheet: boolean;
  readonly scroller: { readonly ref: RefObject<HTMLElement | null>; onScroll(listener: () => void): () => void };
}
