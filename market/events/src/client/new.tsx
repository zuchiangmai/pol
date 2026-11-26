/* 新建活动（/events/new）与复制活动（/events/new/copy/<一场>）：
   桌面端左表单 + 右粘性实时海报工作台，窄屏海报自动收至顶部 16:9。
   全页消灭多余弹层：地点原地输入+聚焦联想（不做选空间/占用条）、会议链接独立一行（粘贴邀请自动提取 URL）、
   介绍原地自增高输入、封面直接唤起选图且 8 色 + 6 纹样排在海报下方直选。
   不设点击收缩：议程空时仅占一行「添加议程环节」，点按原地增行；所属城与可见范围放在底部发布区，并实时一句话说明审核与同步后果。 */
import { isStandIn } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { TagInput } from "@pol/ui-kit/tag-input";
import { Textarea } from "@pol/ui-kit/textarea";
import { AlignLeft, Hash, Landmark } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { type Ev, type EvAgendaPart, type EvCity, type EvFields, type Scope, TITLE_MAX } from "../model.ts";
import {
  CoHostPicker,
  CreateWhen,
  type DraftAgendaRow,
  InlineAgenda,
  InlinePlace,
  PosterWorkbench,
  type RepeatState,
} from "./create-parts.tsx";
import { checkDraft, type Draft, draftOf, draftRange, hintsOf, NO_CITY, whenWhy } from "./form.tsx";
import { coverOf, type Kit, residents } from "./kit.ts";
import {
  buildSeriesDates,
  cleanTags,
  HOUR,
  hm,
  inputValue,
  localTz,
  motifOf,
  randomStyle,
  SCOPES,
  shiftDay,
  TAG_LEN,
  TAGS_MAX,
  wall,
  weekOn,
  zoned,
} from "./lib/ev.ts";
import { Options, type Opts } from "./options.tsx";

const SCOPE_KEYS: readonly Scope[] = ["public", "polis", "link"];
const scopeOf = (s: string): Scope => SCOPE_KEYS.find((x) => x === s) ?? "public";

function initialDraft(like?: Ev): Draft {
  if (like) {
    const start = like.start > Date.now() ? like.start : weekOn(like);
    return draftOf({ ...like, start, end: like.end === null ? null : start + like.end - like.start });
  }
  const tz = localTz();
  const day = inputValue(Date.now() + 24 * HOUR, tz).split("T")[0] ?? "";
  return { title: "", about: "", place: "", link: "", tags: [], tz, start: `${day}T19:00`, end: `${day}T21:00` };
}

function initialAgenda(like?: Ev): DraftAgendaRow[] {
  if (!like || like.agenda.length === 0) return [];
  const start = like.start > Date.now() ? like.start : weekOn(like);
  const shift = start - like.start;
  return like.agenda.map((part, i) => ({
    id: `like-${i}`,
    time: hm(wall(part.at + shift, like.tz)),
    title: part.title,
    who: part.who,
    ...(part.by ? { by: part.by } : {}),
  }));
}

function buildAgendaParts(rows: readonly DraftAgendaRow[], day: string, startMs: number, tz: string): EvAgendaPart[] {
  const filled = rows.filter((r) => r.title.trim() !== "" || r.who.trim() !== "");
  const out: EvAgendaPart[] = [];
  for (const r of filled) {
    const t = r.time || "19:00";
    let at = zoned(`${day}T${t}`, tz);
    if (Number.isFinite(at) && Number.isFinite(startMs) && at < startMs - 6 * HOUR) {
      const next = zoned(`${shiftDay(day, 1)}T${t}`, tz);
      if (Number.isFinite(next)) at = next;
    }
    if (!Number.isFinite(at)) at = startMs;
    out.push({
      at,
      title: r.title.trim(),
      who: r.who.trim(),
      ...(r.by ? { by: r.by } : {}),
    });
  }
  return out;
}

