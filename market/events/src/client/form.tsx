/* 新建（new.tsx）、编辑（edit.tsx）活动共用的那张表（spec #350 的 B1、B2），照原型排：最宽 980，左边 330 的方形封面，右边一张表；窄的时候封面在上。
   右边从上往下：所属城、日历范围两颗药丸（编辑时只写值，pol: plain read-only values），大字的名称（只有它在页面上直接打，最多两行高），开始、结束两行（各一个日期框、一个钟点框）和右边的时区，
   再往下是照 Luma 排的一行行（行高不随内容变）：地点（点开一个浮层，见 Place）、介绍（点开一张纸）、标签（一个框，回车变成小块，见 Tags），再往下由用的人放（议程、活动选项、按钮）。
   表上的时间照时区写成墙上时间（「年-月-日T时:分」），提交时才换成时刻；改了开始，结束跟着挪同样多。只能挑现在以后：月历上今天以前的日子点不了、
   挑今天时钟点单子不列已经过了的；打的早于现在、结束早于开始的标红、写原因，交不了（编辑页原来的时间没动就照留着）。时区列全部，能搜（src/ui 的 ZonePicker） */
import { type CityHold, type CitySpace, spaceConflict } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Combobox, type ComboboxItem } from "@pol/ui-kit/combobox";
import { DatePicker } from "@pol/ui-kit/date-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { TagInput } from "@pol/ui-kit/tag-input";
import { Textarea } from "@pol/ui-kit/textarea";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { ZonePicker } from "@pol/ui-kit/zone-picker";
import { AlignLeft, CalendarRange, Hash, Landmark, Link2, MapPin } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { type Ev, type EvCity, TITLE_MAX } from "../model.ts";
import type { T } from "./kit.ts";
import { inputValue, localeNow, placeCounts, placeKey, SCOPE_HINTS, SCOPES, TAG_LEN, TAGS_MAX, tagCounts, zoned } from "./lib/ev.ts";

type City = EvCity;

export interface Draft {
  readonly title: string;
  readonly start: string;
  readonly end: string;
  readonly tz: string;
  readonly allDay?: boolean;
  readonly place: string;
  readonly link?: string;
  readonly space?: string;
  readonly about: string;
  readonly tags: readonly string[];
}

/* 一场现在的样子写成表 */
export const draftOf = (e: {
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly link?: string;
  readonly allDay?: boolean;
  readonly space?: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly tags?: readonly string[];
}): Draft => ({
  title: e.title,
  about: e.about,
  place: e.place,
  ...(e.link ? { link: e.link } : {}),
  ...(e.allDay ? { allDay: true } : {}),
  ...(e.space ? { space: e.space } : {}),
  start: inputValue(e.start, e.tz),
  end: e.end ? inputValue(e.end, e.tz) : "",
  tz: e.tz,
  tags: e.tags || [],
});

/** Resolves start/end timestamps of a draft, accounting for all-day mode (00:00 to 23:59 in d.tz). */
export function draftRange(d: Draft): { readonly start: number; readonly end: number | null } {
  if (d.allDay) {
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = (d.end.split("T")[0] ?? "") || sDay;
    return { start: zoned(`${sDay}T00:00`, d.tz), end: zoned(`${eDay}T23:59`, d.tz) };
  }
  return { start: zoned(d.start, d.tz), end: d.end ? zoned(d.end, d.tz) : null };
}

/* 结束早于（或等于）开始：标红、按钮按不了 */
export const endBad = (d: Draft): boolean => {
  if (d.allDay) {
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = d.end.split("T")[0] ?? "";
    return !!eDay && eDay < sDay;
  }
  return !!d.end && !(zoned(d.end, d.tz) > zoned(d.start, d.tz));
};

