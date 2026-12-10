import type { Source } from "@pol/app-kit/source";
import type { ResolvedSocialEntity, SocialEntityAccount, SocialGrantRole, SocialPlatform } from "@pol/contract/svc/social";
import type { AiCapabilityPolicy, AiCapabilityProfileId, CityRoutes, ModelTarget } from "@pol/svc-kit/catalog";
import type { EmbassyCommands } from "./commands.ts";
import type { EmbassyQuota } from "./quota.ts";

export type { SocialGrantRole, SocialPlatform };

declare module "cordis" {
  interface Context {
    "model.embassy": EmbassyModel;
  }
}

export interface EmbassyRecord {
  readonly id: string;
  readonly type: string;
  readonly by: string;
  readonly at: number;
  readonly links: readonly string[];
  readonly note?: string;
  readonly pending: boolean;
}

export interface EmbassyInvite {
  readonly id: string;
  readonly key: string;
  readonly by: string;
  readonly at: number;
  readonly used: readonly string[];
  readonly revoked: boolean;
  readonly seat?: EmbassySeat;
  readonly revokeRec: string;
  readonly pending: boolean;
}

interface EmbassySeat {
  readonly name: string;
  readonly until: number;
  readonly state: "open" | "claimed" | "expired";
  readonly claimer?: string;
}

export interface OfficeStep {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly on: boolean;
}

export interface EmbassyMotion {
  readonly id: string;
  readonly kind: "coord" | "remove";
  readonly who: string;
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
  readonly until: number;
  readonly n: number;
  readonly need: number;
  readonly votes: ReadonlySet<string>;
  readonly why: string;
}

export interface LogEntry {
  readonly id: string;
  readonly type: string;
  readonly at: number;
  readonly by: string;
  readonly kind: string;
  readonly who?: string;
  readonly on?: boolean;
  readonly pending?: boolean;
  readonly approve?: boolean;
  readonly via?: string;
  readonly what?: string;
  readonly open?: boolean;
  readonly fields?: readonly ("name" | "about")[];
  readonly title?: string;
  readonly name?: string;
}

export interface EmbassyCity {
  readonly id: string;
  readonly name: string;
  readonly at: number;
  readonly tagline: string;
  readonly about: string;
  readonly logo: string;
  readonly open: boolean;
  readonly admit: "open" | "manual" | "";
  readonly closed: number;
  readonly members: ReadonlySet<string>;
  readonly coords: ReadonlySet<string>;
  readonly curators: ReadonlySet<string>;
  readonly inviters: ReadonlySet<string>;
  readonly coordLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly curatorLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly inviterLog: ReadonlyMap<string, readonly OfficeStep[]>;
  readonly pending: readonly EmbassyRecord[];
  readonly admits: readonly EmbassyRecord[];
  readonly invites: readonly EmbassyInvite[];
  readonly motions: readonly EmbassyMotion[];
}

export interface EmbassyKey {
  readonly state: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  readonly at: number;
  readonly from: "city" | "host" | "";
  readonly model?: string;
  readonly balance?: string;
  readonly currency?: string;
  readonly failed?: { readonly word: string; readonly status: number; readonly at: number };
}

export interface EmbassyAppKey {
  readonly name: string;
  readonly set: boolean;
  readonly from: "city" | "host" | "";
}

export interface EmbassySwitch {
  readonly id: string;
  readonly on: boolean;
  readonly by?: string;
  readonly at?: number;
}

export interface EmbassySocialAccount {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly handle: string;
  readonly name: string;
  readonly avatar?: string;
  readonly broken: boolean;
}

