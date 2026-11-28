/* 点开的那一场里「主办」那一格（spec #350「主办与权限」，记录 ev/hosts，规则在 kinds/events.ts 的主办名单）。
   城的审核人给本城一场加、减主办：每位主办都能移除，首位主办也能（之后主办名单只有审核人能改）；只剩一位时不给移除。
   「把自己加为主办」就是接手，之后按主办算。「添加主办」是一张纸（部件库的 Sheet）：从本城居民和报了名的人里挑。
   每次加、减都整份签一条 ev/hosts（模型的 setHosts） */

import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Mark } from "./icons.tsx";
import { handleOf, hostCandidates, isAccountHost, type Kit } from "./kit.ts";

export function Hosts({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  const { t } = k;
  const hosts = e.hosts;
  const accountCount = hosts.filter(isAccountHost).length;
  const [adding, setAdding] = useState(false);
  const set = (list: readonly string[]): (() => Promise<void>) => k.run(() => k.a.setHosts(e, list));
  return (
    <div className="cu-hosts">
      <ul className="plain">
        {hosts.map((who) => {
          const handle = isAccountHost(who) ? handleOf(k, who) : undefined;
          const removable = !k.closed && (isAccountHost(who) ? accountCount > 1 : hosts.length > 1);
          const addr = isAccountHost(who) ? (handle ? `/@${handle}` : `/@${who}`) : "";
          return (
            <li key={who} className="cu-inline">
              <Mark id={who} size={20} />
              {addr ? (
                <a className="cu-host-link" href={addr}>
                  {k.nameOf(who)}
                  {handle ? <span className="cu-handle"> @{handle}</span> : null}
                </a>
              ) : (
                <span>{k.nameOf(who)}</span>
              )}
              {removable ? (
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
          );
        })}
      </ul>
      {k.closed ? null : (
        <>
          <div className="cu-inline">
            <button type="button" className="cu-b sm" onClick={() => setAdding(true)}>
              {t("添加发起人")}
            </button>
            {hosts.includes(k.me) ? null : (
              <button type="button" className="cu-b sm" onClick={set([...hosts, k.me])}>
                {t("把自己加为发起人")}
              </button>
            )}
          </div>
          <Sheet open={adding} onOpenChange={setAdding} title={t("添加发起人")} closeLabel={t("关闭")} className="cu-sheet">
            <Picker k={k} e={e} add={(who) => void set([...hosts, who])()} done={() => setAdding(false)} />
          </Sheet>
        </>
      )}
    </div>
  );
}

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
  const trimmed = q.trim();
  const rawWant = trimmed.toLowerCase();
  const want = rawWant.startsWith("@") ? rawWant.slice(1) : rawWant;
  const people = hostCandidates(k, e)
    .filter((who) => !e.hosts.includes(who))
    .map((who) => ({ who, name: k.nameOf(who), handle: handleOf(k, who) }))
    .filter(
      (p) =>
        !want ||
        p.name.toLowerCase().includes(want) ||
        (p.handle?.toLowerCase().includes(want) ?? false) ||
        p.who.toLowerCase().includes(want),
    )
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 30);
  const customCandidate = trimmed.startsWith("@") ? trimmed.slice(1).trim() : trimmed;
  const canAddCustom =
    customCandidate !== "" &&
    !e.hosts.some((h) => h.toLowerCase() === customCandidate.toLowerCase() || k.nameOf(h).toLowerCase() === customCandidate.toLowerCase());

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
        onKeyDown={(ev) => {
          if (ev.key === "Enter" && canAddCustom && people.length === 0) {
            ev.preventDefault();
            add(customCandidate);
            done();
          }
        }}
      />
      <ul className="cu-people">
        {people.map((p) => (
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
                <span className="cu-person-id">{p.handle ? `@${p.handle}` : p.who.slice(0, 16)}</span>
              </span>
            </button>
          </li>
        ))}
        {canAddCustom ? (
          <li>
            <button
              type="button"
              className="cu-person"
              aria-label={t("添加 {name}", { name: customCandidate })}
              onClick={() => {
                add(customCandidate);
                done();
              }}
            >
              <Mark id={customCandidate} size={32} />
              <span className="cu-person-body">
                <b>＋ {t("添加“{name}”", { name: customCandidate })}</b>
              </span>
            </button>
          </li>
        ) : null}
        {!people.length && !canAddCustom ? <li className="cu-sheet-meta">{t("未找到")}</li> : null}
      </ul>
      <p className="cu-sheet-meta">{t("发送至本城和本场活动", { $key: true })}</p>
    </>
  );
}
