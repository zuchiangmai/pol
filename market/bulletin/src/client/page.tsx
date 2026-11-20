// 布告栏's page, V0.2's board (sibian-os src/apps/bulletin/view.jsx) drawn
// as it was: three counts and today's events at the top, the open residency
// programmes, and below them the coordinators' notices, one sheet each,
// newest first. A coordinator also has a box to write in and a 撤回 on each
// sheet, asked once more before it is done. One thing is pol's: a notice the
// city has not kept yet says so on its sheet (Unsent). A day with no notice
// yet has no 今日告示 count, and one nobody joined on has no 今日入城: a 0
// there says nothing. An event's time is in its own zone, followed by the
// zone when the device's differs (time.ts).
//
// Every component here is given props and nothing else: the board as a hook
// (useBoard), the standard kit (useCity, useApps, useName, toast), the two
// actions, and `t` for 布告栏's words.

import type { MainProps, Source } from "@pol/ui";
import { Chevron, fmt } from "@pol/ui/kit";
import { Unsent } from "@pol/ui-kit/unsent";
import { type FormEvent, type ReactNode, useState } from "react";
import { type Board, type BoardCity, type BoardNotice, type BoardProgram, type BulletinModel, NOTICE_MAX } from "../model.ts";
import "./bulletin.css";
import { startsAt } from "./time.ts";

/** What 布告栏's registration hands its page (index.ts): the board, and the two actions. */
export interface BulletinFace {
  readonly hooks: { readonly board: Source<Board> };
  readonly post: BulletinModel["post"];
  readonly takeDown: BulletinModel["takeDown"];
}

export type BulletinProps = MainProps<BulletinFace, "bulletin">;
type T = BulletinProps["t"];

export function BulletinPage({ useBoard, useCity, useApps, useName, post, takeDown, toast, t }: BulletinProps): ReactNode {
  const city = useBoard((b) => b.city);
  const ready = useCity((c) => c.loaded);
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "bulletin")?.title ?? "bulletin");
  return (
    <div className="frame bb-frame">
      <div className="bb">
        <header className="bb-top">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}>
            <Chevron />
          </button>
          <h1>{title}</h1>
          {city ? (
            <span className="bb-city" dir="auto">
              {city.name}
            </span>
          ) : null}
        </header>
        {city ? (
          <BoardPart city={city} useBoard={useBoard} useName={useName} post={post} takeDown={takeDown} toast={toast} t={t} />
        ) : ready ? (
          <p className="bb-empty">{t("暂无所在的城")}</p>
        ) : null}
      </div>
    </div>
  );
}

type Parts = Pick<BulletinProps, "useBoard" | "useName" | "post" | "takeDown" | "toast" | "t">;

