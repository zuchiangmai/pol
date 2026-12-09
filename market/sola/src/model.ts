import type { Source } from "@pol/app-kit";
import type { SolaCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.sola": SolaModel;
  }
}

export const NOT_IN_OFFICE = "Only coordinators and curators can choose what’s posted.";

export const FROM = "Social Layer";

export const SERVICE_MISSING = "This server doesn’t have Social Layer Outbox turned on.";

export const SPACE_FIRST = "This event can’t go to Social Layer until its space booking is approved.";

export const NO_EVENT = "Can’t find this event.";

export const KINDS = [
  "talk",
  "panel",
  "workshop",
  "activity",
  "seminar",
  "conference",
  "meetup",
  "networking",
  "training",
  "exhibition",
  "other",
  "hackathon",
  "demoday",
  "social",
  "openmic",
  "wellness",
] as const;

const KIND_PATTERNS: readonly (readonly [(typeof KINDS)[number], RegExp])[] = [
  ["hackathon", /\bhackathons?\b|黑客松/i],
  ["demoday", /\bdemo\s*days?\b|路演/i],
  ["openmic", /\bopen\s*mics?\b|开放麦/i],
  ["conference", /\bconferences?\b|\bsummits?\b|\bsymposiums?\b|峰会|大会/i],
  ["exhibition", /\bexhibitions?\b|\bexpos?\b|\bshowcases?\b|\bgallery\b|展览|画展/i],
  ["panel", /\bpanels?\b|\broundtables?\b|\bfiresides?\b|\bdebates?\b|圆桌|对谈|辩论/i],
  ["seminar", /\bseminars?\b|\bcolloquiums?\b|研讨会/i],
  ["training", /\btrainings?\b|\bbootcamps?\b|\bcourses?\b|训练营|培训/i],
  ["workshop", /\bworkshops?\b|\bhands[- ]on\b|\bbuild\s+with\b|\blessons?\b|\brehearsals?\b|工作坊|实操|手作/i],
  ["talk", /\btalks?\b|\blectures?\b|\bkeynotes?\b|讲座|演讲|分享会/i],
  [
    "wellness",
    /\byoga\b|\bmeditat\w*\b|\bzen\b|\bbreathwork\b|\bhealing\b|\bmindfulness\b|\bwellness\b|\bsound\s+bath\b|冥想|瑜伽|正念|疗愈|八段锦|太极/i,
  ],
  ["networking", /\bnetworking\b|\bmixers?\b|\bspeed\s+friending\b|破冰|社交酒会/i],
  [
    "activity",
    /\bworkouts?\b|\bmobility\b|\bstrength\b|\bfitness\b|\brunning\b|\bhikes?\b|\bhiking\b|\bclimb\w*\b|\bbadminton\b|\btennis\b|\bpaddle\b|徒步|夜跑|晨跑|健身|球局|运动/i,
  ],
  [
    "social",
    /\blunch\b|\bdinner\b|\bbrunch\b|\bbreakfast\b|\bparty\b|\bopen\s+jam\b|\bconcert\b|\bgame\s+night\b|\bhappy\s+hour\b|\bpotluck\b|聚餐|晚餐|午餐|早午餐|派对|茶叙|桌游|音乐会/i,
  ],
  ["meetup", /\bmeetups?\b|\breading\s+(?:club|group)\b|\bbook\s+club\b|\bsalons?\b|\boffice\s+hours?\b|读书会|共读|聚会|沙龙/i],
];

export function inferSolaKind(title: string, tags: readonly string[] = []): string {
  for (const raw of tags) {
    const slug = raw
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, "");
    const direct = KINDS.find((k) => k === slug);
    if (direct) return direct;
  }
  const haystack = [...tags, title].join(" ");
  for (const [kind, pattern] of KIND_PATTERNS) {
    if (pattern.test(haystack)) return kind;
  }
  return "";
}

type SolaPolicy = "auto" | "pick" | "off";

export interface SolaCity {
  readonly id: string;
  readonly name?: string;
}

export interface SolaGroupRef {
  readonly id: string;
  readonly name: string;
  readonly nickname: string;
}

export interface SolaAccount {
  readonly id: string;
  readonly name: string;
  readonly address?: string;
}

export interface SolaBind {
  readonly rec: string;
  readonly by: string;
  readonly at: number;
  readonly group: SolaGroupRef;
  readonly account: SolaAccount | null;
  readonly via: string;
}

export interface SolaRule {
  readonly rec: string;
  readonly policy: SolaPolicy;
  readonly kind: string;
  readonly venues: Readonly<Record<string, string>>;
  readonly names: Readonly<Record<string, string>>;
}

export interface SolaPicks {
  readonly host: boolean | null;
  readonly city: boolean | null;
  readonly venue: string | null;
  readonly kind: string | null;
  readonly pending: boolean;
}