/* 新挑的时间早于现在（到分钟）：开始、结束哪个是。was 是编辑前的样子，原来的时刻没动就不算（过去的活动照样能改别的） */
export function pastOf(d: Draft, was?: Draft): { start: boolean; end: boolean } {
  if (d.allDay) {
    const today = inputValue(Date.now(), d.tz).split("T")[0] ?? "";
    const sDay = d.start.split("T")[0] ?? "";
    const eDay = d.end.split("T")[0] ?? "";
    const movedStart = !was || sDay !== (was.start.split("T")[0] ?? "");
    const movedEnd = !was || eDay !== (was.end.split("T")[0] ?? "");
    return { start: !!sDay && sDay < today && movedStart, end: !!eDay && eDay < today && movedEnd };
  }
  const now = Math.floor(Date.now() / 60e3) * 60e3;
  const moved = (k: "start" | "end"): boolean => !was || zoned(d[k], d.tz) !== zoned(was[k], was.tz);
  const start = zoned(d.start, d.tz),
    end = d.end ? zoned(d.end, d.tz) : Number.NaN;
  return { start: start < now && moved("start"), end: end < now && moved("end") };
}

/* 时间哪里不对，给一句原因；没有就是空的 */
export function whenWhy(t: T, d: Draft, was?: Draft): string {
  const past = pastOf(d, was);
  if (past.start) return t("开始时间不能早于现在");
  if (endBad(d)) return t("结束时间须晚于开始时间");
  if (past.end) return t("结束时间不能早于现在");
  return "";
}

/* 表上的东西能不能交：名称、地点要写，开始要有，结束要晚于开始（不写就是不定），新挑的时间不早于现在。不能交给回一句原因 */
export function checkDraft(
  t: T,
  d: Draft,
  was?: Draft,
): string | { title: string; place: string; start: number; end: number | null; tz: string } {
  const title = d.title.trim(),
    place = d.place.trim();
  if (!title) return t("请先填写活动名称");
  const { start, end } = draftRange(d);
  if (!Number.isFinite(start)) return t("开始时间无效");
  const why = whenWhy(t, d, was);
  if (why) return why;
  if (!place) return t("请先填写地点");
  return { title, place, start, end, tz: d.tz };
}

/* 选择器的值不能是空字符串：「不属于任何城」用这个 */
export const NO_CITY = "none";

/* 顶上两颗药丸：所属城、日历范围。cities 不给（编辑页）所属城只写值；setScope 不给日历范围只写值。
   pol: a value that cannot be changed is shown as plain text, with no 「不能改」 note on each (QA 2026-11-19).
   日历范围的单子里每一种底下一句灰的，写谁看得到（lib/ev.ts 的 SCOPE_HINTS） */
