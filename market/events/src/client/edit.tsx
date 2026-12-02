import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Ev, EvFields } from "../model.ts";
import { HostsPicker } from "./create-parts.tsx";
import type { PageProps } from "./event.tsx";
import { checkDraft, type Draft, draftOf, draftRange, Fields, hintsOf, Layout, Pills, whenWhy } from "./form.tsx";
import { NEXT, Raw } from "./icons.tsx";
import { cityOf, coverOf, evSlug, hostCandidates } from "./kit.ts";
import { cleanTags } from "./lib/ev.ts";
import { findSpaceConflict, matchCitySpace } from "./lib/space.ts";
import { Options, type Opts } from "./options.tsx";
import { Agenda, Poster } from "./parts.tsx";

export function EditPage({ k, e, run, owner }: PageProps): ReactNode {
  const { t } = k;
  const [d, setD] = useState<Draft>(() => draftOf(e));
  const [at, setAt] = useState<Ev>(e);
  const was = useMemo(() => draftOf(at), [at]);
  const [opts, setOpts] = useState<Opts>({ plan: e.plan, approve: e.approve, checkin: e.checkin, live: !!e.live });
  const [hosts, setHosts] = useState<readonly string[]>(() => (e.hosts.length ? e.hosts : [e.host]));
  const [err, setErr] = useState({ msg: "", check: false });
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const city = cityOf(k, e);
  const hints = useMemo(() => hintsOf([...k.world.values()], k.me, city, k.a.places), [k.world, k.me, city, k.a.places]);
  const pickedSpace = useMemo(() => matchCitySpace(hints.spaces, d.place, d.space), [hints.spaces, d.place, d.space]);
  const spaceSlots = useMemo(() => {
    const { start, end } = draftRange(d);
    return Number.isFinite(start) ? [{ start, end }] : [];
  }, [d]);
  const spaceIssue = useMemo(
    () => findSpaceConflict(t, hints.spaceHolds ?? [], pickedSpace, spaceSlots, d.tz, e.id),
    [t, hints.spaceHolds, pickedSpace, spaceSlots, d.tz, e.id],
  );
  const people = useMemo(() => hostCandidates(k, [...e.going.keys()]).sort((x, y) => k.nameOf(x).localeCompare(k.nameOf(y))), [k, e]);

  const save = async (): Promise<void> => {
    if (going.current) return;
    const w = checkDraft(t, d, was);
    if (typeof w === "string") {
      setErr({ msg: w, check: true });
      return;
    }
    if (spaceIssue) {
      setErr({ msg: spaceIssue.message, check: true });
      return;
    }
    const about = d.about.trim();
    const tags = cleanTags(d.tags);
    const patch: { -readonly [K in keyof EvFields]: EvFields[K] } = {};
    if (w.title !== at.title) patch.title = w.title;
    if (w.place !== at.place) patch.place = w.place;
    const nextSpace = hints.spaces?.length ? (pickedSpace?.id ?? "") : (d.space ?? "");
    if (nextSpace !== (at.space ?? "")) patch.space = nextSpace;
    if (about !== at.about) patch.about = about;
    if (w.start !== at.start) patch.start = w.start;
    if (w.end !== at.end) patch.end = w.end;
    if (w.tz !== at.tz) patch.tz = w.tz;
    if (opts.approve !== at.approve) patch.approve = opts.approve;
    if (opts.plan !== at.plan) patch.plan = opts.plan;
    if ((opts.checkin ?? "off") !== at.checkin) patch.checkin = opts.checkin ?? "off";
    if (!!opts.live !== !!at.live) patch.live = !!opts.live;
    if ("start" in patch || "end" in patch || "tz" in patch) Object.assign(patch, { start: w.start, end: w.end, tz: w.tz });
    if (tags.join("\n") !== at.tags.join("\n")) patch.tags = tags;
    if (!e.src && hosts.join("\n") !== at.hosts.join("\n")) patch.hosts = hosts;
    const shift = w.start - e.start;
    if (patch.start !== undefined && shift && e.agenda.length) patch.agenda = e.agenda.map((x) => ({ ...x, at: x.at + shift }));
    if (!Object.keys(patch).length) {
      setErr({ msg: "", check: false });
      return;
    }
    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    try {
      await k.a.edit(e, patch);
      setAt((x) => {
        const { space: prevSpace, live: prevLive, ...rest } = x;
        const nextSpace = patch.space === undefined ? prevSpace : patch.space || undefined;
        const nextLive = patch.live === undefined ? prevLive : patch.live || undefined;
        return {
          ...rest,
          ...(nextSpace ? { space: nextSpace } : {}),
          ...(nextLive ? { live: true } : {}),
          title: patch.title ?? x.title,
          place: patch.place ?? x.place,
          about: patch.about ?? x.about,
          start: patch.start ?? x.start,
          end: patch.end === undefined ? x.end : patch.end,
          tz: patch.tz ?? x.tz,
          approve: patch.approve ?? x.approve,
          checkin: patch.checkin ?? x.checkin,
          plan: patch.plan === undefined ? x.plan : patch.plan,
          tags: patch.tags ?? x.tags,
          hosts: patch.hosts ?? x.hosts,
          agenda: patch.agenda ?? x.agenda,
        };
      });
      k.toast(t("已保存"));
    } catch (x) {
      setErr({ msg: (x as Error).message, check: false });
    }
    going.current = false;
    setBusy(false);
  };

  const manageOwner = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const rows: [string, string, string, () => void][] = [
    ["crew", t("记录员"), e.crew.length ? t("记录员 {n} 人", { n: e.crew.length }) : "", () => k.open({ kind: "people", e, key: "crew" })],
  ];
  const cover = (
    <div className="ev-cover">
      <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      <div className="ev-cover-bs">
        <button type="button" className="ev-cover-b" onClick={() => k.open({ kind: "cover", e })}>
          {t("上传图片")}
        </button>
        <button type="button" className="ev-cover-b" onClick={() => k.open({ kind: "style", e })}>
          {t("换样式")}
        </button>
      </div>
    </div>
  );
  const still = checkDraft(t, d, was);
  const said = err.check ? (typeof still === "string" && still === err.msg ? err.msg : "") : err.msg;
  return (
    <div className="ev-edit">
      <a className="link" href={`/events/${evSlug(k, e)}/manage`}>
        {t("管理", { $ctx: "链接：去这一场的管理页" })}
      </a>
      <Layout cover={cover}>
        <Pills t={t} city={city} scope={e.scope} />
        <Fields t={t} d={d} set={(p) => setD((x) => ({ ...x, ...p }))} hints={hints} was={was} eventId={e.id} />
        <Agenda k={k} e={e} host run={run} />
        {e.live ? k.renderSlot("events.says", owner) : null}
        {e.src ? null : <HostsPicker k={k} hosts={hosts} candidates={people} onChange={setHosts} />}
        <h4 className="ev-form-sec">{t("活动选项")}</h4>
        <Options t={t} value={opts} onChange={setOpts} />
        <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(t, d, was) || !!spaceIssue} onClick={save}>
          {t("保存", { $ctx: "按钮：保存改过的活动信息" })}
        </Button>
        {said ? <p className="say bad">{said}</p> : null}
        {k.renderSlot("events.poap", manageOwner)}
        <ul className="plain ev-check">
          {rows.map(([key, name, val, fn]) => (
            <li key={key}>
              <button type="button" className="ev-check-r" onClick={fn}>
                <span className="grow">{name}</span>
                {val ? <span className="m">{val}</span> : null}
                <Raw>{NEXT}</Raw>
              </button>
            </li>
          ))}
        </ul>
      </Layout>
    </div>
  );
}
