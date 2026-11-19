/* 编辑活动（/events/<一场>/edit，spec #350 的 B2，只给主办）：和新建同一张表（form.tsx），多一块议程；按「保存」才写。
   一次保存只签一条 ev/edit，只写在这一页改了的几样（连同活动选项的需要审批、计划人数），和打开时（或上一次保存后）比，不和现在的这一场比：
   打开以后别处（另一位主办、另一台设备）改了的，不被这一页的旧值改回去。时段（开始、结束、时区）算一样：改了哪个都三样一起写。改了开始，议程整张跟着挪到新的开始，写在同一条里。
   所属城、日历范围、首位主办不能改：药丸和主办那一行只写值（pol: plain read-only values, no note on each）。
   议程点字就改、各自就存（#460 起不再给每段选互动方式）；议程底下留一格 events.says（现场应用往里放）；
   表底下是纪念章、记录员。
   封面右下角两个按钮：上传图片（或挑这一场频道里已有的图、移除）、选颜色（没有封面图时海报的底色），各自就存 */
import { useMemo, useRef, useState } from "react";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { Button } from "../../v02/ui/button";
import { checkDraft, type Draft, draftOf, Fields, hintsOf, Layout, Pills, whenWhy } from "./form.tsx";
import { cleanTags } from "./lib/ev.js";
import { Options, type Opts } from "./options.tsx";
import { Agenda, faceName, facesOf, NEXT, Poster } from "./parts.tsx";
import type { PageProps } from "./types.ts";

const t = domain("events");

export function EditPage({ os, api, e, run, renderSlot, owner }: PageProps) {
  const [d, setD] = useState<Draft>(() => draftOf(e));
  /* 打开时的这一场，保存一次就记上写过的：拿表和它比，看我改了什么 */
  const [at, setAt] = useState(e);
  /* 编辑前的样子：原来的时间没动就照留着，过去的也行 */
  const was = useMemo(() => draftOf(at), [at]);
  const [opts, setOpts] = useState<Opts>({ plan: e.plan, approve: e.approve });
  /* pol: as on the new page, an error of the form's own check goes once its field is filled */
  const [err, setErr] = useState({ msg: "", check: false });
  const [busy, setBusy] = useState(false);
  const going = useRef(false);
  const city = api.cityOf(e);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2
  const hints = useMemo(() => hintsOf([...api.world().values()], api.me, city, api.places), [e.polis]);

  const save = async () => {
    if (going.current) return;
    const w = checkDraft(d, was);
    if (typeof w === "string") return setErr({ msg: w, check: true });
    const about = d.about.trim(),
      tags = cleanTags(d.tags);
    const patch: Record<string, unknown> = {};
    for (const [k, v] of [
      ["title", w.title],
      ["place", w.place],
      ["about", about],
      ["start", w.start],
      ["end", w.end],
      ["tz", w.tz],
      ["approve", opts.approve],
      ["plan", opts.plan],
    ] as const)
      if (v !== at[k]) patch[k] = v;
    /* 开始、结束、时区是一个时段：这一页改了其中一样就三样照表上的一起写，不和别处改过的另两样拼成结束早于开始的一段 */
    if (["start", "end", "tz"].some((k) => k in patch)) Object.assign(patch, { start: w.start, end: w.end, tz: w.tz });
    if (tags.join("\n") !== (at.tags || []).join("\n")) patch.tags = tags;
    /* 挪了开始时间，议程整张跟着从现在的开始挪到新的开始，不然各段还停在原来那天 */
    const shift = w.start - e.start;
    if (patch.start !== undefined && shift && e.agenda.length) patch.agenda = e.agenda.map((x: { at: number }) => ({ ...x, at: x.at + shift }));
    if (!Object.keys(patch).length) return setErr({ msg: "", check: false });
    going.current = true;
    setBusy(true);
    setErr({ msg: "", check: false });
    try {
      await api.edit(e, patch);
      setAt((x: typeof e) => ({ ...x, ...patch }));
      os.toast(t("已保存"));
    } catch (x) {
      setErr({ msg: (x as Error).message, check: false });
    }
    going.current = false;
    setBusy(false);
  };

  /* 一行一件：点了去弄。纪念章只有属于一座城的才有（收在那座城的纪念章册里）；记录员能录，录制照常可用 */
  const rows: [string, string, string, () => void][] = [
    ...(e.polis ? [["medal", t("纪念章"), "", run(() => api.drawMedal(e))] as [string, string, string, () => void]] : []),
    ["crew", t("记录员"), e.crew.length ? t("记录员 {n} 人", { n: e.crew.length }) : "", run(() => api.pickCrew(e))],
  ];
  const cover = (
    <div className="ev-cover">
      <Poster e={e} kind="big" os={os} cover={api.coverOf(e)} />
      <div className="ev-cover-bs">
        <button type="button" className="ev-cover-b" onClick={run(() => api.pickCover(e))}>
          {t("上传图片")}
        </button>
        <button type="button" className="ev-cover-b" onClick={run(() => api.pickStyle(e))}>
          {t("换样式")}
        </button>
      </div>
    </div>
  );
  const still = checkDraft(d, was);
  const said = err.check ? (typeof still === "string" && still === err.msg ? err.msg : "") : err.msg;
  const host = (
    <span className="ev-opt-v" data-locked="">
      {e.src ? fmt.list(facesOf(api, e).map((f) => faceName(os, f))) : os.name(e.host)}
    </span>
  );
  return (
    <div className="ev-edit">
      <a className="link" href={"/events/" + e.id + "/manage"}>
        {t("管理", { $ctx: "链接：去这一场的管理页" })}
      </a>
      <Layout cover={cover}>
        <Pills city={city} scope={e.scope} />
        <Fields d={d} set={(p) => setD((x) => ({ ...x, ...p }))} hints={hints} was={was} />
        <Agenda os={os} api={api} e={e} host run={run} />
        {renderSlot ? renderSlot("events.says", owner) : null}
        <h4 className="ev-form-sec">{t("活动选项")}</h4>
        <Options value={opts} onChange={setOpts} host={host} />
        <Button variant="primary" className="ev-go" disabled={busy || !!whenWhy(d, was)} onClick={save}>
          {t("保存", { $ctx: "按钮：保存改过的活动信息" })}
        </Button>
        {said ? <p className="say bad">{said}</p> : null}
        <ul className="plain ev-check">
          {rows.map(([k, name, val, fn]) => (
            <li key={k}>
              <button type="button" className="ev-check-r" onClick={fn}>
                <span className="grow">{name}</span>
                {val ? <span className="m">{val}</span> : null}
                <Raw html={NEXT} />
              </button>
            </li>
          ))}
        </ul>
      </Layout>
    </div>
  );
}
