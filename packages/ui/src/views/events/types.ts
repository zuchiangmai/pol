/* 活动界面各页共用的类型。一场活动（Ev）是应用折出来的（pol: market/events/src/fold.ts，形状照 V0.2 lib/ev.js，类型在 @pol/app-kit/views/events）；
   EventsApi 是交给界面的那一份（api）：应用交来的那一份，加上视图这一侧的纸（flows.js），加了动作就在这里补一行 */
import type { Ev as Folded, PersonLog as FoldedLog, Person as FoldedPerson, PictureRef } from "@pol/app-kit/views/events";

export type { PictureRef };

import type { ReactNode } from "react";
import type { ViewOs as OsHandle } from "../../os.ts";

/* V0.2's views were written against an Ev they could not change but did not mark readonly: the same shape, unmarked */
type Loose<T> =
  T extends ReadonlyMap<infer K, infer V>
    ? Map<K, Loose<V>>
    : T extends ReadonlySet<infer V>
      ? Set<V>
      : T extends readonly (infer U)[]
        ? Loose<U>[]
        : T extends (...args: never[]) => unknown
          ? T
          : T extends object
            ? { -readonly [P in keyof T]: Loose<T[P]> }
            : T;
export type Ev = Loose<Folded>;
export type Person = Loose<FoldedPerson>;
export type PersonLog = Loose<FoldedLog>;
export type City = NonNullable<ReturnType<OsHandle["city"]["get"]>>;
type Act = (e: Ev) => unknown;

export interface EventsApi {
  me: string;
  pref: Record<string, string>;
  setPref: (k: string, v: string) => void;
  world: () => Map<string, Ev>;
  /* 现在在哪座城；这座城的日历上列不列这一场；不在城里时列不列；跟我有没有关系 */
  here: () => City | null;
  ofCity: (e: Ev, c: City) => boolean;
  shown: (e: Ev) => boolean;
  involved: (e: Ev) => boolean;
  online: () => boolean;
  /* 记录变了；看着哪一场（也算看过它的审核结果） */
  onChange: (fn: () => void) => () => void;
  look: (id: string) => void;
  gone: (id: string) => boolean;
  cityOf: (e: Ev) => City | null;
  curates: (c: City | null) => boolean;
  /* pol: the cover to show (a file by its CID, or an address elsewhere); how many sign-ups wait for me (the tile) */
  coverOf: (e: Ev) => PictureRef | null;
  waiting: () => number;
  /* 审核结果的提醒：这台设备上看过的（since 以前签的都算看过；ids 是一场 → 那条 polis/review，lib/ev.js 的 unseenReviews 拿它比），看过一场 */
  reviewSeen: () => { since: number; ids: Record<string, string> };
  /* 报名结果的提醒（报名的人）：同上，ids 是一场 → 那次结果的 mark（lib/ev.js 的 unseenDecisions）；seeReview 两样一起算看过 */
  joinSeen: () => { since: number; ids: Record<string, string> };
  seeReview: (id: string) => void;
  /* 建一场：整场写在一条 ev/event 里，给回它的指纹；file 是新建页上传的封面图 */
  create: (body: Record<string, unknown>, file?: File | null) => Promise<string>;
  edit: (e: Ev, body: Record<string, unknown>) => Promise<unknown>;
  addSegment: Act;
  pickSpeaker: (e: Ev, i: number) => void;
  pickCover: Act;
  pickStyle: Act;
  /* 新建页的封面、底色那两张纸：给回选的图（{ file }）、移除（{ id: "" }）、底色的键；关掉是 null */
  chooseCover: (has: boolean) => Promise<{ file?: File; id?: string } | null>;
  chooseStyle: (cur: { tint: string; motif: string; h: number }, cover: boolean) => Promise<{ tint: string; motif: string } | null>;
  drawMedal: Act;
  pickGoing: Act;
  pickCrew: Act;
  invite: Act;
  pickTeam: Act;
  scan: () => unknown;
  ics: (e: Ev) => void;
  stampCode: Act;
  join: Act;
  /* 现取一遍这一场的记录，再看我是不是主办；取不到抛出原因 */
  hostNow: (e: Ev) => Promise<boolean>;
  leave: Act;
  state: (e: Ev, to: string) => Promise<unknown>;
  /* 复制活动（new.tsx 照一场填好的新建页）：表上改好的整场（同 create），照原来那一场带上挪好的议程、封面、其他主办，给回新一场的指纹 */
  copy: (e: Ev, body: { start: number; end: number | null; tz: string } & Record<string, unknown>, file?: File | null) => Promise<string>;
  /* 主办名单（hosts.tsx）：能加成主办的人（本城居民、友人、报名的人）；整份签一条 ev/hosts */
  hostPicks: (e: Ev) => string[];
  setHosts: (e: Ev, hosts: string[]) => Promise<unknown>;
  /* 名单（manage/guests.tsx）：通过、不通过几个人（一人一条 ev/ok，不通过可附给本人看的原因）；撤销一个人的签到（ev/check 的 undo） */
  decide: (e: Ev, whos: string[], ok: boolean, why?: string) => Promise<unknown>;
  uncheck: (e: Ev, who: string) => Promise<unknown>;
  /* 名单上勾了几个人一起签到、撤销签到：一人照旧签一条（签到连同徽章凭证），签完一起发一次 */
  checkInMany: (e: Ev, whos: string[]) => Promise<boolean>;
  uncheckMany: (e: Ev, whos: string[]) => Promise<unknown>;
  /* 门票与签到（#372）：现签一张门票、给回要画成二维码的字；读扫到的码（验过签名，why 是 lib/ticket.ts 的原因，读不出是 "bad"）；
     主办签到（ok 是先通过、add 是先加进名单，同时签徽章凭证）、撤销；服务器拒收了签到的人 */
  ticket: (e: Ev) => Promise<string>;
  readTicket: (e: Ev, code: string) => Promise<{ who: string; why: string; ticket: unknown }>;
  checkIn: (e: Ev, who: string, how?: { ticket?: unknown; ok?: boolean; add?: boolean }) => Promise<boolean>;
  undoCheck: (e: Ev, who: string) => Promise<boolean>;
  refused: (e: Ev) => ReadonlySet<string>;
  /* 签到页现场加入的候选：本城居民和待领签证、友人里能加的，不含已在名单上的（同 pickPeople 报名那张纸） */
  walkIns: (e: Ev) => string[];
  /* pol：地点提示（V0.2 问服务器的 /geo），还没有，调用时说明原因 */
  places: (q: string, lang: string) => Promise<readonly { label: string; place: string }[]>;
}

/* 一场活动的每一页、管理页的每个标签拿到的都是这一份 */
export interface PageProps {
  os: OsHandle;
  api: EventsApi;
  e: Ev;
  /* 此刻：before、day、after、cancelled（lib/ev.js 的 moment） */
  m: string;
  now: number;
  /* 我在这一场是谁：host、mod、crew，都不是是空的（lib/ev.js 的 roleOf） */
  role: string;
  /* 包一下动作：出错弹一条提示 */
  run: (fn: () => unknown) => () => void;
  renderSlot?: (name: string, owner: unknown) => ReactNode;
  /* 别的应用往这一场里放东西时拿到的上下文（{ sub: 这一场 }），重画时不变 */
  owner: { sub: string };
}