function BoardPart({ city, useBoard, useName, post, takeDown, toast, t }: Parts & { readonly city: BoardCity }): ReactNode {
  const day = useBoard((b) => b.today);
  const list = useBoard((b) => b.notices);
  const can = useBoard((b) => b.can);
  const progs = useBoard((b) => b.programs);
  const residents = useBoard((b) => b.residents);
  return (
    <main className="bb-main">
      <section className="bb-head">
        <div className="bb-stats">
          <Stat n={residents} label={t("居民")} />
          {day.joined ? <Stat n={day.joined} label={t("今日入城")} /> : null}
          {day.posted ? <Stat n={day.posted} label={t("今日告示")} /> : null}
        </div>
        <div className="bb-today">
          <h2>
            {t("今日活动")}
            <span>{fmt.dateTime(day.from, { month: "long", day: "numeric", weekday: "short" })}</span>
          </h2>
          {day.events.length ? (
            <ul className="bb-evs">
              {day.events.map((e) => (
                <li key={e.id}>
                  <a href={`/events/${e.id}`}>
                    <time>{e.start < day.from ? t("进行中") : startsAt(e.start, e.tz)}</time>
                    <span dir="auto">{e.title || t("未命名活动")}</span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bb-quiet">{t("今日暂无活动")}</p>
          )}
        </div>
      </section>
      {progs.length ? <Programs city={city} progs={progs} t={t} /> : null}
      {can ? <Compose post={post} toast={toast} t={t} /> : null}
      <section className="bb-notes" aria-label={t("告示")}>
        {list.length ? (
          list.map((r) => <Note key={r.id} r={r} can={can} useName={useName} takeDown={takeDown} toast={toast} t={t} />)
        ) : (
          <p className="bb-empty">{t("暂无告示")}</p>
        )}
      </section>
    </main>
  );
}

function Programs({ city, progs, t }: { readonly city: BoardCity; readonly progs: readonly BoardProgram[]; readonly t: T }): ReactNode {
  return (
    <section className="bb-public">
      <h2>{t("驻留计划")}</h2>
      {progs.map((p) => (
        <a key={p.id} className="bb-prog" href={`/passport/apply/${city.id}/${p.id}`}>
          <b dir="auto">{p.title}</b>
          <span>{factsOf(p, t)}</span>
        </a>
      ))}
    </section>
  );
}

/** One programme's few facts: when it runs, when asking closes, how many places are left. */
const factsOf = (p: BoardProgram, t: T): string =>
  [
    p.from && p.to ? fmt.dateRange(p.from, p.to) : p.from ? fmt.date(p.from) : "",
    p.until ? t("{date} 截止", { date: fmt.date(p.until) }) : "",
    p.seats ? t("剩余 {n} 个名额", { n: p.seats }) : "",
  ]
    .filter(Boolean)
    .join(" · ");

function Stat({ n, label }: { readonly n: number; readonly label: string }): ReactNode {
  return (
    <div className="bb-stat">
      <b>{fmt.number(n)}</b>
      <span>{label}</span>
    </div>
  );
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Compose({ post, toast, t }: Pick<Parts, "post" | "toast" | "t">): ReactNode {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      if (await post(text)) setText("");
    } catch (err) {
      toast(said(err), true);
    }
    setBusy(false);
  };
  return (
    <form className="bb-compose" onSubmit={go}>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={NOTICE_MAX}
        rows={3}
        dir="auto"
        placeholder={t("告示内容")}
        aria-label={t("告示")}
      />
      <div className="bb-send">
        <span>{t("所有人可见")}</span>
        <button type="submit" className="bb-post" disabled={!text.trim() || busy}>
          {t("张贴")}
        </button>
      </div>
    </form>
  );
}

function Note({
  r,
  can,
  useName,
  takeDown,
  toast,
  t,
}: Pick<Parts, "useName" | "takeDown" | "toast" | "t"> & { readonly r: BoardNotice; readonly can: boolean }): ReactNode {
  const [asking, setAsking] = useState(false);
  const name = useName(r.by);
  const off = async (): Promise<void> => {
    try {
      await takeDown(r.id);
    } catch (err) {
      toast(said(err), true);
    }
    setAsking(false);
  };
  return (
    <article className="bb-note">
      <p dir="auto">{r.body.text}</p>
      <footer>
        <span>
          {name} · {fmt.stamp(r.at)}
        </span>
        <Unsent pending={r.pending} />
        {r.archived ? (
          /* pol: a notice the city keeps from V0.2 for a coordinator who has not upgraded yet: marked, and nobody takes it down */
          <span className="chip sm" title={t("本城从旧版保留下来的告示，发布的协调者升级后由本人接管")}>
            {t("旧版", { $ctx: "小标记：本城从旧版保留下来的告示" })}
          </span>
        ) : null}
        {can && !r.archived && !asking ? (
          <button type="button" className="bb-off" onClick={() => setAsking(true)}>
            {t("撤回")}
          </button>
        ) : null}
      </footer>
      {asking ? (
        <div className="bb-ask" role="alertdialog" aria-label={t("撤回这条告示？")}>
          <span>{t("撤回这条告示？")}</span>
          <button type="button" className="bb-off" data-yes onClick={off}>
            {t("撤回")}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {t("取消")}
          </button>
        </div>
      ) : null}
    </article>
  );
}
