/* 新建活动（/events/new，spec #350 的 B1）：左边封面（还没挑图，照这一场自动配色），右下角三个按钮：上传图片、换样式、随机。
   这一场还没签，选的图和样式先记在页面上：按发布时先把那张图留在本机（界面插件缩小、模型存下），ev/event 指着它。
   右边一张表（form.tsx），底下活动选项（options.tsx）和一个通栏按钮。
   必填只有名称、时间、地点、所属城（可以选「不属于任何城」）；有身份就能建。
   属于一座城、不是只给有链接的人、我又不能审这座城的活动：按钮写「提交审核」，底下写交给谁审；能审的人建的、不属于城的直接「发布」。
   城的审核人在活动选项里多一行主办（pol: the app does not take a first host picked for someone else yet: the row is
   drawn as V0.2 drew it, and the event is the person's own）。
   整场写在一条 ev/event 里（模型的 create），中途出错不会留下半截活动；建好落到这一场的公开页。
   复制活动（events/new/copy/<一场>，like 是那一场）：表上照它填好名称、介绍、地点、标签、时间和时区、城、日历范围、审批、计划人数，封面、底色照它的（可以换）；
   原来的开始已经过了就默认下一周同一个星期几、同一钟点（lib/ev.ts 的 weekOn），结束按原来的时长。按发布才建：模型的 copy 照那一场再带上挪好的议程、封面、其他主办，
   我是首位主办（没有主办那一行） */
import { Button } from "@pol/ui-kit/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Ev, EvCity, EvFields, Scope } from "../model.ts";
import { checkDraft, type Draft, draftOf, Fields, hintsOf, Layout, NO_CITY, Pills, whenWhy } from "./form.tsx";
import { coverOf, type Kit, residents } from "./kit.ts";
import { cleanTags, HOUR, hueOf, inputValue, motifOf, randomStyle, weekOn, zoned } from "./lib/ev.ts";
import { Options, type Opts } from "./options.tsx";
import { Poster } from "./parts.tsx";

const SCOPE_KEYS: readonly Scope[] = ["public", "polis", "link"];
const scopeOf = (s: string): Scope => SCOPE_KEYS.find((x) => x === s) ?? "public";

