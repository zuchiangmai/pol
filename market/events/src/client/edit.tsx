import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Ev, EvFields } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { checkDraft, type Draft, draftOf, draftRange, Fields, hintsOf, Layout, Pills, whenWhy } from "./form.tsx";
import { NEXT, Raw } from "./icons.tsx";
import { cityOf, coverOf } from "./kit.ts";
import { cleanTags } from "./lib/ev.ts";
import { findSpaceConflict, matchCitySpace } from "./lib/space.ts";
import { Agenda, Poster } from "./parts.tsx";

export function EditPage({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  const [d, setD] = useState<Draft>(() => draftOf(e));
  const [at, setAt] = useState<Ev>(e);
  const was = useMemo(() => draftOf(at), [at]);
  const [err, setErr] = useState({ msg: "", check: false });
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const city = cityOf(k, e);
  const spacesOn = k.apps.some((x) => x.name === "spaces" && x.enabled);
  const hints = useMemo(
    () => hintsOf([...k.world.values()], k.me, city, k.a.places, spacesOn),
    [k.world, k.me, city, k.a.places, spacesOn],
  );
  const pickedSpace = useMemo(() => matchCitySpace(hints.spaces, d.place, d.space), [hints.spaces, d.place, d.space]);
  const spaceSlots = useMemo(() => {
    const { start, end } = draftRange(d);
    return Number.isFinite(start) ? [{ start, end }] : [];
  }, [d]);
  const spaceIssue = useMemo(
    () => findSpaceConflict(t, hints.spaceHolds ?? [], pickedSpace, spaceSlots, d.tz, e.id),
    [t, hints.spaceHolds, pickedSpace, spaceSlots, d.tz, e.id],
  );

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
    if ("start" in patch || "end" in patch || "tz" in patch) Object.assign(patch, { start: w.start, end: w.end, tz: w.tz });
    if (tags.join("\n") !== at.tags.join("\n")) patch.tags = tags;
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
        const { space: prevSpace, ...rest } = x;
        const nextSpace = patch.space === undefined ? prevSpace : patch.space || undefined;
        return {
          ...rest,
          ...(nextSpace ? { space: nextSpace } : {}),
          title: patch.title ?? x.title,
          place: patch.place ?? x.place,
          about: patch.about ?? x.about,
          start: patch.start ?? x.start,
          end: patch.end === undefined ? x.end : patch.end,
          tz: patch.tz ?? x.tz,
          tags: patch.tags ?? x.tags,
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
      <a className="link" href={`/events/${e.id}/manage`}>
        {t("管理", { $ctx: "链接：去这一场的管理页" })}
      </a>
      <Layout cover={cover}>
        <Pills t={t} city={city} scope={e.scope} />
        <Fields t={t} d={d} set={(p) => setD((x) => ({ ...x, ...p }))} hints={hints} was={was} eventId={e.id} />
        <Agenda k={k} e={e} host run={run} />
        <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(t, d, was) || !!spaceIssue} onClick={save}>
          {t("保存", { $ctx: "按钮：保存改过的活动信息" })}
        </Button>
        {said ? <p className="say bad">{said}</p> : null}
        <a className="ev-check-r ev-to-settings" href={`/events/${e.id}/manage/settings`}>
          <span className="grow">{t("报名规则、本场启用与协作者")}</span>
          <span className="m">{t("在设置中修改")}</span>
          <Raw>{NEXT}</Raw>
        </a>
      </Layout>
    </div>
  );
}
