import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import { type CurateEvent, WHY_MAX } from "../model.ts";
import { COPY, OUT } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { mapLinks } from "./lib/ev.ts";

/** Which sheet is open, with what it is about. */
export type SheetSpec =
  | { readonly kind: "back"; readonly list: readonly CurateEvent[]; readonly note?: string; readonly done: (signed: boolean) => void }
  | { readonly kind: "trash"; readonly list: readonly CurateEvent[]; readonly done: (signed: boolean) => void }
  | { readonly kind: "map"; readonly place: string };

/** The sheet open now, if one is. */
export function Sheets({ k, spec, close }: { readonly k: Kit; readonly spec: SheetSpec | null; readonly close: () => void }): ReactNode {
  if (!spec) return null;
  const p = { k, close };
  switch (spec.kind) {
    case "back":
      return <SendBack {...p} list={spec.list} {...(spec.note === undefined ? {} : { note: spec.note })} done={spec.done} />;
    case "trash":
      return <TrashSheet {...p} list={spec.list} done={spec.done} />;
    case "map":
      return <MapSheet {...p} place={spec.place} />;
  }
}

type Props = { readonly k: Kit; readonly close: () => void };

function Paper({
  k,
  close,
  title,
  busy = false,
  err = "",
  children,
}: Props & { readonly title: string; readonly busy?: boolean; readonly err?: string; readonly children: ReactNode }): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(on) => (on || busy ? undefined : close())}
      title={title}
      closeLabel={k.t("关闭")}
      closable={!busy}
      {...(err ? { error: err } : {})}
      className="cu-sheet"
    >
      {children}
    </Sheet>
  );
}

function SendBack({ k, close, list, note, done }: Props & Pick<Extract<SheetSpec, { kind: "back" }>, "list" | "note" | "done">): ReactNode {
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
      ? t("关闭「{title}」", { title })
      : t("关闭 {n} 场活动", { n: list.length })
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
      const cleanWhy = why.trim().slice(0, WHY_MAX);
      await (note ? k.a.decline(list, cleanWhy, note) : k.a.decline(list, cleanWhy));
      done(true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={shut} title={head} busy={busy} err={err}>
      <textarea
        className="cu-sheet-in"
        rows={3}
        maxLength={WHY_MAX}
        placeholder={t("理由（选填）")}
        aria-label={t("理由")}
        value={why}
        onChange={(x) => setWhy(x.target.value)}
        // biome-ignore lint/a11y/noAutofocus: the sheet opens to be written in, as V0.2's put the cursor there
        autoFocus
      />
      <div className="cu-sheet-acts">
        <button type="button" className="cu-b primary" disabled={busy} onClick={() => void yes()}>
          {off ? t("关闭活动") : t("驳回", { $ctx: "按钮：不让这一场进城的日历" })}
        </button>
        <button type="button" className="cu-b ghost" onClick={shut}>
          {t("取消")}
        </button>
      </div>
      <p className="cu-sheet-meta">{t("发送至本城和发起人")}</p>
    </Paper>
  );
}

function TrashSheet({ k, close, list, done }: Props & Pick<Extract<SheetSpec, { kind: "trash" }>, "list" | "done">): ReactNode {
  const { t } = k;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const first = list[0];
  if (!first) return null;
  const one = list.length === 1;
  const head = one ? t("删除「{title}」？", { title: first.title || t("本场活动") }) : t("删除 {n} 场活动？", { n: list.length });
  const shut = (): void => {
    done(false);
    close();
  };
  const yes = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      for (const e of list) await k.a.bin(e, true);
      done(true);
      close();
    } catch (x) {
      setBusy(false);
      setErr((x as Error).message);
    }
  };
  return (
    <Paper k={k} close={shut} title={head} busy={busy} err={err}>
      {list.some((e) => e.src) ? <p className="cu-sheet-meta">{t("不再自动收入，可在「已删除」中恢复")}</p> : null}
      <div className="cu-sheet-acts">
        <button type="button" className="cu-b danger" disabled={busy} onClick={() => void yes()}>
          {t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" })}
        </button>
        <button type="button" className="cu-b ghost" onClick={shut}>
          {t("取消")}
        </button>
      </div>
      <p className="cu-sheet-meta">{t("发送至本城和发起人")}</p>
    </Paper>
  );
}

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
      <a className="cu-map-go" href={href} target="_blank" rel="noopener noreferrer" onClick={close}>
        <span className={`cu-map-mark ${cls}`}>{mark}</span>
        <span className="cu-map-t">
          <b>{title}</b>
          {sub ? <span>{sub}</span> : null}
        </span>
        {OUT}
      </a>
    </li>
  );
  return (
    <Paper k={k} close={close} title={name}>
      <ul className="cu-map-pick">
        {osm ? row(osm.href, "OSM", "osm", "OpenStreetMap", t("开源地图")) : null}
        {g ? row(g.href, "G", "g", t("Google 地图"), "") : null}
        <li>
          <button type="button" className="cu-map-go" onClick={() => void copy()}>
            <span className="cu-map-mark">{COPY}</span>
            <span className="cu-map-t">
              <b>{t("复制地点")}</b>
            </span>
          </button>
        </li>
      </ul>
    </Paper>
  );
}