export function NewPage({ k, like }: { readonly k: Kit; readonly like?: Ev | undefined }): ReactNode {
  const { t, me } = k;
  const cities: EvCity[] = k.city?.members.has(me) ? [k.city] : [];
  const [d, setD] = useState<Draft>(() => {
    if (like) {
      const start = like.start > Date.now() ? like.start : weekOn(like);
      return draftOf({ ...like, start, end: like.end === null ? null : start + like.end - like.start });
    }
    // 默认明天晚上 7 点到 9 点，按活动的时区（曼谷）算，不按本机
    const tz = "Asia/Bangkok";
    const day = inputValue(Date.now() + 24 * HOUR, tz).split("T")[0] ?? "";
    return { title: "", about: "", place: "", tags: [], tz, start: `${day}T19:00`, end: `${day}T21:00` };
  });
  /* 所属城、日历范围：本人选过（picked、scopePick）就照选的；没选过的跟着算（复制的照那一场，新建的照顶栏的城），
     打开时城的记录还没到、后来换了城，都跟着换，不停在打开那一刻（null 是没选过） */
  const [picked, setPicked] = useState<string | null>(null);
  const now = k.city;
  const polis =
    picked ??
    (like?.polis && cities.some((c) => c.id === like.polis) ? like.polis : now && cities.some((c) => c.id === now.id) ? now.id : "");
  const [scopePick, setScope] = useState<string | null>(null);
  const scope = scopePick ?? (!like || (like.scope === "polis" && !polis) ? "public" : like.scope);
  const [host, setHost] = useState(me);
  const [opts, setOpts] = useState<Opts>({ approve: !!like?.approve, plan: like?.plan ?? null });
  /* pol: an error the form's own check found (check) is shown only while that check still finds it: it goes once its
     field is filled. One the app gave back stays until the next try */
  const [err, setErr] = useState({ msg: "", check: false });
  const [busy, setBusy] = useState(false);
  /* 封面：照那一场的（cover），或者刚选的、还没存下的图（file）；底色是 lib/ev.ts 的 TINTS 里的一个键 */
  const [cover, setCover] = useState(() => (like && coverOf(like) ? like.cover : ""));
  const [file, setFile] = useState<File | null>(null);
  /* 样式：复制的照那一场的，新建的先随机给一套（发布时一起写进去，看到的就是发出去的） */
  const [style, setStyle] = useState(() => (like ? { tint: like.tint || "", motif: motifOf(like) } : randomStyle()));
  const { a } = k;
  const local = useMemo(() => (file ? a.preview(file) : ""), [file, a]);
  useEffect(
    () => () => {
      if (local) a.unpreview(local);
    },
    [local, a],
  );
  const kept = !local && like && cover ? coverOf(like) : null;
  const has = !!(local || kept);
  const going = useRef(false);
  const c = cities.find((x) => x.id === polis) ?? null;
  const reviewer = !!c && c.reviewer;
  const review = !!c && scope !== "link" && !reviewer;
  const all = k.world;
  const hints = useMemo(() => hintsOf([...all.values()], me, c, a.places), [all, me, c, a.places]);
  /* 别的应用放进来的一格（events.new，例：Social Layer 写一句还会发到哪里）：拿到选的城、谁看得到、要不要交给城里审 */
  const owner = useMemo(() => ({ sub: polis, scope, review }), [polis, scope, review]);

  const pickCity = (id: string): void => {
    const next = id === NO_CITY ? "" : id;
    setPicked(next);
    setHost(me);
    if (!next && scope === "polis") setScope("public");
  };

  /* pol: what the form still lacks, in one sentence; empty when it lacks nothing */
  const problem = (): string => {
    const w = checkDraft(t, d);
    if (typeof w === "string") return w;
    return scope === "polis" && !polis ? t("仅本城可见时，请先选择所属城") : "";
  };
  const said = err.check ? (problem() === err.msg ? err.msg : "") : err.msg;
  const submit = async (): Promise<void> => {
    if (going.current) return;
    const why = problem();
    const w = checkDraft(t, d);
    if (why || typeof w === "string") {
      setErr({ msg: why, check: true });
      return;
    }
    const body: EvFields = {
      ...w,
      about: d.about.trim(),
      scope: scopeOf(scope),
      ...(d.space ? { space: d.space } : {}),
      ...(polis ? { polis } : {}),
      ...(d.tags.length ? { tags: cleanTags(d.tags) } : {}),
      ...(opts.approve ? { approve: true } : {}),
      ...(opts.plan ? { plan: opts.plan } : {}),
      ...(cover && !file ? { cover } : {}),
      ...(style.tint ? { tint: style.tint } : {}),
      motif: style.motif,
    };
    /* 签名要一会儿：按下去就不让再按，连点两下不会建出两场 */
    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    try {
      const id = like ? await a.copy(like, body, file) : await a.create(body, file);
      k.go(`/events/${id}`);
    } catch (x) {
      going.current = false;
      setBusy(false);
      setErr({ msg: (x as Error).message, check: false });
    }
  };

  const people = c
    ? [
        me,
        ...residents(k)
          .filter((x) => x !== me)
          .sort((x, y) => k.nameOf(x).localeCompare(k.nameOf(y))),
      ]
    : [];
  /* 首位主办：只有城的审核人有这一行；复制的我是首位主办 */
  const hostPick =
    reviewer && !like ? (
      /* 挑了首位主办就定下这座城：他是这座城的居民，顶栏换了城也不跟着换 */
      <Select
        value={host}
        onValueChange={(x) => {
          setPicked(polis);
          setHost(x);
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
  const upload = (): void =>
    k.open({
      kind: "cover-new",
      has,
      pick: (got) => {
        if (got.file && !/^image\//.test(got.file.type)) {
          k.toast(t("仅支持图片"), true);
          return;
        }
        setFile(got.file ?? null);
        if (!got.file) setCover("");
      },
    });
  const id = polis || "8c00";
  const paint = (): void =>
    k.open({ kind: "style-new", cur: { ...style, h: hueOf({ id, tint: style.tint }) }, cover: has, pick: setStyle });
  const start = zoned(d.start, d.tz);
  return (
    <Layout
      cover={
        <div className="ev-cover">
          <Poster
            k={k}
            e={{ id, title: d.title, start: Number.isFinite(start) ? start : Date.now(), tz: d.tz, ...style }}
            kind="big"
            src={local}
            cover={kept}
          />
          <div className="ev-cover-bs">
            <button type="button" className="ev-cover-b" onClick={upload}>
              {t("上传图片")}
            </button>
            <button type="button" className="ev-cover-b" onClick={paint}>
              {t("换样式")}
            </button>
            {/* 还没签，随便换不留记录；编辑页的随机在样式那张纸里，点确定才签 */}
            <button type="button" className="ev-cover-b" onClick={() => setStyle(randomStyle())}>
              {t("随机", { $ctx: "按钮：随机换一套海报的底色和花纹" })}
            </button>
          </div>
        </div>
      }
    >
      <Pills t={t} city={c} cities={cities} setCity={pickCity} scope={scope} setScope={setScope} />
      <Fields t={t} d={d} set={(p) => setD((x) => ({ ...x, ...p }))} hints={hints} />
      <h4 className="ev-form-sec">{t("活动选项")}</h4>
      <Options t={t} value={opts} onChange={setOpts} host={hostPick} />
      <div className="ev-new-slot">{k.renderSlot("events.new", owner)}</div>
      <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(t, d)} onClick={submit}>
        {review ? t("提交审核", { $ctx: "按钮：把这一场交给城里审，通过了才进城的日历" }) : t("发布")}
      </Button>
      {review && c ? <p className="ev-go-note">{t("将提交至 {city} 审核", { city: c.name, $key: true })}</p> : null}
      {said ? <p className="say bad">{said}</p> : null}
    </Layout>
  );
}
