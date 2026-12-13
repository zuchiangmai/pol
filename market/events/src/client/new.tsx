import {
  CAPABILITY_IDS,
  type CapabilityId,
  CONTACT_CHANNELS,
  defaultHostApplyDef,
  isCameraPhotoFileLike,
  isImageFileLike,
  isStandIn,
  recordSlug,
  validateFormAnswers,
  verifiedHostsOf,
} from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import { shortName } from "@pol/ui";
import { prepareCameraImageBlob } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { FormRenderer } from "@pol/ui-kit/form-renderer";
import { TagInput } from "@pol/ui-kit/tag-input";
import { Textarea } from "@pol/ui-kit/textarea";
import { AlignLeft, Hash, Landmark } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { buildDraftSpaceSlots, effectiveSpaceEnd, findSpaceConflict, matchCitySpace } from "../helpers.ts";
import {
  type CheckinMode,
  type Created,
  type Ev,
  type EvAgendaPart,
  type EventSlotOwner,
  type EvFields,
  type Scope,
  TITLE_MAX,
} from "../model.ts";
import { CapabilityList } from "./capabilities.tsx";
import {
  CreateWhen,
  type DraftAgendaRow,
  HostsPicker,
  InlineAgenda,
  InlinePlace,
  PosterWorkbench,
  type RepeatState,
} from "./create-parts.tsx";
import { checkDraft, type Draft, draftOf, draftRange, hintsOf, whenWhy } from "./form.tsx";
import {
  CAPABILITY_META,
  type CreateDraft,
  capabilityOn,
  capabilityStatuses,
  decodeDraft,
  draftKeyOf,
  encodeDraft,
  installAddress,
} from "./jit.ts";
import { coverOf, hostCandidates, type Kit } from "./kit.ts";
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
const ABOUT_MAX = 4000;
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

function firstOf(like: Ev | undefined, me: string) {
  const base = like ? like.hosts.filter((x) => !isStandIn(x)) : [];
  return {
    d: initialDraft(like),
    repeat: { mode: "none", count: 4, skipped: [] } satisfies RepeatState,
    agenda: initialAgenda(like),
    hosts: me ? [...new Set([me, ...base])] : base,
    rules: { approve: !!like?.approve, plan: like?.plan ?? null } satisfies Opts,
    checkin: like?.checkin ?? "off",
    selected: new Set(like ? CAPABILITY_IDS.filter((id) => capabilityOn(like, id)) : []),
    cover: like && coverOf(like) ? like.cover : "",
    style: like ? { tint: like.tint || "", motif: motifOf(like) } : randomStyle(),
  };
}

const untouched = <T,>(now: T, was: T, kept: T): T => (now === was ? kept : now);

