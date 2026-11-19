/* 主办名单（spec #350「主办与权限」，记录 ev/hosts，规则在 lib/ev.js 的 hostLists）。
   HostList 是一块名单：谁是主办，首位主办挂个标记。只有首位主办（还没被城的审核人移除）能「添加主办」、移除别的主办；
   他自己那一行不能移出，写着谁能移除他（pol: curators and coordinators, in 策展）。后加的主办只看得到名单。城的审核人在策展里加、减（curate/hosts.tsx）。
   「添加主办」是一张纸（os.sheet），里面的东西经 portal 画进去：从本城居民、友人、报名的人里搜（index.js 的 hostPicks），人数不限；
   没打字时按名字排、最多列 30 个，重名的带身份号前几位（people.ts）。
   每次加、减都整份签一条 ev/hosts（index.js 的 setHosts）。按钮用 src/ui 的 Button，样子和管理页的卡一致 */
import { UserPlus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/ui.js";
import { Button } from "../../v02/ui/button";
import { SHORT_ID, shortlist, twins } from "./people.ts";
import type { PageProps } from "./types.ts";

const t = domain("events");

type Props = Pick<PageProps, "os" | "api" | "e" | "run">;

export function HostList({ os, api, e, run }: Props) {
  const hosts: string[] = e.hosts || [];
  /* 首位主办被城的审核人移除以后，名单只有审核人能改 */
  const lead = api.me === e.host && hosts.includes(e.host);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const close = useRef<(() => void) | null>(null);
  useEffect(() => () => close.current?.(), []);
  const open = () => {
    close.current = os.sheet(`<h2>${t("添加主办")}</h2><div data-hosts></div>`, (el, done) => {
      setBox(el.querySelector<HTMLElement>("[data-hosts]"));
      close.current = done;
      return () => {
        setBox(null);
        close.current = null;
      };
    });
  };
  const set = (list: string[]) => run(() => api.setHosts(e, list));
  return (
    <section className="ev-hosts">
      <h3 className="ev-panel-h">{t("主办")}</h3>
      <ul className="plain ev-crew">
        {hosts.map((who) => (
          <li key={who}>
            <span className="row">
              <Raw html={sigil(os.who(who), 24)} />
              {os.name(who)}
              {who === e.host ? <span className="ev-tag">{t("首位主办")}</span> : null}
            </span>
            {!lead ? null : who === e.host ? (
              <span className="meta">{t("本城策展人或协调者可在策展中移除你", { $ctx: "首位主办自己那一行：自己不能移出，谁能、在哪里移除" })}</span>
            ) : (
              <Button variant="ghost" aria-label={t("移除 {name}", { name: os.name(who) })} onClick={set(hosts.filter((x) => x !== who))}>
                {t("移除", { $ctx: "按钮：不再让这个人当这一场的主办" })}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {lead ? (
        <Button onClick={open}>
          <UserPlus aria-hidden />
          {t("添加主办")}
        </Button>
      ) : null}
      {lead && box ? createPortal(<AddHosts {...{ os, api, e, add: (who: string) => set([...hosts, who]) }} />, box) : null}
    </section>
  );
}

/* 纸里的那一块：搜索框和候选，已经是主办的不列 */
function AddHosts({ os, api, e, add }: Pick<Props, "os" | "api" | "e"> & { add: (who: string) => () => void }) {
  const [q, setQ] = useState("");
  const want = q.trim().toLowerCase();
  const { list: people, more } = shortlist(
    api.hostPicks(e).filter((who) => !e.hosts.includes(who)),
    { want, nameOf: (who) => os.name(who) },
  );
  const same = twins(people, (who) => os.name(who));
  return (
    <>
      <input
        className="field"
        type="search"
        value={q}
        placeholder={t("搜索名字或账号")}
        aria-label={t("搜索名字或账号")}
        autoComplete="off"
        onChange={(x) => setQ(x.target.value)}
      />
      <ul className="plain ev-crew">
        {people.length ? (
          people.map((who) => (
            <li key={who}>
              <span className="row">
                <Raw html={sigil(os.who(who), 24)} />
                {os.name(who)}
                {same.has(who) ? <span className="ev-id">{who.slice(0, SHORT_ID)}</span> : null}
              </span>
              <Button variant="primary" aria-label={t("添加 {name}", { name: os.name(who) })} onClick={add(who)}>
                {t("添加", { $ctx: "按钮：把这个人加成这一场的主办" })}
              </Button>
            </li>
          ))
        ) : (
          <li>
            <span className="meta">{want ? t("未找到") : t("暂无可选的人")}</span>
          </li>
        )}
        {more ? (
          <li className="ev-more">
            <span className="meta">{t("继续输入名字查找更多")}</span>
          </li>
        ) : null}
      </ul>
      <div className="links" style={{ marginTop: 12 }}>
        <Button variant="ghost" data-close>
          {t("完成")}
        </Button>
      </div>
    </>
  );
}
