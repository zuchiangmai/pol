/* 点开的那一场里「主办」那一格（spec #350「主办与权限」，记录 ev/hosts，规则在 lib/ev.js 的 hostLists）。
   城的审核人给本城一场加、减主办：每位主办都能移除，首位主办也能（之后主办名单只有审核人能改）；只剩一位时不给移除。
   「把自己加为主办」就是接手，之后按主办算。「添加主办」是一张纸（os.sheet），里面经 portal 画：从本城居民和报了名的人里挑。
   每次加、减都整份签一条 ev/hosts（index.js 的 setHosts） */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ViewOs } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/ui.js";

const t = domain("curate");

/* 一场活动、一座城都是 lib 里折出来的，还没写类型 */
type Any = any;
interface Props {
  os: ViewOs;
  api: { me: string; setHosts: (c: Any, e: Any, hosts: string[]) => Promise<unknown> };
  c: Any;
  e: Any;
  run: (fn: () => unknown) => () => void;
}

export function Hosts({ os, api, c, e, run }: Props) {
  const hosts: string[] = e.hosts || [];
  const [box, setBox] = useState<HTMLElement | null>(null);
  const close = useRef<(() => void) | null>(null);
  useEffect(() => () => close.current?.(), []);
  const set = (list: string[]) => run(() => api.setHosts(c, e, list));
  const open = () => {
    close.current = os.sheet(`<h2 class="cu-sheet-t">${t("添加主办")}</h2><div data-hosts></div>`, (el, done) => {
      setBox(el.querySelector<HTMLElement>("[data-hosts]"));
      close.current = done;
      return () => {
        setBox(null);
        close.current = null;
      };
    });
  };
  return (
    <div className="cu-hosts">
      <ul className="plain">
        {hosts.map((who) => (
          <li key={who} className="cu-inline">
            <Raw html={sigil(who, 20)} />
            {os.name(who)}
            {who === e.host ? <i className="cu-tag">{t("首位主办")}</i> : null}
            {hosts.length > 1 ? (
              <button
                type="button"
                className="cu-b sm ghost"
                aria-label={t("移除 {name}", { name: os.name(who) })}
                onClick={set(hosts.filter((x) => x !== who))}
              >
                {t("移除", { $ctx: "按钮：不再让这个人当这一场的主办" })}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="cu-inline">
        <button type="button" className="cu-b sm" onClick={open}>
          {t("添加主办")}
        </button>
        {hosts.includes(api.me) ? null : (
          <button type="button" className="cu-b sm" onClick={set([...hosts, api.me])}>
            {t("把自己加为主办")}
          </button>
        )}
      </div>
      {box ? createPortal(<Picker {...{ os, c, e, hosts, add: (who: string) => set([...hosts, who]) }} />, box) : null}
    </div>
  );
}

/* 纸里的那一块：搜索框和本城居民、报了名的人，已经是主办的不列 */
function Picker({ os, c, e, hosts, add }: Pick<Props, "os" | "c" | "e"> & { hosts: string[]; add: (who: string) => () => void }) {
  const [q, setQ] = useState("");
  const want = q.trim().toLowerCase();
  const people = [...new Set([...os.city.members(c.id), ...e.going.keys()])]
    .filter((who) => !hosts.includes(who))
    .map((who) => ({ who, name: os.name(who) }))
    .filter((p) => !want || p.name.toLowerCase().includes(want) || p.who.startsWith(want))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 30);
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
      <ul className="plain cu-people">
        {people.length ? (
          people.map((p) => (
            <li key={p.who}>
              <button type="button" className="cu-person" aria-label={t("添加 {name}", { name: p.name })} onClick={add(p.who)} data-close>
                <Raw html={sigil(p.who, 32)} />
                <span className="grow">
                  <b>{p.name}</b>
                  <span className="mono">{p.who.slice(0, 16)}</span>
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="meta">{t("未找到")}</li>
        )}
      </ul>
      <p className="meta">{t("发送至本城和本场活动", { $key: true })}</p>
    </>
  );
}