export function Pills({
  t,
  city,
  cities,
  setCity,
  scope,
  setScope,
}: {
  readonly t: T;
  readonly city: City | null;
  readonly cities?: readonly City[];
  readonly setCity?: (id: string) => void;
  readonly scope: string;
  readonly setScope?: (s: string) => void;
}): ReactNode {
  const scopes = SCOPES(t);
  const hints = SCOPE_HINTS(t);
  const cityName = city?.name || t("不属于任何城");
  return (
    <div className="ev-pills">
      {cities && setCity ? (
        <Select value={city?.id || NO_CITY} onValueChange={setCity}>
          <SelectTrigger className="ev-pill" aria-label={t("所属城")}>
            <Landmark aria-hidden />
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="start">
            {cities.map((x) => (
              <SelectItem key={x.id} value={x.id}>
                {x.name}
              </SelectItem>
            ))}
            <SelectItem value={NO_CITY}>{t("不属于任何城")}</SelectItem>
          </SelectContent>
        </Select>
      ) : (
        <span className="ev-pill" data-locked="">
          <Landmark aria-hidden />
          <span>{cityName}</span>
        </span>
      )}
      {setScope ? (
        <Select value={scope} onValueChange={setScope}>
          <SelectTrigger className="ev-pill" aria-label={t("日历范围")}>
            <CalendarRange aria-hidden />
            <SelectValue />
          </SelectTrigger>
          <SelectContent align="end">
            {Object.entries(scopes).map(([k, name]) => (
              <SelectItem key={k} value={k} disabled={k === "polis" && !city} hint={hints[k]}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <span className="ev-pill" data-locked="">
          <CalendarRange aria-hidden />
          <span>{scopes[scope]}</span>
        </span>
      )}
    </div>
  );
}

/* 地点、标签的提示从哪来：list 是知道的活动，me 是我，city 是选的城 */
/* pol: ask is where place suggestions come from (V0.2 asked its server's /geo; here the model's places). The city keeps
   no list of its usual places yet (V0.2's polis/places): `common` is empty */
type Ask = (q: string, lang: string) => Promise<readonly { readonly label: string; readonly place: string }[]>;
export interface Hints {
  readonly recent: readonly string[];
  readonly common: readonly string[];
  readonly past: readonly string[];
  readonly tags: readonly string[];
  readonly spaces?: readonly CitySpace[];
  readonly spaceHolds?: readonly CityHold[];
  readonly ask?: Ask;
}
export function hintsOf(list: readonly Ev[], me: string, city: City | null, ask?: Ask): Hints {
  const mine = list.filter((e) => !e.src && (e.by === me || e.hosts.includes(me))).sort((a, b) => b.at - a.at);
  const ofCity = city ? list.filter((e) => e.polis === city.id) : [];
  const spaces = city?.spaces ?? [];
  return {
    /* 最近使用：我建的、我主办的，新建的在前，同一个地方（placeKey）只列一次 */
    recent: uniq(mine.map((e) => e.place)).slice(0, 5),
    common: spaces.map((s) => s.name),
    past: ofCity.length ? placeCounts(ofCity).map((x) => x.name) : [],
    tags: ofCity.length ? tagCounts(ofCity) : [],
    ...(spaces.length > 0 ? { spaces, spaceHolds: city?.spaceHolds ?? [] } : {}),
    ...(ask ? { ask } : {}),
  };
}

/* 去掉空的、同一个地方（placeKey）只留先见到的那一种写法 */
export function uniq(list: readonly string[], skip: readonly string[] = []): string[] {
  const seen = new Set(skip.map(placeKey));
  const out: string[] = [];
  for (const p of list) {
    const k = placeKey(p);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(String(p).trim().replace(/\s+/g, " "));
  }
  return out;
}

/* 名称、时间、地点、介绍、标签。hints 见 hintsOf；was 是编辑前的样子（新建没有） */
export function Fields({
  t,
  d,
  set,
  hints,
  was,
  eventId,
}: {
  readonly t: T;
  readonly d: Draft;
  readonly set: (p: Partial<Draft>) => void;
  readonly hints: Hints;
  readonly was?: Draft;
  readonly eventId?: string;
}): ReactNode {
  const lang = localeNow();
  const [sDay = "", sTime = ""] = d.start.split("T");
  /* 没写结束（以前建的不定结束的）：先当开始后两小时，改哪一半就用哪一半 */
  const endBase = d.end || (Number.isFinite(zoned(d.start, d.tz)) ? inputValue(zoned(d.start, d.tz) + 2 * 3600e3, d.tz) : d.start);
  const [eDay = "", eTime = ""] = d.end.split("T");
  const [bDay = "", bTime = ""] = endBase.split("T");
  /* 改了开始：结束跟着挪同样多，时长不变 */
  const start = (v: string): void => {
    const a = zoned(d.start, d.tz),
      b = zoned(v, d.tz),
      e = d.end ? zoned(d.end, d.tz) : Number.NaN;
    set({ start: v, ...(Number.isFinite(a) && Number.isFinite(b) && Number.isFinite(e) ? { end: inputValue(e + b - a, d.tz) } : {}) });
  };
  /* 只能挑现在以后：今天（按活动的时区）以前的日子点不了，挑今天时钟点从现在列起；结束不早于开始那天、那一刻 */
  const [today = "", nowHm = ""] = inputValue(Date.now(), d.tz).split("T");
  const endDay = eDay || bDay;
  // biome-ignore lint/complexity/useMathMinMax: two days written YYYY-MM-DD, compared as text; Math.max would make them NaN
  const endFrom = sDay > today ? sDay : today;
  const endMin = [endDay === today ? nowHm : "", endDay === sDay ? sTime : ""].sort().pop() || undefined;
  const past = pastOf(d, was);
  const bad = endBad(d) || past.end;
  const why = whenWhy(t, d, was);
  return (
    <>
      <textarea
        className="ev-title-in"
        rows={1}
        value={d.title}
        maxLength={TITLE_MAX}
        autoComplete="off"
        placeholder={t("活动名称")}
        aria-label={t("活动名称")}
        onChange={(x) => set({ title: x.target.value.replace(/\n/g, " ") })}
        onKeyDown={(x) => {
          if (x.key === "Enter") x.preventDefault();
        }}
      />
      <div className="ev-when">
        <div className="ev-fbox ev-when-rows">
          <div className="ev-when-row" data-bad={past.start ? "" : undefined}>
            <span className="ev-dot" aria-hidden />
            <span className="grow">{t("开始", { $ctx: "表单：开始时间" })}</span>
            <DatePicker
              aria-label={t("开始日期")}
              lang={lang}
              timeZone={d.tz}
              from={today}
              value={sDay}
              invalid={past.start}
              onChange={(x) => start(`${x}T${sTime}`)}
            />
            <TimePicker
              aria-label={t("开始时间")}
              lang={lang}
              {...(sDay === today ? { min: nowHm } : {})}
              value={sTime}
              invalid={past.start}
              onChange={(x) => start(`${sDay}T${x}`)}
            />
          </div>
          <div className="ev-when-row" data-bad={bad ? "" : undefined}>
            <span className="ev-dot end" aria-hidden />
            <span className="grow">{t("结束", { $ctx: "表单：结束时间" })}</span>
            <DatePicker
              aria-label={t("结束日期")}
              lang={lang}
              timeZone={d.tz}
              from={endFrom}
              value={eDay}
              invalid={bad}
              onChange={(x) => set({ end: `${x}T${eTime || bTime}` })}
            />
            <TimePicker
              aria-label={t("结束时间")}
              lang={lang}
              {...(endMin === undefined ? {} : { min: endMin })}
              value={eTime}
              invalid={bad}
              onChange={(x) => set({ end: `${eDay || bDay}T${x}` })}
            />
          </div>
        </div>
        <ZonePicker
          className="ev-tz"
          label={t("时区")}
          placeholder={t("搜城市、时区或 GMT+7")}
          lang={lang}
          value={d.tz}
          onChange={(tz) => set({ tz })}
        />
      </div>
      {why ? (
        <p className="say bad ev-when-why" role="alert">
          {why}
        </p>
      ) : null}
      <Place
        t={t}
        value={d.place}
        {...(d.space === undefined ? {} : { space: d.space })}
        startMs={zoned(d.start, d.tz)}
        endMs={zoned(endBase, d.tz)}
        {...(eventId === undefined ? {} : { eventId })}
        set={(place, space) => set(space === undefined ? { place } : { place, space })}
        hints={hints}
      />
      <About t={t} value={d.about} set={(about) => set({ about })} />
      <Tags t={t} tags={d.tags} set={(tags) => set({ tags })} hints={hints.tags} />
    </>
  );
}

/* 打的是一个网址：线上的活动，地点就是链接（和 lib/ev.js 的 mapLinks 同一个认法） */
const ONLINE = /^[a-z][\w+.-]*:\/\//i;
/* 停手多久才去问服务器（毫秒） */
const ASK_WAIT = 300;

/* 地点：一行写现在的地点（网址写成链接），点开一个贴着这一行的浮层，顶上一个框，打的字就是地点（最多 200 字）。
   框空着时列最近使用、本城常用地点；打字时先列本地对得上的（最近使用、本城常用、本城办过的），再列服务器给的提示（/geo，server/geo.py 去问 Photon），
   停手 ASK_WAIT 才问、只问自己的服务器；打的是网址就只有一项「线上链接」，不去问。存进 place 的只是一句字，没有坐标 */
function Place({
  t,
  value,
  space,
  startMs,
  endMs,
  eventId,
  set,
  hints,
}: {
  readonly t: T;
  readonly value: string;
  readonly space?: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly eventId?: string;
  readonly set: (place: string, space?: string) => void;
  readonly hints: Hints;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [remote, setRemote] = useState<{ label: string; place: string }[]>([]);
  const id = useId();
  const q = value.trim().replace(/\s+/g, " ");
  const online = ONLINE.test(q);
  const spaceByKey = new Map<string, CitySpace>();
  for (const sp of hints.spaces ?? []) {
    const k = placeKey(sp.name);
    if (k && !spaceByKey.has(k)) spaceByKey.set(k, sp);
  }
  const spaceHint = (sp: CitySpace): string => {
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      const taken = spaceConflict(hints.spaceHolds ?? [], sp.id, startMs, endMs, eventId ? { eventRef: eventId } : undefined);
      if (taken) return t("该时段已有安排");
    }
    const rule = sp.rule === "direct" ? t("直接预订") : sp.rule === "open" ? t("开放") : t("需审核");
    return [sp.cap > 0 ? t("{n}人", { n: sp.cap }) : "", rule].filter(Boolean).join(" · ");
  };
  useEffect(() => {
    setRemote([]);
    if (!open || online || q.length < 2) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      hints.ask?.(q, localeNow()).then(
        (items) => {
          if (!stop.signal.aborted) setRemote([...items]);
        },
        () => {},
      );
    }, ASK_WAIT);
    return () => {
      clearTimeout(timer);
      stop.abort();
    };
  }, [open, q, online, hints.ask]);
  const pin = <MapPin aria-hidden />;
  const item = (p: string): ComboboxItem => {
    const sp = spaceByKey.get(placeKey(p));
    const hint = sp ? spaceHint(sp) : undefined;
    return { value: p, label: p, ...(hint ? { hint } : {}), icon: pin };
  };
  let groups: { heading?: string; items: ComboboxItem[] }[];
  if (online) groups = [{ items: [{ value: q, label: q, hint: t("线上链接"), icon: <Link2 aria-hidden /> }] }];
  else if (!q)
    groups = [
      { heading: t("最近使用", { $ctx: "地点浮层的一组：我建过、主办过的活动用过的地点" }), items: hints.recent.map(item) },
      { heading: t("本城常用地点"), items: uniq(hints.common, hints.recent).map(item) },
    ];
  else {
    const want = placeKey(q);
    const local = uniq([...hints.recent, ...hints.common, ...hints.past])
      .filter((p) => placeKey(p).includes(want))
      .slice(0, 6);
    const seen = new Set(local.map(placeKey));
    const far = remote.filter((x) => {
      const k = placeKey(x.place);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    groups = [
      { items: local.map(item) },
      {
        items: far.map((x) => ({
          value: x.place,
          label: x.label,
          hint: x.place.startsWith(`${x.label}, `) ? x.place.slice(x.label.length + 2) : x.place === x.label ? undefined : x.place,
          icon: pin,
        })),
      },
    ];
  }
  const updatePlace = (next: string): void => {
    if (!hints.spaces || hints.spaces.length === 0) {
      set(next);
      return;
    }
    const matched = spaceByKey.get(placeKey(next));
    set(next, matched ? matched.id : "");
  };
  const pick = (p: string): void => {
    updatePlace(p);
    setOpen(false);
  };
  const pickedSpace = space ? (hints.spaces ?? []).find((s) => s.id === space) : undefined;
  const takenNow =
    pickedSpace && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? spaceConflict(hints.spaceHolds ?? [], pickedSpace.id, startMs, endMs, eventId ? { eventRef: eventId } : undefined)
      : undefined;
  return (
    <>
      <Combobox
        open={open}
        onOpenChange={setOpen}
        trigger={
          <button
            type="button"
            className="ev-fbox ev-srow"
            data-online={online ? "" : undefined}
            aria-label={t("地点")}
            aria-describedby={id}
          >
            {online ? <Link2 className="ev-opt-i" aria-hidden /> : <MapPin className="ev-opt-i" aria-hidden />}
            <span id={id} className={q ? "grow ev-srow-v" : "grow ev-srow-ph"}>
              {q || t("添加地点")}
            </span>
          </button>
        }
        label={t("地点")}
        placeholder={t("输入地点或线上链接")}
        maxLength={200}
        text={value}
        onTextChange={updatePlace}
        groups={groups}
        onPick={pick}
        onEnter={() => setOpen(false)}
        footer={!online && q && remote.length ? "© OpenStreetMap" : undefined}
      />
      {takenNow ? (
        <p className="say bad ev-when-why" role="alert">
          {t("该时段已有安排")}
        </p>
      ) : null}
    </>
  );
}

/* 介绍：一行写前两行（多的省略），空着写灰的「添加介绍」；点开一张纸，里面一个定高、能滚的框（最多 4000 字），数着字，按完成收起 */
function About({ t, value, set }: { readonly t: T; readonly value: string; readonly set: (about: string) => void }): ReactNode {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = value.trim();
  return (
    <>
      <button
        type="button"
        className="ev-fbox ev-srow ev-srow-about"
        aria-label={t("介绍")}
        aria-describedby={id}
        onClick={() => setOpen(true)}
      >
        <AlignLeft className="ev-opt-i" aria-hidden />
        <span id={id} className={shown ? "grow ev-srow-clamp" : "grow ev-srow-ph"}>
          {shown || t("添加介绍")}
        </span>
      </button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t("介绍")}
        closeLabel={t("关闭")}
        actions={
          <Button variant="primary" onClick={() => setOpen(false)}>
            {t("完成")}
          </Button>
        }
      >
        <Textarea className="ev-about-in" aria-label={t("介绍")} maxLength={4000} value={value} onChange={(x) => set(x.target.value)} />
        <p className="ev-about-n">{value.length}/4000</p>
      </Sheet>
    </>
  );
}

/* 标签：一个框（src/ui 的 TagInput），回车、逗号把打的字变成一块，打字时列本城用过的；最多 3 个、每个最多 20 字（lib/ev.js 的 cleanTags 同一条规矩） */
function Tags({
  t,
  tags,
  set,
  hints,
}: {
  readonly t: T;
  readonly tags: readonly string[];
  readonly set: (tags: string[]) => void;
  readonly hints: readonly string[];
}): ReactNode {
  return (
    <TagInput
      className="ev-fbox ev-tagrow"
      icon={<Hash className="ev-opt-i" aria-hidden />}
      label={t("标签")}
      removeLabel={(tag) => t("移除标签 {tag}", { tag })}
      placeholder={t("添加标签")}
      value={[...tags]}
      onChange={set}
      suggestions={[...hints]}
      max={TAGS_MAX}
      maxLength={TAG_LEN}
    />
  );
}

/* 左边封面、右边一张表；窄的时候上下排 */
export function Layout({ cover, children }: { readonly cover: ReactNode; readonly children: ReactNode }): ReactNode {
  return (
    <div className="ev-form">
      <div className="ev-form-l">{cover}</div>
      <div className="ev-form-r">{children}</div>
    </div>
  );
}
