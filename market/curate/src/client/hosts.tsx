/* 点开的那一场里「主办」那一格（spec #350「主办与权限」，记录 ev/hosts，规则在 kinds/events.ts 的主办名单）。
   城的审核人给本城一场加、减主办：每位主办都能移除，首位主办也能（之后主办名单只有审核人能改）；只剩一位时不给移除。
   「把自己加为主办」就是接手，之后按主办算。「添加主办」是一张纸（部件库的 Sheet）：从本城居民和报了名的人里挑。
   每次加、减都整份签一条 ev/hosts（模型的 setHosts） */

import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";

export function Hosts({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  const { t } = k;
  const hosts = e.hosts;
  const [adding, setAdding] = useState(false);
  const set = (list: readonly string[]): (() => Promise<void>) => k.run(() => k.a.setHosts(e, list));
  return (
    <div className="cu-hosts">
      <ul className="plain">
        {hosts.map((who) => (
          <li key={who} className="cu-inline">
            <Mark id={who} size={20} />
            {k.nameOf(who)}
            {who === e.host ? <i className="cu-tag">{t("首位主办")}</i> : null}
            {hosts.length > 1 && !k.closed ? (
              <button
                type="button"
                className="cu-b sm ghost"
                aria-label={t("移除 {name}", { name: k.nameOf(who) })}
                onClick={set(hosts.filter((x) => x !== who))}
              >
                {t("移除", { $ctx: "按钮：不再让这个人当这一场的主办" })}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {/* A closed city (zumind 0184): the hosts are listed, and none is added or removed */}
      {k.closed ? null : (
        <>
          <div className="cu-inline">
            <button type="button" className="cu-b sm" onClick={() => setAdding(true)}>
              {t("添加主办")}
            </button>
            {hosts.includes(k.me) ? null : (
              <button type="button" className="cu-b sm" onClick={set([...hosts, k.me])}>
                {t("把自己加为主办")}
              </button>
            )}
          </div>
          <Sheet open={adding} onOpenChange={setAdding} title={t("添加主办")} closeLabel={t("关闭")} className="cu-sheet">
            <Picker k={k} e={e} add={(who) => void set([...hosts, who])()} done={() => setAdding(false)} />
          </Sheet>
        </>
      )}
    </div>
  );
}

/* 纸里的那一块：搜索框和本城居民、报了名的人，已经是主办的不列；挑了一位，纸就收起 */
function Picker({
  k,
  e,
  add,
  done,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly add: (who: string) => void;
  readonly done: () => void;
}): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const want = q.trim().toLowerCase();
  const people = [...new Set([...k.c.members, ...e.going.keys()])]
    .filter((who) => !e.hosts.includes(who))
    .map((who) => ({ who, name: k.nameOf(who) }))
    .filter((p) => !want || p.name.toLowerCase().includes(want) || p.who.startsWith(want))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 30);
  return (
    <>
      <input
        className="cu-sheet-in"
        type="search"
        value={q}
        placeholder={t("搜索名字或账号")}
        aria-label={t("搜索名字或账号")}
        autoComplete="off"
        onChange={(x) => setQ(x.target.value)}
      />
      <ul className="cu-people">
        {people.length ? (
          people.map((p) => (
            <li key={p.who}>
              <button
                type="button"
                className="cu-person"
                aria-label={t("添加 {name}", { name: p.name })}
                onClick={() => {
                  add(p.who);
                  done();
                }}
              >
                <Mark id={p.who} size={32} />
                <span className="cu-person-body">
                  <b>{p.name}</b>
                  <span className="cu-person-id">{p.who.slice(0, 16)}</span>
                </span>
              </button>
            </li>
          ))
        ) : (
          <li className="cu-sheet-meta">{t("未找到")}</li>
        )}
      </ul>
      <p className="cu-sheet-meta">{t("发送至本城和本场活动", { $key: true })}</p>
    </>
  );
}