export function NewPage({ k, like }: { readonly k: Kit; readonly like?: Ev | undefined }): ReactNode {
  const { t, me, a } = k;
  const cities: EvCity[] = k.city?.members.has(me) ? [k.city] : [];
  const [d, setD] = useState<Draft>(() => initialDraft(like));
  const [repeat, setRepeat] = useState<RepeatState>({ mode: "none", count: 4, skipped: [] });
  const [agenda, setAgenda] = useState<readonly DraftAgendaRow[]>(() => initialAgenda(like));
  const [picked, setPicked] = useState<string | null>(null);
  const now = k.city;
  const polis =
    picked ??
    (like?.polis && cities.some((c) => c.id === like.polis) ? like.polis : now && cities.some((c) => c.id === now.id) ? now.id : "");
  const [scopePick, setScope] = useState<string | null>(null);
  const scope = scopePick ?? (!like || (like.scope === "polis" && !polis) ? "public" : like.scope);
  const [host, setHost] = useState(me);
  const [cohosts, setCohosts] = useState<readonly string[]>(() => (like ? like.hosts.filter((x) => x !== me && !isStandIn(x)) : []));
  const [opts, setOpts] = useState<Opts>({ approve: !!like?.approve, plan: like?.plan ?? null, live: !!like?.live });
  const [err, setErr] = useState<{ readonly msg: string; readonly check: boolean; readonly field?: "title" | "place" }>({
    msg: "",
    check: false,
  });
  const [busy, setBusy] = useState(false);
  const [cover, setCover] = useState(() => (like && coverOf(like) ? like.cover : ""));
  const [file, setFile] = useState<File | null>(null);
  const [style, setStyle] = useState(() => (like ? { tint: like.tint || "", motif: motifOf(like) } : randomStyle()));

  const titleRef = useRef<HTMLTextAreaElement>(null);
  const placeRef = useRef<HTMLInputElement>(null);
  const going = useRef(false);

  const local = useMemo(() => (file ? a.preview(file) : ""), [file, a]);
  useEffect(
    () => () => {
      if (local) a.unpreview(local);
    },
    [local, a],
  );
  const kept = !local && like && cover ? coverOf(like) : null;
  const c = cities.find((x) => x.id === polis) ?? null;
  const reviewer = !!c && c.reviewer;
  const review = !!c && scope !== "link" && !reviewer;
  const all = k.world;
  const hints = useMemo(() => hintsOf([...all.values()], me, c, a.places), [all, me, c, a.places]);
  const owner = useMemo(() => ({ sub: polis, scope, review }), [polis, scope, review]);

  const [sDay = "", sTime = "19:00"] = d.start.split("T");
  const activeDates = useMemo(() => {
    if (repeat.mode === "none") return [sDay];
    const skip = new Set(repeat.skipped);
    const list = buildSeriesDates(sDay, repeat.mode, repeat.count).filter((day) => !skip.has(day));
    return list.length > 0 ? list : [sDay];
  }, [repeat, sDay]);

  const pickCity = (id: string): void => {
    const next = id === NO_CITY ? "" : id;
    setPicked(next);
    setHost(me);
    if (!next) setCohosts([]);
    if (!next && scope === "polis") setScope("public");
  };

  const problem = (): { readonly msg: string; readonly field?: "title" | "place" } => {
    if (!d.title.trim()) return { msg: t("请先填写活动名称"), field: "title" };
    const w = checkDraft(t, d);
    if (typeof w === "string") {
      if (!d.place.trim() && w === t("请先填写地点")) return { msg: w, field: "place" };
      return { msg: w };
    }
    if (scope === "polis" && !polis) return { msg: t("仅本城可见时，请先选择所属城") };
    return { msg: "" };
  };

  const curProblem = problem();
  const said = err.check ? (curProblem.msg === err.msg ? err.msg : "") : err.msg;
  const titleErr = err.check && err.field === "title" && curProblem.field === "title" ? curProblem.msg : "";
  const placeErr = err.check && err.field === "place" && curProblem.field === "place" ? curProblem.msg : "";

  const submit = async (): Promise<void> => {
    if (going.current) return;
    const why = problem();
    const w = checkDraft(t, d);
    if (why.msg || typeof w === "string") {
      setErr({ msg: why.msg || (typeof w === "string" ? w : ""), check: true, ...(why.field ? { field: why.field } : {}) });
      if (why.field === "title") {
        titleRef.current?.scrollIntoView({ block: "center" });
        titleRef.current?.focus();
      } else if (why.field === "place") {
        placeRef.current?.scrollIntoView({ block: "center" });
        placeRef.current?.focus();
      }
      return;
    }

    const hostList = [...new Set([host, ...cohosts.filter((x) => x !== host)])];
    const hasCustomHosts = like ? true : hostList.length > 1 || host !== me;
    const agendaParts = buildAgendaParts(agenda, sDay, w.start, d.tz);
    const linkVal = (d.link ?? "").trim();

    const baseBody: EvFields = {
      ...w,
      about: d.about.trim(),
      scope: scopeOf(scope),
      ...(linkVal ? { link: linkVal } : like?.link ? { link: "" } : {}),
      ...(d.allDay ? { allDay: true } : like?.allDay ? { allDay: false } : {}),
      ...(d.space ? { space: d.space } : {}),
      ...(polis ? { polis } : {}),
      ...(d.tags.length ? { tags: cleanTags(d.tags) } : like?.tags.length ? { tags: [] } : {}),
      ...(agendaParts.length > 0 || like?.agenda.length ? { agenda: agendaParts } : {}),
      ...(opts.approve ? { approve: true } : {}),
      ...(opts.plan ? { plan: opts.plan } : {}),
      ...(opts.live ? { live: true } : like?.live ? { live: false } : {}),
      ...(hasCustomHosts ? { hosts: hostList } : {}),
      ...(cover && !file ? { cover } : {}),
      ...(style.tint ? { tint: style.tint } : {}),
      motif: style.motif,
    };

    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    try {
      if (activeDates.length <= 1) {
        const id = like ? await a.copy(like, baseBody, file) : await a.create(baseBody, file);
        k.go(`/events/${id}`);
        return;
      }
      const seriesId = `s-${w.start.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const uploadedCover = file ? await a.uploadCover(null, await a.picture(file)) : "";
      const eDay = (d.end.split("T")[0] ?? "") || sDay;
      const eTime = d.end.split("T")[1] ?? "21:00";
      const spanDays = Math.max(0, Math.round((Date.parse(`${eDay}T00:00Z`) - Date.parse(`${sDay}T00:00Z`)) / (24 * HOUR)));
      let firstId = "";
      for (const occDay of activeDates) {
        const occStart = d.allDay ? zoned(`${occDay}T00:00`, d.tz) : zoned(`${occDay}T${sTime}`, d.tz);
        const occEndDay = spanDays > 0 ? shiftDay(occDay, spanDays) : occDay;
        const occEnd = d.allDay ? zoned(`${occEndDay}T23:59`, d.tz) : w.end !== null ? zoned(`${occEndDay}T${eTime}`, d.tz) : null;
        const occAgenda = buildAgendaParts(agenda, occDay, occStart, d.tz);
        const occBody: EvFields = {
          ...baseBody,
          start: occStart,
          end: occEnd,
          series: seriesId,
          ...(uploadedCover ? { cover: uploadedCover } : {}),
          ...(occAgenda.length > 0 ? { agenda: occAgenda } : {}),
        };
        const createdId = like && !firstId ? await a.copy(like, occBody, null) : await a.create(occBody, null);
        if (!firstId) firstId = createdId;
      }
      k.toast(t("已创建 {n} 场系列活动", { n: activeDates.length }));
      k.go(`/events/${firstId}`);
    } catch (x) {
      going.current = false;
      setBusy(false);
      setErr({ msg: (x as Error).message, check: false });
    }
  };

  const people = useMemo(
    () =>
      c
        ? [
            me,
            ...residents(k)
              .filter((x) => x !== me)
              .sort((x, y) => k.nameOf(x).localeCompare(k.nameOf(y))),
          ]
        : [],
    [c, me, k],
  );

  const hostPick =
    reviewer && !like ? (
      <Select
        value={host}
        onValueChange={(x) => {
          setPicked(polis);
          setHost(x);
          setCohosts((list) => list.filter((y) => y !== x));
        }}
      >
        <SelectTrigger className="ev-opt-sel" aria-label={t("主办", { $ctx: "活动选项的一行：这一场的首位主办" })}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align="end">
          {people.map((id) => (
            <SelectItem key={id} value={id}>
              {k.nameOf(id)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : undefined;

  const cohostsRow =
    c && people.length > 1 ? <CoHostPicker k={k} lead={host} cohosts={cohosts} candidates={people} onChange={setCohosts} /> : null;

  const quickTags = useMemo(() => {
    if (d.tags.length >= TAGS_MAX) return [];
    const chosen = new Set(d.tags.map((x) => x.toLowerCase()));
    return hints.tags.filter((x) => !chosen.has(x.toLowerCase())).slice(0, 8);
  }, [d.tags, hints.tags]);

  const addQuickTag = (tag: string): void => {
    if (d.tags.length >= TAGS_MAX) return;
    if (d.tags.some((x) => x.toLowerCase() === tag.toLowerCase())) return;
    setD((x) => ({ ...x, tags: [...x.tags, tag] }));
  };

  const range = draftRange(d);
  const scopes = SCOPES(t);
  const consequence =
    scope === "link"
      ? t("不进入任何日历、无需审核，收到链接的人可打开和报名")
      : !c
        ? t("不关联城邦，发布后通过链接分享与报名")
        : review
          ? t("提交后可立即分享链接；经 {city} 策展通过后进入社区日历", { city: c.name })
          : scope === "polis"
            ? t("发布后进入 {city} 社区日历，仅本城居民可见", { city: c.name })
            : t("发布后直接进入 {city} 社区日历，所有人可见", { city: c.name });

  const posterId = polis || "8c00";
  const hostLine = [host, ...cohosts]
    .filter(Boolean)
    .map((who) => k.nameOf(who))
    .join(" · ");
  const repeatBadge =
    repeat.mode === "daily" && activeDates.length > 1
      ? t("每天 · 共 {n} 场", { n: activeDates.length })
      : repeat.mode === "weekly" && activeDates.length > 1
        ? t("每周 · 共 {n} 场", { n: activeDates.length })
        : "";

  const submitLabel =
    activeDates.length > 1
      ? review
        ? t("提交审核（{n} 场）", { n: activeDates.length })
        : t("发布 {n} 场", { n: activeDates.length })
      : review
        ? t("提交审核", { $ctx: "按钮：把这一场交给城里审，通过了才进城的日历" })
        : t("发布");

  return (
    <div className="ev-create">
      <div className="ev-create-main">
        <div className="ev-title-wrap">
          <textarea
            ref={titleRef}
            className="ev-title-in"
            rows={1}
            value={d.title}
            maxLength={TITLE_MAX}
            autoComplete="off"
            placeholder={t("活动名称")}
            aria-label={t("活动名称")}
            aria-invalid={titleErr ? true : undefined}
            onChange={(x) => setD((prev) => ({ ...prev, title: x.target.value.replace(/\n/g, " ") }))}
            onKeyDown={(x) => {
              if (x.key === "Enter") {
                x.preventDefault();
                placeRef.current?.focus();
              }
            }}
          />
          {titleErr ? (
            <p className="say bad ev-when-why" role="alert">
              {titleErr}
            </p>
          ) : null}
        </div>

        <CreateWhen t={t} d={d} set={(p) => setD((prev) => ({ ...prev, ...p }))} repeat={repeat} setRepeat={setRepeat} />

        <InlinePlace
          t={t}
          placeRef={placeRef}
          value={d.place}
          link={d.link ?? ""}
          {...(d.space === undefined ? {} : { space: d.space })}
          startMs={range.start}
          endMs={range.end ?? range.start + 2 * HOUR}
          hints={hints}
          {...(placeErr ? { error: placeErr } : {})}
          onPlaceChange={(place, space) => setD((prev) => ({ ...prev, place, ...(space === undefined ? {} : { space }) }))}
          onLinkChange={(link) => setD((prev) => ({ ...prev, link }))}
        />

        <div className="ev-fbox ev-about-card">
          <div className="ev-about-card-h">
            <AlignLeft className="ev-opt-i" aria-hidden />
            <span>{t("介绍")}</span>
            <span className="ev-about-count">{d.about.length}/4000</span>
          </div>
          <Textarea
            className="ev-about-inline"
            aria-label={t("介绍")}
            placeholder={t("添加活动介绍（选填）")}
            maxLength={4000}
            rows={3}
            value={d.about}
            onChange={(x) => setD((prev) => ({ ...prev, about: x.target.value }))}
          />
        </div>

        <div className="ev-tags-wrap">
          <TagInput
            className="ev-fbox ev-tagrow"
            icon={<Hash className="ev-opt-i" aria-hidden />}
            label={t("标签")}
            removeLabel={(tag) => t("移除标签 {tag}", { tag })}
            placeholder={t("添加标签")}
            value={[...d.tags]}
            onChange={(tags) => setD((prev) => ({ ...prev, tags }))}
            suggestions={[...hints.tags]}
            max={TAGS_MAX}
            maxLength={TAG_LEN}
          />
          {quickTags.length > 0 ? (
            <fieldset className="ev-quick-tags" aria-label={t("常用标签")}>
              {quickTags.map((tag) => (
                <button key={tag} type="button" className="ev-quick-tag" onClick={() => addQuickTag(tag)}>
                  + {tag}
                </button>
              ))}
            </fieldset>
          ) : null}
        </div>

        <InlineAgenda t={t} rows={agenda} defaultTime={sTime} onChange={setAgenda} />

        <h4 className="ev-form-sec">{t("活动选项")}</h4>
        <Options t={t} value={opts} onChange={setOpts} planHint={t("仅作参考，不限制报名")} host={hostPick} extra={cohostsRow} />

        <section className="ev-fbox ev-pub-box" aria-label={t("发布去向")}>
          <div className="ev-pub-row">
            <span className="ev-pub-k">{t("所属城")}</span>
            <Select value={c?.id || NO_CITY} onValueChange={pickCity}>
              <SelectTrigger className="ev-pill" aria-label={t("所属城")}>
                <Landmark aria-hidden />
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="end">
                {cities.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.name}
                  </SelectItem>
                ))}
                <SelectItem value={NO_CITY}>{t("不属于任何城")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="ev-pub-row ev-pub-scope-row">
            <span className="ev-pub-k">{t("谁能看到")}</span>
            <fieldset className="ev-scope-seg" aria-label={t("日历范围")}>
              {SCOPE_KEYS.map((key) => {
                const disabled = key === "polis" && !c;
                const active = scope === key;
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={active}
                    disabled={disabled}
                    className={active ? "on" : undefined}
                    onClick={() => setScope(key)}
                  >
                    {scopes[key]}
                  </button>
                );
              })}
            </fieldset>
          </div>
          <p className="ev-pub-why">{consequence}</p>
          <div className="ev-new-slot">{k.renderSlot("events.new", owner)}</div>
        </section>

        <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(t, d)} onClick={() => void submit()}>
          {submitLabel}
        </Button>
        {said && !titleErr && !placeErr ? (
          <p className="say bad" role="alert">
            {said}
          </p>
        ) : null}
      </div>

      <PosterWorkbench
        k={k}
        id={posterId}
        d={d}
        style={style}
        localSrc={local}
        kept={kept}
        cityName={c?.name ?? ""}
        hostLine={hostLine}
        repeatBadge={repeatBadge}
        onPickFile={(pickedFile) => {
          if (!/^image\//.test(pickedFile.type)) {
            k.toast(t("仅支持图片"), true);
            return;
          }
          setFile(pickedFile);
        }}
        onClearCover={() => {
          setFile(null);
          setCover("");
        }}
        onStyleChange={(patch) => setStyle((prev) => ({ ...prev, ...patch }))}
      />
    </div>
  );
}
