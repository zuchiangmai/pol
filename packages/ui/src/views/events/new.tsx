/* 新建活动（/events/new，spec #350 的 B1）：左边封面（还没挑图，照这一场自动配色），右下角两个按钮：上传图片、选颜色（没有图时海报的底色）。
   这一场还没签，选的图和底色先记在页面上：按发布时先签那张图（档案馆的图片素材），ev/event 指着它，建好再连进这一场的频道（index.js 的 createEvent）。
   右边一张表（form.tsx），底下活动选项（options.tsx）和一个通栏按钮。
   必填只有名称、时间、地点、所属城（可以选「不属于任何城」）；有身份就能建。
   属于一座城、不是只给有链接的人、我又不能审这座城的活动：按钮写「提交审核」，底下写交给谁审；能审的人建的、不属于城的直接「发布」。
   城的审核人（建城的人、协调者、策展人）在活动选项里多一行主办：选城里的一位居民当首位主办，自己是另一位主办（lib/ev.js 的 hostOf 也只认他们）。
   整场写在一条 ev/event 里（api.create），中途出错不会留下半截活动；建好落到这一场的公开页：地址栏里就是能发给别人的链接（管理页只给主办开）。
   复制活动（events/new/copy/<一场>，like 是那一场）：表上照它填好名称、介绍、地点、标签、时间和时区、城、日历范围、审批、计划人数，封面、底色照它的（可以换）；
   原来的开始已经过了就默认下一周同一个星期几、同一钟点（lib/ev.js 的 weekOn），结束按原来的时长。按发布才建：api.copy 照那一场再带上挪好的议程、封面、其他主办，
   我是首位主办（没有主办那一行） */
