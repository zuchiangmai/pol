/* 策展的纸（部件库的 Sheet）：驳回或撤回（写一句理由）、删除、换城、在地图上找一个地点。添加主办那张在 hosts.tsx。
   一次开一张：页面记着开的是哪一张（SheetSpec），关了就是 null。纸上的字、按钮照 V0.2；
   记录的事交给模型（k.a 的动作），碰浏览器的（剪贴板）交给界面插件（index.ts） */

import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import { type CurateEvent, WHY_MAX } from "../model.ts";
import { COPY, Mark, OUT } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { mapLinks } from "./lib/ev.ts";

/** Which sheet is open, with what it is about. */
export type SheetSpec =
  /** 驳回 or 撤回 these events, with one reason; `done` hears whether it was signed. */
  | { readonly kind: "back"; readonly list: readonly CurateEvent[]; readonly done: (signed: boolean) => void }
  | { readonly kind: "trash"; readonly e: CurateEvent }
  | { readonly kind: "cities"; readonly role: string }
  | { readonly kind: "map"; readonly place: string };

/** The sheet open now, if one is. */
export function Sheets({ k, spec, close }: { readonly k: Kit; readonly spec: SheetSpec | null; readonly close: () => void }): ReactNode {
  if (!spec) return null;
  const p = { k, close };
  switch (spec.kind) {
    case "back":
      return <SendBack {...p} list={spec.list} done={spec.done} />;
    case "trash":
      return <TrashSheet {...p} e={spec.e} />;
    case "cities":
      return <Cities {...p} role={spec.role} />;
    case "map":
      return <MapSheet {...p} place={spec.place} />;
  }
}

type Props = { readonly k: Kit; readonly close: () => void };

/** A sheet of the page: open while it is drawn, closed by its 关闭, Esc or a press outside. */
function Paper({ k, close, title, children }: Props & { readonly title: string; readonly children: ReactNode }): ReactNode {
  return (
    <Sheet open onOpenChange={(on) => (on ? undefined : close())} title={title} closeLabel={k.t("关闭")} className="cu-sheet">
      {children}
    </Sheet>
  );
}

/* 驳回（通过了的就是撤回）：可以写一句为什么，这座城的人和主办都看得到；一次几场就共用这一句。
   签好了 done(true)，没签就关上了 done(false)：界面据此跳到下一场 */
function SendBack({ k, close, list, done }: Props & Pick<Extract<SheetSpec, { kind: "back" }>, "list" | "done">): ReactNode {
  const { t } = k;
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const e = list[0];
  if (!e) return null;
  const off = e.review === "ok";
  const one = list.length === 1;
  const title = e.title || t("本场活动");
  const head = off
    ? one
      ? t("撤回「{title}」", { title })
      : t("撤回 {n} 场活动", { n: list.length })
    : one
      ? t("驳回「{title}」", { title })
      : t("驳回 {n} 场活动", { n: list.length });
  const shut = (): void => {
    done(false);
    close();
  };
  const yes = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await k.a.decline(list, why.trim().slice(0, WHY_MAX));
      done(true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={shut} title={head}>
      <textarea
        className="field"
        rows={3}
        maxLength={WHY_MAX}
        placeholder={t("理由（选填）")}
        aria-label={t("理由")}
        style={{ fontFamily: "inherit" }}
        value={why}
        onChange={(x) => setWhy(x.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the sheet opens to be written in, as V0.2's put the cursor there
        autoFocus
      />
      <div className="links" style={{ marginTop: 12 }}>
        <button type="button" className="btn primary" disabled={busy} onClick={() => void yes()}>
          {off ? t("撤回", { $ctx: "按钮：把通过了的活动从城的日历上撤下来" }) : t("驳回", { $ctx: "按钮：不让这一场进城的日历" })}
        </button>
        <button type="button" className="link" onClick={shut}>
          {t("取消")}
        </button>
      </div>
      <p className="meta">{t("发送至本城和主办", { $key: true })}</p>
      <p className="say bad">{err}</p>
    </Paper>
  );
}

/* 删除：删了的各个应用都看不到，只在「已删除」里；恢复就回到删之前的样子 */
function TrashSheet({ k, close, e }: Props & { readonly e: CurateEvent }): ReactNode {
  const { t } = k;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const yes = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await k.a.bin(e, true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={close} title={t("删除「{title}」？", { title: e.title || t("本场活动") })}>
      {e.src ? <p className="meta">{t("不再自动收入，可在「已删除」中恢复")}</p> : null}
      <div className="links" style={{ marginTop: 12 }}>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void yes()}>
          {t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" })}
        </button>
        <button type="button" className="link" onClick={close}>
          {t("取消")}
        </button>
      </div>
      <p className="meta">{t("发送至本城和主办", { $key: true })}</p>
      <p className="say bad">{err}</p>
    </Paper>
  );
}

/* 换城：我能审的每一座（pol 的页面在一座城里：就是这一座） */
function Cities({ k, close, role }: Props & { readonly role: string }): ReactNode {
  const { t, c } = k;
  const waiting = k.evs.filter((e) => e.review === "wait").length;
  return (
    <Paper k={k} close={close} title={t("你策展的城")}>
      <ul className="plain cu-people">
        <li>
          <a href={`/curate/${c.id}`} className="cu-person on" onClick={close}>
            <Mark id={c.id} size={36} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{role}</span>
            </span>
            {waiting ? <i className="cu-badge">{waiting}</i> : null}
          </a>
        </li>
      </ul>
    </Paper>
  );
}

/* 在地图上找这个地点：开源的 OpenStreetMap 在前，再是 Google 地图，最后能把这句地点复制走。地点只是一句字、没有坐标，链接都新开一页 */
function MapSheet({ k, close, place }: Props & { readonly place: string }): ReactNode {
  const { t } = k;
  const name = place.trim().replace(/\s+/g, " ");
  const [osm, g] = mapLinks(place);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(name)) {
      k.toast(t("已复制"));
      close();
    } else k.toast(t("复制失败"), true);
  };
  const row = (href: string, mark: ReactNode, cls: string, title: string, sub: string): ReactNode => (
    <li>
      <a className="map-go" href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
        <span className={`map-mark ${cls}`}>{mark}</span>
        <span className="map-t">
          <b>{title}</b>
          {sub ? <span>{sub}</span> : null}
        </span>
        {OUT}
      </a>
    </li>
  );
  return (
    <Paper k={k} close={close} title={name}>
      <ul className="plain map-pick">
        {osm ? row(osm.href, "OSM", "osm", "OpenStreetMap", t("开源地图")) : null}
        {g ? row(g.href, "G", "g", t("Google 地图"), "") : null}
        <li>
          <button type="button" className="map-go" onClick={() => void copy()}>
            <span className="map-mark">{COPY}</span>
            <span className="map-t">
              <b>{t("复制地点")}</b>
            </span>
          </button>
        </li>
      </ul>
    </Paper>
  );
}
