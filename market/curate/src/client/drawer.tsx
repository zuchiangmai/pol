/* 抽屉：点开的那一场，每一区都是这一个。宽屏在列表右边，窄屏、手机上盖满。
   顶上一条：关上、复制链接（公开网址）、活动页面（带着 from，活动页的返回键回到这里）、上一场、下一场（照这一页现在列着的顺序）。
   底下：封面、名字和状态（别的应用放进来的小标记 curate.row 也在这里）、主办（能加、减，hosts.tsx）、什么时候、在哪、谁看得到、谁审的、介绍；
   动作是这一场能走的几步（lists.tsx 的 stepsOf），删了的只有恢复。办完这一场就离开这一页了，跳到下一场
   pol: the cover is a file the city keeps, shown by the address useFile gives, or a picture's address elsewhere */

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import type { CSSProperties, ReactNode } from "react";
import type { CurateEvent } from "../model.ts";
import { Hosts } from "./hosts.tsx";
import { Ico, type IconName, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { clock, dayLabel, gmt, hueOf, placeKey, SCOPES, wall } from "./lib/ev.ts";
import { DateTile, hostName, stepsOf, Tags, titleOf, trashStep } from "./parts.tsx";

const when = (at: number): string => (at ? fmt.date(at) : "");

/** Where 策展 left the event the drawer shows: `section` of the page, in `list`; `slots` when other apps add to it there. */
export function Drawer({
  k,
  e,
  list,
  section,
  slots,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly list: readonly CurateEvent[];
  readonly section: string;
  readonly slots: boolean;
}): ReactNode {
  const { t, c } = k;
  const close = `${k.base}/${section}`;
  const href = (x: CurateEvent): string => `${close}/${x.id}`;
  const at = list.findIndex((x) => x.id === e.id);
  const prev = at > 0 ? (list[at - 1] ?? null) : null;
  const next = at >= 0 ? list[at + 1] || null : null;
  /* 办完这一场：翻到下一场（没有就上一场，再没有就回列表） */
  const onward = (): void => k.go(next ? href(next) : prev ? href(prev) : close);
  const act = (fn: () => Promise<unknown>): (() => Promise<void>) =>
    k.run(async () => {
      if ((await fn()) !== false) onward();
    });
  const w0 = wall(e.start, e.tz);
  const w1 = e.end ? wall(e.end, e.tz) : null;
  const span = `${clock(w0)}${w1 ? ` – ${w1.key === w0.key ? "" : `${dayLabel(w1)} `}${clock(w1)}` : ""} ${gmt(e.start, e.tz)}`;
  const common = c.places.some((p) => placeKey(p) === placeKey(e.place));
  const copyLink = async (): Promise<void> => {
    if (await k.a.copyText(k.a.publicUrl(`/events/${e.id}`))) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  };
  const step = (x: CurateEvent | null, label: string, icon: IconName): ReactNode =>
    x ? (
      <a className="cu-ib" href={href(x)} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );
  return (
    <aside className="cu-drawer" aria-label={titleOf(t, e)}>
      <div className="cu-dbar">
        <a className="cu-back cu-dback" href={close}>
          <Chevron />
          {t("返回")}
        </a>
        <a className="cu-ib cu-dclose" href={close} aria-label={t("关闭")} title={t("关闭")}>
          <Ico name="x" size={18} />
        </a>
        {e.trash ? null : (
          <>
            <button type="button" className="cu-b sm ghost" onClick={() => void copyLink()}>
              <Ico name="link" size={16} />
              {t("复制链接")}
            </button>
            <a className="cu-b sm ghost" href={`/events/${e.id}?from=${encodeURIComponent(`${close}/${e.id}`.slice(1))}`}>
              {t("活动页面")}
              <Ico name="open" size={16} />
            </a>
          </>
        )}
        <span className="grow" />
        {step(prev, t("上一场"), "up")}
        {step(next, t("下一场"), "down")}
      </div>
      <div className="cu-dbody">
        <Cover k={k} e={e} />
        <div>
          <h2 className="cu-dtitle" dir="auto">
            {titleOf(t, e)}
          </h2>
          <div className="cu-marks">
            <Tags k={k} e={e} review />
            {slots
              ? k.renderSlot(
                  "curate.row",
                  k.owner(`row:${e.id}`, () => ({ sub: e.id })),
                )
              : null}
          </div>
        </div>
        {e.src ? (
          <p className="cu-note src">
            {t("来自 {from} · {group}", { from: e.src.from, group: e.src.group })}
            {e.src.url ? (
              <>
                {" "}
                <a href={e.src.url} target="_blank" rel="noopener">
                  {t("在来源处查看")}
                </a>
              </>
            ) : null}
          </p>
        ) : null}
        <div className="cu-facts">
          <div className="cu-fact">
            <DateTile e={e} />
            <span>
              <b>{dayLabel(w0)}</b>
              <span className="m">{span}</span>
            </span>
          </div>
          {e.place ? (
            <div className="cu-fact">
              <span className="cu-ico">
                <Ico name="pin" size={19} />
              </span>
              <span className="cu-inline" dir="auto">
                <b>{e.place}</b>
                {common ? <i className="cu-tag">{t("常用地点")}</i> : null}
              </span>
            </div>
          ) : null}
        </div>
        <dl className="cu-dl cu-dhosts">
          <dt>{t("主办")}</dt>
          {e.trash || e.archived ? (
            <dd className="cu-inline">
              {e.src ? null : <Mark id={e.host} size={20} />}
              {hostName(k, e)}
            </dd>
          ) : (
            /* 收进来的一场：上面一行是那边的主办，下面能审的人加、减本城的主办（ev/hosts；名单空着时由能审的人代管，#456） */
            <dd>
              {e.src ? <span className="cu-inline">{hostName(k, e)}</span> : null}
              <Hosts k={k} e={e} />
            </dd>
          )}
        </dl>
        <dl className="cu-dl">
          {e.src ? (
            <>
              <dt>{t("收入", { $ctx: "标题：谁、什么时候把这一场从外面收进城的日历" })}</dt>
              <dd>
                {e.autoBy ? t("自动收入 · {name} 开启", { name: k.nameOf(e.autoBy) }) : k.nameOf(e.by)} · {when(e.at)}
              </dd>
            </>
          ) : null}
          <dt>{t("日历范围")}</dt>
          <dd>{SCOPES(t)[e.scope]}</dd>
          {e.reviewBy && !e.src ? (
            <>
              <dt>
                {e.review === "ok"
                  ? t("通过", { $ctx: "标题：谁、什么时候让这一场进了城的日历" })
                  : e.everListed
                    ? t("撤回", { $ctx: "标题：谁、什么时候把这一场从城的日历上撤回" })
                    : t("驳回", { $ctx: "标题：谁、什么时候驳回了这一场" })}
              </dt>
              <dd>
                {k.nameOf(e.reviewBy)} · {when(e.reviewAt)}
              </dd>
            </>
          ) : null}
          {e.trash ? (
            <>
              <dt>{t("删除", { $ctx: "标题：谁、什么时候删除了这一场" })}</dt>
              <dd>
                {k.nameOf(e.trash.by)} · {when(e.trash.at)}
              </dd>
            </>
          ) : null}
        </dl>
        {e.review === "no" && e.why ? (
          <div className={`cu-why ${e.everListed ? "off" : "no"}`}>
            <span className="cu-why-k">{t("理由")}</span>
            <p dir="auto">{e.why}</p>
          </div>
        ) : null}
        {slots ? (
          <div className="cu-slot">
            {k.renderSlot(
              "curate.review",
              k.owner(`review:${e.id}:${c.id}`, () => ({ sub: e.id, city: c.id })),
            )}
          </div>
        ) : null}
        {e.about ? (
          <section className="cu-about">
            <h3>{t("介绍")}</h3>
            <p className="cu-bio" dir="auto">
              {e.about}
            </p>
          </section>
        ) : null}
        {k.closed ? (
          /* A closed city (zumind 0184): where the steps and 删除 stood, why they are not there */
          <p className="cu-actions cu-closed">{t("这座城已关闭，不能再审核活动。")}</p>
        ) : (
          <div className="cu-actions">
            {stepsOf(k, e).map((s) => (
              <button key={s.key} type="button" className={`cu-b ${s.main ? "primary" : "ghost"}`} onClick={act(() => s.run([e]))}>
                {s.icon ? <Ico name="check" size={18} /> : null}
                {s.label}
              </button>
            ))}
            {e.trash ? null : (
              <>
                <span className="grow" />
                <button type="button" className="cu-b danger" onClick={act(() => trashStep(k).run([e]))}>
                  {t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" })}
                </button>
              </>
            )}
          </div>
        )}
        {/* pol: no 「发送至本城」 under the actions: a review only ever goes to the city it is made in, so the line told nothing (as 活动 dropped its own) */}
      </div>
    </aside>
  );
}

/* 封面：城里存着的文件（拿到地址以前照样画底色），或者收进来的那一场在那边的图；都没有就是一块底色 */
function Cover({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  if (e.cover !== "" && e.coverType !== "") return <Kept k={k} e={e} />;
  return <Shown e={e} url={e.src !== null ? e.image : ""} />;
}
function Kept({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  return <Shown e={e} url={k.useFile(e.cover, e.coverType) ?? ""} />;
}
function Shown({ e, url }: { readonly e: CurateEvent; readonly url: string }): ReactNode {
  return url ? (
    <img className="cu-cover" src={url} alt="" draggable={false} />
  ) : (
    <span className="cu-cover" style={{ "--h": hueOf(e) } as CSSProperties} aria-hidden="true" />
  );
}