import { useEffect, useMemo, useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../v02/ui/select";
import { checkDraft, type Draft, draftOf, Fields, hintsOf, Layout, NO_CITY, Pills, whenWhy } from "./form.tsx";
import { cleanTags, HOUR, hueOf, inputValue, motifOf, randomStyle, weekOn, zoned } from "./lib/ev.js";
import { Options, type Opts } from "./options.tsx";
import { Poster } from "./parts.tsx";
import type { City, Ev, PageProps } from "./types.ts";

const t = domain("events");

export function NewPage({ os, api, renderSlot, like }: Pick<PageProps, "os" | "api" | "renderSlot"> & { like?: Ev }) {
  const me = api.me;
  const cities: City[] = [...os.city.all().values()].filter((c) => c.members.has(me));
  const [d, setD] = useState<Draft>(() => {
    if (like) {
      const start = like.start > Date.now() ? like.start : weekOn(like);
      return draftOf({ ...like, start, end: like.end === null ? null : start + like.end - like.start });
    }
    // 默认明天晚上 7 点到 9 点，按活动的时区（曼谷）算，不按本机
    const tz = "Asia/Bangkok",
      day = inputValue(Date.now() + 24 * HOUR, tz).split("T")[0];
    return { title: "", about: "", place: "", tags: [], tz, start: day + "T19:00", end: day + "T21:00" };
  });
  /* 所属城、日历范围：本人选过（picked、scopePick）就照选的；没选过的跟着算（复制的照那一场，新建的照顶栏的城），
     打开时城的记录还没到、后来城的服务换了顶栏的城，都跟着换，不停在打开那一刻（null 是没选过） */
  const [picked, setPicked] = useState<string | null>(null);
  const now = api.here();
  const polis = picked ?? (like?.polis && cities.some((c) => c.id === like.polis) ? like.polis : now && cities.some((c) => c.id === now.id) ? now.id : "");
  const [scopePick, setScope] = useState<string | null>(null);
  const scope = scopePick ?? (!like || (like.scope === "polis" && !polis) ? "public" : like.scope);
  const [host, setHost] = useState(me);
  const [opts, setOpts] = useState<Opts>({ approve: !!like?.approve, plan: like?.plan ?? null });
  /* pol: an error the form's own check found (check) is shown only while that check still finds it: it goes once its
     field is filled. One the app gave back stays until the next try */
  const [err, setErr] = useState({ msg: "", check: false });
  const [busy, setBusy] = useState(false);
  /* 封面：照那一场的（cover），或者刚选的、还没上传的图（file）；底色是 lib/ev.js 的 TINTS 里的一个键 */
  const [cover, setCover] = useState(() => (like && api.coverOf(like) ? like.cover : ""));
  const [file, setFile] = useState<File | null>(null);
  /* 样式：复制的照那一场的，新建的先随机给一套（发布时一起写进去，看到的就是发出去的） */
  const [style, setStyle] = useState(() => (like ? { tint: like.tint || "", motif: motifOf(like) } : randomStyle()));
  const local = useMemo(() => (file ? URL.createObjectURL(file) : ""), [file]);
  useEffect(
    () => () => {
      if (local) URL.revokeObjectURL(local);
    },
    [local],
  );
  const src = local;
  const kept = !local && like && cover ? api.coverOf(like) : null;
  const has = !!(local || kept);
  const going = useRef(false);
  const c = cities.find((x) => x.id === polis) || null;
  const reviewer = !!c && os.city.can("review", me, c.id);
  const review = !!c && scope !== "link" && !reviewer;
  const all = api.world();
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2
  const hints = useMemo(() => hintsOf([...all.values()], me, c, api.places), [all, me, c]);
  /* 别的应用放进来的一格（events.new，例：Social Layer 写一句还会发到哪里）：拿到选的城、谁看得到、要不要交给城里审 */
  const owner = useMemo(() => ({ sub: polis, scope, review }), [polis, scope, review]);

  const pickCity = (id: string) => {
    const next = id === NO_CITY ? "" : id;
    setPicked(next);
    setHost(me);
    if (!next && scope === "polis") setScope("public");
  };

  /* pol: what the form still lacks, in one sentence; empty when it lacks nothing */
  const problem = (): string => {
    const w = checkDraft(d);
    if (typeof w === "string") return w;
    return scope === "polis" && !polis ? t("仅本城可见时，请先选择所属城") : "";
  };
  const said = err.check ? (problem() === err.msg ? err.msg : "") : err.msg;
  const submit = async () => {
    if (going.current) return;
    const why = problem(),
      w = checkDraft(d);
    if (why || typeof w === "string") return setErr({ msg: why, check: true });
    const body = {
      ...w,
      about: d.about.trim(),
      scope,
      ...(polis ? { polis } : {}),
      ...(reviewer && !like && host !== me ? { host } : {}),
      ...(d.tags.length ? { tags: cleanTags(d.tags) } : {}),
      ...(opts.approve ? { approve: true } : {}),
      ...(opts.plan ? { plan: opts.plan } : {}),
      ...(cover && !file ? { cover } : {}),
      ...(style.tint ? { tint: style.tint } : {}),
      motif: style.motif,
    };
    /* 签名、发到中继要一会儿：按下去就不让再按，连点两下不会建出两场 */
    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    try {
      const id = like ? await api.copy(like, body, file) : await api.create(body, file);
      os.go("events/" + id);
    } catch (x) {
      going.current = false;
      setBusy(false);
      setErr({ msg: (x as Error).message, check: false });
    }
  };

  const people = c
    ? [
        me,
        ...os.city
          .members(c.id)
          .filter((x) => x !== me)
          .sort((a, b) => os.name(a).localeCompare(os.name(b))),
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
              {os.name(id)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    ) : undefined;
  const upload = async () => {
    const got = await api.chooseCover(has);
    if (!got) return;
    if (got.file && !/^image\//.test(got.file.type)) return os.toast(t("仅支持图片"), true);
    setFile(got.file || null);
    if (!got.file) setCover("");
  };
  const id = polis || "8c00";
  const paint = async () => {
    const got = await api.chooseStyle({ ...style, h: hueOf({ id, tint: style.tint }) }, has);
    if (got) setStyle(got);
  };
  const start = zoned(d.start, d.tz);
  return (
    <Layout
      cover={
        <div className="ev-cover">
          <Poster
            e={{ id, title: d.title, start: Number.isFinite(start) ? start : Date.now(), tz: d.tz, ...style }}
            kind="big"
            src={src}
            os={os}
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
      <Pills city={c} cities={cities} setCity={pickCity} scope={scope} setScope={setScope} />
      <Fields d={d} set={(p) => setD((x) => ({ ...x, ...p }))} hints={hints} />
      <h4 className="ev-form-sec">{t("活动选项")}</h4>
      <Options value={opts} onChange={setOpts} host={hostPick} />
      {renderSlot ? <div className="ev-new-slot">{renderSlot("events.new", owner)}</div> : null}
      <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(d)} onClick={submit}>
        {review ? t("提交审核", { $ctx: "按钮：把这一场交给城里审，通过了才进城的日历" }) : t("发布")}
      </Button>
      {review && c ? <p className="ev-go-note">{t("将提交至 {city} 审核", { city: c.name, $key: true })}</p> : null}
      {said ? <p className="say bad">{said}</p> : null}
    </Layout>
  );
}