export interface SolaSource {
  readonly from: string;
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly seen: number;
  readonly gid: string;
  readonly series: string;
  readonly venueId?: string;
}

export interface SolaHost {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly own?: boolean;
}

export type SolaScope = "public" | "polis" | "link";

export interface SolaSpace {
  readonly name: string;
  readonly standing: "ok" | "wait" | "no";
  readonly why: string;
  readonly lost?: true;
}

export interface SolaEvent {
  readonly id: string;
  readonly polis: string;
  readonly host: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly spaceId?: string;
  readonly link?: string;
  readonly agenda?: readonly { readonly at: number; readonly title: string; readonly who: string }[];
  readonly scope: SolaScope;
  readonly review: "ok" | "" | "no";
  readonly state: "upcoming" | "cancelled";
  readonly stateFrom: string;
  readonly src: SolaSource | null;
  readonly srcHosts: readonly SolaHost[];
  readonly trash: boolean;
  readonly plan: number | null;
  readonly image: string;
  readonly tags?: readonly string[];
  readonly pending: boolean;
  readonly space: SolaSpace | null;
}

type SolaSendState = "sent" | "queued" | "pending" | "unlisted" | "cancelled" | "failed";

export interface SolaSent {
  readonly state: SolaSendState;
  readonly url?: string;
  readonly at?: number;
  readonly why?: string;
  readonly said?: string;
  readonly due?: number;
  readonly id?: string;
}

interface SolaAutoStatus {
  readonly key: string;
  readonly at?: number;
  readonly ok?: boolean;
  readonly said?: string;
  readonly next?: number;
}

export interface SolaStatus {
  readonly on: boolean;
  readonly here: boolean;
  readonly broken: boolean;
  readonly account: SolaAccount | null;
  readonly host: string;
  readonly events: Readonly<Record<string, SolaSent>>;
  readonly auto: SolaAutoStatus | null;
}

export interface SolaFollow {
  readonly group: SolaGroupRef;
  readonly on: boolean;
  readonly tags: readonly string[];
  readonly rec: string;
  readonly at: number;
}

export interface SolaGrant {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly on: boolean;
  readonly auto: { readonly key: string; readonly since: string; readonly weekly: boolean } | null;
  readonly tags: readonly string[];
  readonly host: string;
  readonly group: SolaGroupRef;
}

export interface SolaAccountRow {
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly url: string;
  readonly n: number;
  readonly who: string;
}

export interface SolaRemote {
  readonly id: string;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly place: string;
  readonly venueId?: string;
  readonly url: string;
  readonly external: string;
  readonly host: string;
  readonly group: SolaGroupRef;
  readonly series: string;
  readonly cancelled: boolean;
  readonly image: string;
  readonly plan: number | null;
  readonly hosts: readonly SolaHost[];
  readonly tags?: readonly string[];
  readonly full: boolean;
}

export interface SolaDrift {
  readonly title?: string;
  readonly start?: number;
  readonly end?: number | null;
  readonly place?: string;
  readonly tz?: string;
  readonly plan?: number | null;
  readonly image?: string;
  readonly srcHosts?: readonly SolaHost[];
  readonly cancelled?: boolean;
  readonly restore?: boolean;
}

export interface SolaLayer {
  readonly city: { readonly id: string; readonly name: string } | null;
  readonly me: string;
  readonly reviewer: boolean;
  readonly coordinator: boolean;
  readonly reviewers: ReadonlySet<string>;
  readonly residents: readonly string[];
  readonly served: boolean;
  readonly events: ReadonlyMap<string, SolaEvent>;
  readonly bind: SolaBind | null;
  readonly rule: SolaRule;
  readonly picks: ReadonlyMap<string, SolaPicks>;
  readonly follows: readonly SolaFollow[];
  readonly skips: ReadonlySet<string>;
  readonly autos: ReadonlyMap<string, SolaGrant>;
  readonly accounts: readonly SolaAccountRow[];
  readonly status: SolaStatus | null;
  readonly spaces?: readonly { readonly id: string; readonly name: string }[];
}

export interface SolaBoardEvent {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly tz: string;
  readonly send: boolean;
}

export interface SolaBoardRead {
  readonly group: string;
  readonly on: boolean;
  readonly events: readonly SolaBoardEvent[];
}

export interface SolaBoard {
  readonly may: boolean;
  readonly served: boolean;
  readonly read: SolaBoardRead | null;
}

export interface SolaModel {
  readonly sources: {
    readonly layer: Source<SolaLayer>;
    readonly board: Source<SolaBoard>;
  };
  readonly commands: SolaCommands;
  refresh(): Promise<void>;
}