function formAfter(now: Draft, was: Draft, kept: Draft): Draft {
  const pick = <K extends keyof Draft>(key: K): Draft[K] => untouched(now[key], was[key], kept[key]);
  const allDay = pick("allDay");
  const link = pick("link");
  const space = pick("space");
  return {
    title: pick("title"),
    start: pick("start"),
    end: pick("end"),
    tz: pick("tz"),
    place: pick("place"),
    about: pick("about"),
    tags: pick("tags"),
    ...(allDay === undefined ? {} : { allDay }),
    ...(link === undefined ? {} : { link }),
    ...(space === undefined ? {} : { space }),
  };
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
  const c = k.city;
  const resident = !!c && c.loaded && (c.member || (me !== "" && c.members.has(me)));
  const loadingCity = !!c && !c.loaded;
  const canPublishCalendar = !!c && c.loaded;
  const verifiedHost = useMemo(() => {
    if (me === "" || !c) return false;
    if (k.forms.verifiedHosts) return k.forms.verifiedHosts.has(me);
    const signals = [...k.world.values()]
      .filter((e) => !e.src && e.review === "ok" && e.reviewBy !== "")
      .map((e) => ({ by: e.host, approved: true, at: e.reviewAt }));
    return verifiedHostsOf(k.forms.entries, signals).has(me);
  }, [me, c, k.forms.verifiedHosts, k.forms.entries, k.world]);
  const polis = c?.id ?? "";
  const [first] = useState(() => firstOf(like, me));
  const [d, setD] = useState<Draft>(first.d);
  const [repeat, setRepeat] = useState<RepeatState>(first.repeat);
  const [agenda, setAgenda] = useState<readonly DraftAgendaRow[]>(first.agenda);
  const [scopePick, setScope] = useState<string | null>(null);
  const defaultScope: Scope = canPublishCalendar ? (like?.scope === "polis" && !resident ? "public" : (like?.scope ?? "public")) : "link";
  const scope = scopePick ? scopeOf(scopePick) : defaultScope;
  const applyDef = useMemo(() => (polis ? defaultHostApplyDef(polis) : null), [polis]);
  const vettingDef = useMemo(
    () => (applyDef ? { ...applyDef, fields: applyDef.fields.filter((f) => f.id !== "topic") } : null),
    [applyDef],
  );
  const existingVetting = useMemo(
    () => (me ? k.forms.entries.find((x) => x.scope === "host-apply" && x.by === me && x.status !== "ok") : undefined),
    [k.forms.entries, me],
  );
  const [vettingValues, setVettingValues] = useState<Readonly<Record<string, unknown>>>(() => {
    const prev = existingVetting?.answers;
    const rawName = me ? k.nameOf(me) : "";
    const seedName = typeof prev?.name === "string" ? prev.name : rawName && rawName !== shortName(me) ? rawName : "";
    return {
      name: seedName,
      contact: prev?.contact ?? { channel: CONTACT_CHANNELS[0], value: "" },
      background: typeof prev?.background === "string" ? prev.background : "",
      link: typeof prev?.link === "string" ? prev.link : "",
    };
  });
  const [vettingCheck, setVettingCheck] = useState(false);
  const [hosts, setHosts] = useState<readonly string[]>(first.hosts);
  const [rules, setRules] = useState<Opts>(first.rules);
  const [checkin, setCheckin] = useState<CheckinMode>(first.checkin);
  const [selected, setSelected] = useState<ReadonlySet<CapabilityId>>(first.selected);
  const [focus, setFocus] = useState<CapabilityId | undefined>(undefined);
  const [keptCover, setKeptCover] = useState<CreateDraft["cover"]>(null);
  const [err, setErr] = useState<{ readonly msg: string; readonly check: boolean; readonly field?: "title" | "place" }>({
    msg: "",
    check: false,
  });
  const [busy, setBusy] = useState(false);
  const [cover, setCover] = useState(first.cover);
  const [file, setFile] = useState<File | null>(null);
  const [style, setStyle] = useState(first.style);

  const titleRef = useRef<HTMLTextAreaElement>(null);
  const placeRef = useRef<HTMLInputElement>(null);
  const vettingRef = useRef<HTMLElement>(null);
  const going = useRef(false);

  const local = useMemo(() => (file ? a.preview(file) : ""), [file, a]);
  useEffect(
    () => () => {
      if (local) a.unpreview(local);
    },
    [local, a],
  );
  const kept = local ? null : keptCover && cover === keptCover.cid ? keptCover : like && cover ? coverOf(like) : null;
  const draftKey = draftKeyOf(like?.id);
  const here: InternalRoute = like ? `/events/new/copy/${like.id}` : "/events/new";
  const rows = useMemo(() => capabilityStatuses(k.apps, (id) => selected.has(id)), [k.apps, selected]);
  const toolboxOwner = useMemo<EventSlotOwner>(
    () => ({ event: { city: polis, event: draftKey }, sub: draftKey, phase: "before", surface: "create", role: "host", from: here }),
    [polis, draftKey, here],
  );
  const edited = useRef(false);
  useLayoutEffect(() => {
    edited.current =
      d !== first.d ||
      agenda !== first.agenda ||
      repeat !== first.repeat ||
      scopePick !== null ||
      hosts !== first.hosts ||
      rules !== first.rules ||
      checkin !== first.checkin ||
      selected !== first.selected ||
      style !== first.style ||
      cover !== first.cover ||
      file !== null;
  });
  const restored = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (restored.current) return;
    restored.current = true;
    void a.draft(draftKey).then(
      (text) => {
        if (text === "" || !mounted.current) return;
        const back = decodeDraft(text);
        if (back) {
          const { scope: keptScope, cover: keptCoverRef } = back;
          setD((now) => formAfter(now, first.d, back.form));
          setAgenda((now) => untouched(now, first.agenda, back.agenda));
          setRepeat((now) => untouched(now, first.repeat, back.repeat));
          if (keptScope) setScope((now) => now ?? keptScope);
          setHosts((now) => untouched(now, first.hosts, back.hosts));
          setRules((now) => untouched(now, first.rules, back.rules));
          setCheckin((now) => untouched(now, first.checkin, back.checkin));
          setSelected((now) => untouched(now, first.selected, new Set(back.selected)));
          setStyle((now) => untouched(now, first.style, back.style));
          if (keptCoverRef) {
            setKeptCover(keptCoverRef);
            setCover((now) => untouched(now, first.cover, keptCoverRef.cid));
          }
          if (!edited.current) setFocus(back.focus);
        }
        void a.keepDraft(draftKey, "").catch(() => undefined);
      },
      () => {
        if (mounted.current) k.toast(t("Couldn’t read back your draft. It is still on this device; refresh to try again."), true);
      },
    );
  }, [a, draftKey, first, k, t]);
  const needsVetting = !!c && c.loaded && scope !== "link" && !resident && !c.reviewer && !verifiedHost;
  const review = !!c && scope !== "link" && !resident && !c.reviewer && (!verifiedHost || c.allowVisitors === false);
  const vettingErrors = useMemo(() => {
    if (!needsVetting || !vettingCheck || !vettingDef) return undefined;
    const raw = validateFormAnswers(vettingDef.fields, vettingValues);
    const out: Record<string, string> = {};
    for (const [kField, msg] of Object.entries(raw)) out[kField] = t(msg);
    return out;
  }, [needsVetting, vettingCheck, vettingDef, vettingValues, t]);
  const all = k.world;
  const spacesOn = k.apps.some((x) => x.name === "spaces" && x.enabled);
  const hints = useMemo(() => hintsOf([...all.values()], me, c, a.places, spacesOn), [all, me, c, a.places, spacesOn]);
  const owner = useMemo(() => ({ sub: polis, scope, review }), [polis, scope, review]);

  const [sDay = "", sTime = "19:00"] = d.start.split("T");
  const activeDates = useMemo(() => {
    if (repeat.mode === "none") return [sDay];
    const skip = new Set(repeat.skipped);
    const list = buildSeriesDates(sDay, repeat.mode, repeat.count).filter((day) => !skip.has(day));
    return list.length > 0 ? list : [sDay];
  }, [repeat, sDay]);

  const range = draftRange(d);
  const pickedSpace = useMemo(() => matchCitySpace(hints.spaces, d.place, d.space), [hints.spaces, d.place, d.space]);
  const spaceSlots = useMemo(() => buildDraftSpaceSlots(d, activeDates), [d, activeDates]);
  const spaceIssue = useMemo(
    () => findSpaceConflict(t, hints.spaceHolds ?? [], pickedSpace, spaceSlots, d.tz),
    [t, hints.spaceHolds, pickedSpace, spaceSlots, d.tz],
  );

  const problem = (): { readonly msg: string; readonly field?: "title" | "place" } => {
    if (!d.title.trim()) return { msg: t("Enter an event name first."), field: "title" };
    const w = checkDraft(t, d);
    if (typeof w === "string") {
      if (!d.place.trim() && w === t("Enter a location first.")) return { msg: w, field: "place" };
      return { msg: w };
    }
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
    if (spaceIssue) {
      setErr({ msg: spaceIssue.message, check: true, field: "place" });
      placeRef.current?.scrollIntoView({ block: "center" });
      placeRef.current?.focus();
      return;
    }
    if (needsVetting && vettingDef) {
      const rawVettingErrors = validateFormAnswers(vettingDef.fields, vettingValues);
      const firstVettingErr = Object.values(rawVettingErrors)[0];
      if (firstVettingErr !== undefined) {
        setVettingCheck(true);
        setErr({ msg: t(firstVettingErr), check: true });
        vettingRef.current?.scrollIntoView({ block: "center" });
        return;
      }
    }

    const hostList = [...new Set(hosts.filter((x) => x.trim() !== ""))];
    const switchOn = rows.filter((r) => r.setup === "ready" && selected.has(r.id)).map((r) => r.id);
    const hasCustomHosts = like ? true : hostList.length > 1 || (hostList[0] !== undefined && hostList[0] !== me);
    const agendaParts = buildAgendaParts(agenda, sDay, w.start, d.tz);
    const linkVal = (d.link ?? "").trim();
    const resolvedSpace = pickedSpace?.id ?? d.space;

    const baseBody: EvFields = {
      ...w,
      about: d.about.trim(),
      scope: scopeOf(scope),
      ...(linkVal ? { link: linkVal } : like?.link ? { link: "" } : {}),
      ...(d.allDay ? { allDay: true } : like?.allDay ? { allDay: false } : {}),
      ...(resolvedSpace ? { space: resolvedSpace } : {}),
      ...(d.tags.length ? { tags: cleanTags(d.tags) } : like?.tags.length ? { tags: [] } : {}),
      ...(agendaParts.length > 0 || like?.agenda.length ? { agenda: agendaParts } : {}),
      ...(rules.approve ? { approve: true } : {}),
      ...(rules.plan ? { plan: rules.plan } : {}),
      ...(checkin !== "off" ? { checkin } : like?.checkin && like.checkin !== "off" ? { checkin: "off" } : {}),
      ...(switchOn.includes("live") ? { live: true } : like?.live ? { live: false } : {}),
      ...(hasCustomHosts ? { hosts: hostList } : {}),
      ...(cover && !file ? { cover } : {}),
      ...(style.tint ? { tint: style.tint } : {}),
      motif: style.motif,
    };

    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    const made: Created[] = [];
    const arrive = (): void => {
      const first = made[0] ? recordSlug(made[0].id, baseBody.title ?? "", [...k.world.keys(), ...made.map((m) => m.id)]) : "";
      const left = made.reduce((n, m) => n + m.unfinished.length, 0);
      if (left > 0) {
        k.toast(t("The event is made, but {n} setting(s) did not save. Turn them on again in settings.", { n: left }), true);
        k.go(`/events/${first}/manage/settings`);
        return;
      }
      if (made.length > 1) k.toast(t("Created {n} recurring events", { n: made.length }));
      k.go(`/events/${first}`);
    };
    try {
      const saveVetting = async (createdEventId: string): Promise<void> => {
        if (!needsVetting || !applyDef) return;
        const topicText = baseBody.title?.trim() || baseBody.about?.trim() || t("See linked event");
        await a.submitForm({
          def: applyDef,
          answers: { ...vettingValues, topic: topicText },
          ref: createdEventId,
        });
      };
      if (activeDates.length <= 1) {
        made.push(like ? await a.copy(like.id, baseBody, file, switchOn) : await a.create(baseBody, file, switchOn));
        await saveVetting(made[0]?.id ?? "");
        arrive();
        return;
      }
      const seriesId = `s-${w.start.toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const uploadedCover = file ? await a.uploadCover(null, await a.picture(file)) : "";
      const eDay = (d.end.split("T")[0] ?? "") || sDay;
      const eTime = d.end.split("T")[1] ?? "21:00";
      const spanDays = Math.max(0, Math.round((Date.parse(`${eDay}T00:00Z`) - Date.parse(`${sDay}T00:00Z`)) / (24 * HOUR)));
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
        made.push(like && made.length === 0 ? await a.copy(like.id, occBody, null, switchOn) : await a.create(occBody, null, switchOn));
      }
      await saveVetting(made[0]?.id ?? "");
      arrive();
    } catch (x) {
      const first = made[0];
      if (first) {
        k.toast(t("{n} made; the rest were not: {why}", { n: made.length, why: (x as Error).message }), true);
        k.go(`/events/${recordSlug(first.id, baseBody.title ?? "", [...k.world.keys(), ...made.map((m) => m.id)])}`);
        return;
      }
      going.current = false;
      setBusy(false);
      setErr({ msg: (x as Error).message, check: false });
    }
  };

  const install = async (id: CapabilityId): Promise<void> => {
    try {
      const picked = file ? { cid: await a.uploadCover(null, await a.picture(file)), type: file.type } : null;
      const draft: CreateDraft = {
        v: 1,
        form: d,
        agenda,
        repeat,
        scope: scopePick ? scopeOf(scopePick) : null,
        hosts,
        rules,
        checkin,
        selected: [...selected],
        style,
        cover: picked ?? (keptCover && cover === keptCover.cid ? keptCover : null),
        focus: id,
      };
      await a.keepDraft(draftKey, encodeDraft(draft));
      k.go(installAddress(CAPABILITY_META[id].app, here));
    } catch (x) {
      k.toast((x as Error).message, true);
    }
  };

  const people = useMemo(() => hostCandidates(k).sort((x, y) => k.nameOf(x).localeCompare(k.nameOf(y))), [k]);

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

  const scopes = SCOPES(t);
  const consequence: ReactNode =
    loadingCity && c
      ? t("Checking your residency in {city}…", { city: c.name })
      : scope === "link" || !c
        ? t("Not on any calendar and no review needed. Anyone with the link can open it and sign up.")
        : needsVetting
          ? t("First event in {city}. Goes on the calendar once approved.", { city: c.name })
          : review
            ? t("{city} reviews each visitor event before adding it to the calendar.", { city: c.name })
            : scope === "polis"
              ? t("Goes to {city}’s community calendar when published. Only residents of this city can see it.", { city: c.name })
              : t("Goes straight to {city}’s community calendar when published. Everyone can see it.", { city: c.name });

  const posterId = polis || "8c00";
  const presenters = agenda.map((part) => (part.by ? k.nameOf(part.by, part.who) : part.who.trim())).filter(Boolean);
  const hostLine = presenters.length
    ? presenters.join(" · ")
    : hosts
        .filter(Boolean)
        .map((who) => k.nameOf(who))
        .join(" · ");
  const repeatBadge =
    repeat.mode === "daily" && activeDates.length > 1
      ? t("Daily · {n} sessions", { n: activeDates.length })
      : repeat.mode === "weekly" && activeDates.length > 1
        ? t("Weekly · {n} sessions", { n: activeDates.length })
        : "";

  const submitLabel =
    activeDates.length > 1
      ? review
        ? t("Submit for Review ({n} Sessions)", { n: activeDates.length })
        : t("Publish {n} Sessions", { n: activeDates.length })
      : review
        ? t("Submit for Review", { $ctx: "Button: submit this event to the city for review; it joins the city calendar once approved" })
        : t("Publish");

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
            placeholder={t("Event name")}
            aria-label={t("Event name")}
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
          endMs={effectiveSpaceEnd(range.start, range.end)}
          tz={d.tz}
          {...(spaceIssue === undefined ? {} : { conflict: spaceIssue })}
          hints={hints}
          {...(placeErr ? { error: placeErr } : {})}
          onPlaceChange={(place, space) =>
            setD((prev) => {
              const next: { -readonly [K in keyof Draft]: Draft[K] } = { ...prev, place };
              if (space) next.space = space;
              else delete next.space;
              return next;
            })
          }
          onLinkChange={(link) => setD((prev) => ({ ...prev, link }))}
        />

        <div className="ev-fbox ev-about-card">
          <div className="ev-about-card-h">
            <AlignLeft className="ev-opt-i" aria-hidden />
            <span>{t("Event Description")}</span>
            <span className={d.about.length >= ABOUT_MAX - 200 ? "ev-about-count near" : "ev-about-count"}>
              {d.about.length}/{ABOUT_MAX}
            </span>
          </div>
          <Textarea
            className="ev-about-inline"
            aria-label={t("Event Description")}
            placeholder={t("Add a description (optional)")}
            maxLength={ABOUT_MAX}
            rows={8}
            value={d.about}
            onChange={(x) => setD((prev) => ({ ...prev, about: x.target.value }))}
          />
        </div>

        <div className="ev-tags-wrap">
          <TagInput
            className="ev-fbox ev-tagrow"
            icon={<Hash className="ev-opt-i" aria-hidden />}
            label={t("Tags")}
            removeLabel={(tag) => t("Remove tag {tag}", { tag })}
            placeholder={t("Add Tag")}
            value={[...d.tags]}
            onChange={(tags) => setD((prev) => ({ ...prev, tags }))}
            suggestions={[...hints.tags]}
            max={TAGS_MAX}
            maxLength={TAG_LEN}
          />
          {quickTags.length > 0 ? (
            <fieldset className="ev-quick-tags" aria-label={t("Frequent tags")}>
              {quickTags.map((tag) => (
                <button key={tag} type="button" className="ev-quick-tag" onClick={() => addQuickTag(tag)}>
                  + {tag}
                </button>
              ))}
            </fieldset>
          ) : null}
        </div>

        <InlineAgenda k={k} people={people} rows={agenda} defaultTime={sTime} onChange={setAgenda} />

        <HostsPicker k={k} hosts={hosts} candidates={people} onChange={setHosts} />

        <h4 className="ev-form-sec">{t("Sign-up rules")}</h4>
        <Options t={t} value={rules} onChange={setRules} planHint={t("For reference only. Doesn’t limit sign-ups.")} />

        <h4 className="ev-form-sec">{t("Features for this event")}</h4>
        <CapabilityList
          t={t}
          rows={rows}
          checkin={checkin}
          onCheckin={setCheckin}
          onSwitch={(id, on) =>
            setSelected((was) => {
              const next = new Set(was);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
          onInstall={(id) => void install(id)}
          focus={focus}
          toolbox={k.renderSlot("events.toolbox", toolboxOwner)}
        />

        <section className="ev-fbox ev-pub-box" aria-label={t("Where to publish")}>
          {k.city ? (
            <div className="ev-pub-row">
              <span className="ev-pub-k">{t("City")}</span>
              <span className="ev-pill" data-locked="">
                <Landmark aria-hidden />
                <span>{k.city.name}</span>
              </span>
            </div>
          ) : null}
          <div className="ev-pub-row ev-pub-scope-row">
            <span className="ev-pub-k">{t("Visibility")}</span>
            <fieldset className="ev-scope-seg" aria-label={t("Visibility")}>
              {SCOPE_KEYS.map((key) => {
                const disabled = key === "polis" ? !resident : key === "public" ? !canPublishCalendar : false;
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

        {needsVetting && vettingDef ? (
          <section ref={vettingRef} className="ev-fbox ev-vetting-box" aria-label={t("Host Info")}>
            <header className="ev-vetting-head">
              <h4 className="ev-vetting-title">{t("Host Info")}</h4>
              <p className="ev-vetting-sub">{t("Add your contact details for your first event. You won’t need to enter this again.")}</p>
            </header>
            <FormRenderer
              def={vettingDef}
              values={vettingValues}
              onValuesChange={(next) => setVettingValues(next)}
              {...(vettingErrors === undefined ? {} : { errors: vettingErrors })}
              hideHeader
              hideSubmit
              t={t}
            />
          </section>
        ) : null}

        <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(t, d) || !!spaceIssue} onClick={() => void submit()}>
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
          if (!isImageFileLike(pickedFile)) {
            k.toast(t("Images only"), true);
            return;
          }
          if (isCameraPhotoFileLike(pickedFile)) {
            void prepareCameraImageBlob(pickedFile, pickedFile.name)
              .then(({ blob }) => {
                const stem = pickedFile.name.replace(/\.[^.]+$/, "") || "cover";
                setFile(new File([blob], `${stem}.jpg`, { type: "image/jpeg" }));
              })
              .catch(() => k.toast(t("Couldn’t read this image."), true));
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