export interface EmbassySocialGrant {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly platform: SocialPlatform;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly shared: boolean;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

export interface EmbassyVisitor {
  readonly id: string;
  readonly handle: string;
  readonly garden: boolean;
  readonly services: readonly string[];
  readonly at: number;
}

export type EmbassySocialEntity = ResolvedSocialEntity;

export interface EmbassySocialEntityIn {
  readonly key?: string;
  readonly name: string;
  readonly accounts: readonly SocialEntityAccount[];
}

export interface EmbassySocialAuthOut {
  readonly kind: string;
  readonly url?: string;
  readonly state?: string;
  readonly publicKey?: string;
}

export interface EmbassySocialLoginIn {
  readonly handle?: string;
  readonly secret: string;
  readonly pds?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

export interface EmbassySocialGrantIn {
  readonly platform: SocialPlatform;
  readonly account: string;
  readonly handle?: string;
  readonly name?: string;
  readonly members: readonly string[];
  readonly roles: readonly SocialGrantRole[];
}

interface EmbassyProviderField {
  readonly name: string;
  readonly label: string;
  readonly envName: string;
  readonly set: boolean;
  readonly from: "city" | "host" | "";
}

export interface EmbassyProvider {
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly summary: string;
  readonly custom: boolean;
  readonly baseUrl?: string;
  readonly status: "ok" | "missing" | "invalid" | "empty" | "unknown" | "unreachable";
  readonly from: "city" | "host" | "";
  readonly at: number;
  readonly balance?: string;
  readonly currency?: string;
  readonly fields: readonly EmbassyProviderField[];
  readonly powers: readonly string[];
}

interface EmbassyResolvedRoutes {
  readonly aiMain: readonly ModelTarget[];
  readonly aiFast: readonly ModelTarget[];
  readonly aiVision: readonly ModelTarget[];
  readonly aiWriting: readonly ModelTarget[];
  readonly aiAssistant: readonly ModelTarget[];
  readonly aiCuration: readonly ModelTarget[];
  readonly aiOperations: readonly ModelTarget[];
  readonly art: readonly ModelTarget[];
  readonly stt: readonly ModelTarget[];
}

export interface EmbassyConfigState {
  readonly providers: readonly EmbassyProvider[];
  readonly routes: CityRoutes;
  readonly resolved: EmbassyResolvedRoutes;
}

export interface EmbassyRoutesUpdate {
  readonly aiMain?: ModelTarget;
  readonly aiFallbacks?: readonly ModelTarget[];
  readonly aiFast?: ModelTarget;
  readonly clearAiFast?: boolean;
  readonly aiVision?: ModelTarget;
  readonly clearAiVision?: boolean;
  readonly aiWriting?: ModelTarget;
  readonly clearAiWriting?: boolean;
  readonly aiAssistant?: ModelTarget;
  readonly clearAiAssistant?: boolean;
  readonly aiCuration?: ModelTarget;
  readonly clearAiCuration?: boolean;
  readonly aiOperations?: ModelTarget;
  readonly clearAiOperations?: boolean;
  readonly art?: ModelTarget;
  readonly stt?: ModelTarget;
  readonly profiles?: Readonly<Partial<Record<AiCapabilityProfileId, AiCapabilityPolicy>>>;
}

export interface EmbassyCustomProviderInput {
  readonly id: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly models: readonly string[];
  readonly key?: string;
}

export interface Embassy {
  readonly me: string;
  readonly settled: boolean;
  readonly city: EmbassyCity | null;
  readonly runs: boolean;
  readonly resident: boolean;
  readonly log: readonly LogEntry[];
  readonly keys: Readonly<Record<string, EmbassyKey>>;
  readonly apps?: Readonly<Record<string, readonly EmbassyAppKey[]>>;
  readonly services?: readonly string[];
  readonly switches?: readonly EmbassySwitch[];
  readonly socialAccounts?: readonly EmbassySocialAccount[];
  readonly socialRead?: readonly SocialPlatform[];
  readonly socialGrants?: readonly EmbassySocialGrant[];
  readonly socialEntities?: readonly EmbassySocialEntity[];
  readonly config?: EmbassyConfigState;
  readonly visitors?: readonly EmbassyVisitor[];
  readonly handles?: Readonly<Record<string, string>>;
}

export interface EmbassyModel {
  readonly sources: { readonly embassy: Source<Embassy>; readonly quota: Source<EmbassyQuota> };
  readonly commands: EmbassyCommands;
}

export interface EmbassyTodayOwner {
  readonly sub: string;
}

interface EmbassyAppsOwner {
  readonly sub: "apps";
}

interface EmbassyChannelsOwner {
  readonly sub: string;
  readonly city: string;
  readonly base: string;
}

interface EmbassyRolesOwner {
  readonly sub: "roles";
}

export interface EmbassyPlaces {
  "embassy.today": { kind: "list"; scope: "root"; owner: EmbassyTodayOwner };
  "embassy.apps": { kind: "list"; scope: "root"; owner: EmbassyAppsOwner };
  "embassy.channels": { kind: "list"; scope: "root"; owner: EmbassyChannelsOwner };
  "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "embassy.today": { kind: "list"; scope: "root"; owner: EmbassyTodayOwner };
    "embassy.apps": { kind: "list"; scope: "root"; owner: EmbassyAppsOwner };
    "embassy.channels": { kind: "list"; scope: "root"; owner: EmbassyChannelsOwner };
    "embassy.roles": { kind: "list"; scope: "root"; owner: EmbassyRolesOwner };
  }
}
