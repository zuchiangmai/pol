import { personSlug, resolvePersonSlug } from "@pol/app-kit";
import type { AiBudgetEdit, AiBudgetPreview, AiBudgetQuery, AiBudgets } from "@pol/contract/svc/quota";
import type { EntryProps, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { RefObject } from "react";
import type {
  Embassy,
  EmbassyCity,
  EmbassyCustomProviderInput,
  EmbassyInvite,
  EmbassyMotion,
  EmbassyPlaces,
  EmbassyRecord,
  EmbassyRoutesUpdate,
  EmbassySocialAuthOut,
  EmbassySocialEntityIn,
  EmbassySocialGrantIn,
  EmbassySocialLoginIn,
  SocialPlatform,
} from "../model.ts";
import type { EmbassyQuota, QuotaGrant, QuotaGrantIn } from "../quota.ts";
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

type NumericInput<T> = { [K in keyof T]: Exclude<T[K], bigint> };
export interface BudgetFace {
  aiBudgets(input: NumericInput<AiBudgetQuery>): Promise<AiBudgets>;
  previewAiBudget(input: NumericInput<AiBudgetEdit>): Promise<AiBudgetPreview>;
  setAiBudget(input: NumericInput<AiBudgetEdit>): Promise<AiBudgetPreview>;
}

export interface EmbassyFace extends Partial<BudgetFace> {
  readonly hooks: {
    readonly embassy: Source<Embassy>;
    readonly names: Source<Names>;
    readonly probing: Source<ReadonlySet<string>>;
    readonly switching: Source<ReadonlySet<string>>;
    readonly socialReturn: Source<EmbassySocialReturn | null>;
    readonly quota: Source<EmbassyQuota>;
  };

  invite(): Promise<{ readonly key: string; readonly code: string }>;
  codeOf(inv: EmbassyInvite): Promise<string | undefined>;
  revoke(inv: EmbassyInvite): Promise<void>;
  admit(join: EmbassyRecord): Promise<void>;
  appoint(who: string, kind: "curator" | "inviter", on: boolean): Promise<void>;
  vote(who: string, on: boolean, why?: string): Promise<void>;
  remove(who: string): Promise<void>;
  resign(kind: "coordinator" | "curator" | "inviter"): Promise<void>;
  edit(field: "name" | "tagline" | "about", value: string): Promise<void>;
  setAdmit(mode: "open" | "manual"): Promise<void>;
  logo(src: string): Promise<void>;
  setOpen(on: boolean): Promise<void>;
  setClosed(on: boolean): Promise<void>;
  setKey(kind: string, value: string): Promise<void>;
  setAppKeys(platform: string, values: Readonly<Record<string, string>>): Promise<void>;
  setProviderCredentials?(provider: string, values: Readonly<Record<string, string>>): Promise<void>;
  probeProvider?(provider: string): Promise<void>;
  setRoutes?(input: EmbassyRoutesUpdate): Promise<void>;
  saveCustomProvider?(input: EmbassyCustomProviderInput): Promise<void>;
  removeCustomProvider?(id: string): Promise<void>;
  refreshSocialAccounts(): Promise<void>;
  startSocialAuth(platform: SocialPlatform): Promise<EmbassySocialAuthOut>;
  createSocialConnectLink(platform: SocialPlatform): Promise<{ readonly url: string; readonly state: string }>;
  connectSocialAccount(platform: SocialPlatform, input: EmbassySocialLoginIn): Promise<void>;
  disconnectSocialAccount(platform: SocialPlatform, account: string): Promise<void>;
  setSocialGrant(input: EmbassySocialGrantIn): Promise<void>;
  saveSocialEntity(input: EmbassySocialEntityIn): Promise<string>;
  removeSocialEntity(key: string): Promise<void>;
  clearSocialReturn(): void;
  openExternal(url: string): void;
  decline(join: EmbassyRecord, why: string): Promise<never>;
  object(motion: EmbassyMotion, why: string): Promise<never>;
  rename(who: string, name: string): Promise<never>;
  rekey(from: string, join: EmbassyRecord, why: string): Promise<never>;
  visa(who: string): Promise<never>;
  readQuota(): Promise<void>;
  readQuotaPerson(did: string): Promise<void>;
  setQuotaLimit(meter: string, perPerson?: number, perCity?: number): Promise<void>;
  resetQuota(did: string): Promise<void>;
  grantQuota(input: QuotaGrantIn): Promise<void>;
  revokeQuota(grant: QuotaGrant): Promise<void>;
  revokeGarden?(did: string, reason?: string): Promise<void>;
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
