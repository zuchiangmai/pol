// Social Layer's own page (pol's: V0.2 gave the app none, and put its parts
// into 活动, 策展 and 大使馆). A coordinator or a curator sets the group the
// city sends to, whether sending is on, and which coming events go; the
// model keeps the records (board.ts) and this only draws, in the person's
// words. An event's time is in its own zone, followed by the zone when the
// device's differs, as 活动 writes it. Whether a row is sent is said once,
// by its switch; titles wrap, never cut.

import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { Switch } from "@pol/ui-kit/switch";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { type FormEvent, type ReactNode, useState } from "react";
import type { SolaBoardEvent, SolaBoardRead } from "../model.ts";
import { said } from "./common.tsx";
import type { SolaPageProps, SolaProps, T } from "./face.ts";
import { clock, dayLabel, wall } from "./lib/ev.ts";
import "@pol/ui-kit/kiln.css";
import "./sola.css";

/** Whether a zone is named and Intl knows it: an event's zone is what its host wrote. */
const zoneOk = (tz: string): boolean => {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** When an event starts: its day and time in its own zone, and the zone when the device's differs then. */
export const whenOf = (e: Pick<SolaBoardEvent, "start" | "tz">): string => {
  const tz = zoneOk(e.tz) ? e.tz : "";
  const w = wall(e.start, tz);
  return `${dayLabel(w)} ${clock(w)}${tz ? zoneSuffix(tz, e.start) : ""}`;
};

export function SolaPage({
  useBoard,
  useCity,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  save,
  choose,
  t,
}: SolaPageProps): ReactNode {
  const may = useBoard((b) => b.may);
  const read = useBoard((b) => b.read);
  const served = useBoard((b) => b.served);
  const ready = useCity((c) => c.loaded);
  const city = useCity((c) => (c.did ? c.name : ""));
  // A closed city (zumind 0184) sends nothing new: its group and its events are shown, and nothing is changed.
  const closed = useCity((c) => c.closed !== undefined);
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "sola")?.title ?? "sola");
  const plain = (
    <PageBar
      title={title}
      named={false}
      picture={<Picture art="layers" title={title} />}
      back={{ label: t("返回桌面"), go: () => go("/") }}
    />
  );
  const bar = renderFactorySlot("city.bar", { title, named: false, picture: { art: "layers" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame sl-frame">
      {bar}
      {line}
      <div className="sl-page">
        <header className="sl-top">
          <h1>{title}</h1>
          {city ? (
            <span className="sl-city" dir="auto">
              {city}
            </span>
          ) : null}
        </header>
        <main className="sl-main">
          {!may && ready ? (
            <p className="sl-quiet">{t("仅协调者和策展人可设置发送")}</p>
          ) : may && read ? (
            <>
              {closed ? <Bound read={read} t={t} /> : <Bind read={read} save={save} useStore={useStore} actions={actions} t={t} />}
              <Events read={read} served={served} closed={closed} choose={choose} t={t} />
            </>
          ) : (
            <p className="sl-quiet">{t("正在读取")}</p>
          )}
        </main>
      </div>
    </div>
  );
}

/** The group the city sends to, as a closed city keeps it; where the form stood, why it is not there. */
function Bound({ read, t }: { readonly read: SolaBoardRead; readonly t: T }): ReactNode {
  return (
    <div className="sl-card sl-bind">
      <div className="sl-field">
        <span>{t("发送至的组")}</span>
        <b className="sl-group-name" dir="auto">
          {read.group}
        </b>
      </div>
      <p className="sl-quiet sl-closed">{t("这座城已关闭，不能再更改发送设置。")}</p>
    </div>
  );
}

function Bind({
  read,
  save,
  useStore,
  actions,
  t,
}: {
  readonly read: SolaBoardRead;
  readonly save: SolaProps["save"];
  readonly useStore: SolaPageProps["useStore"];
  readonly actions: SolaPageProps["actions"];
  readonly t: T;
}): ReactNode {
  const dirty = useStore((s) => s.dirty);
  const draftGroup = useStore((s) => s.draftGroup);
  const draftOn = useStore((s) => s.draftOn);
  const group = dirty ? draftGroup : read.group;
  const on = dirty ? draftOn : read.on;
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!group.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await save(group, on);
      actions.resetBind();
      setSaved(true);
    } catch (err) {
      setError(said(err));
    }
    setBusy(false);
  };
  return (
    <form className="sl-card sl-bind" onSubmit={go}>
      <label className="sl-field">
        <span>{t("发送至的组")}</span>
        <input
          className="field"
          value={group}
          dir="auto"
          onChange={(e) => {
            actions.editBind(e.target.value, on);
            setSaved(false);
          }}
        />
      </label>
      <div className="sl-line">
        <label htmlFor="sl-bind-on">{t("同时发送至 Social Layer")}</label>
        <Switch
          id="sl-bind-on"
          checked={on}
          onCheckedChange={(v) => {
            actions.editBind(group, v);
            setSaved(false);
          }}
        />
      </div>
      <div className="sl-save">
        {saved ? <span className="sl-ok">{t("已保存")}</span> : null}
        <button type="submit" className="btn primary" disabled={busy || !group.trim()}>
          {t("保存")}
        </button>
      </div>
      {error ? (
        <p className="say bad" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function Events({
  read,
  served,
  closed,
  choose,
  t,
}: {
  readonly read: SolaBoardRead;
  readonly served: boolean;
  readonly closed: boolean;
  readonly choose: SolaProps["choose"];
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const flip = (e: SolaBoardEvent, send: boolean) => async (): Promise<void> => {
    setBusy(e.id);
    setError("");
    try {
      await choose(e.id, send);
    } catch (err) {
      setError(said(err));
    }
    setBusy("");
  };
  const { events } = read;
  return (
    <section className="sl-card sl-events">
      {served ? null : <p className="sl-quiet">{t("此服务器未启用 Social Layer 发件箱")}</p>}
      {error ? (
        <p className="say bad" role="alert">
          {error}
        </p>
      ) : null}
      {events.length ? (
        <>
          <h2>{t("即将举行 {n} 场", { n: events.length })}</h2>
          <ul className="sl-evs">
            {events.map((e) => (
              <li key={e.id}>
                <div className="sl-ev">
                  {closed ? (
                    <span className="sl-ev-t">
                      <b dir="auto">{e.title || t("未命名")}</b>
                      <span>{whenOf(e)}</span>
                    </span>
                  ) : (
                    <label className="sl-ev-t" htmlFor={`sl-ev-${e.id}`}>
                      <b dir="auto">{e.title || t("未命名")}</b>
                      <span>{whenOf(e)}</span>
                    </label>
                  )}
                  {closed ? null : (
                    <span className="sl-ev-go">
                      <span>{t("发送", { $ctx: "开关：本城把这一场发到 Social Layer" })}</span>
                      <Switch
                        id={`sl-ev-${e.id}`}
                        aria-label={t("发送", { $ctx: "开关：本城把这一场发到 Social Layer" })}
                        checked={e.send}
                        disabled={busy !== ""}
                        onCheckedChange={(v) => void flip(e, v)()}
                      />
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="sl-quiet">{t("暂无待发送的活动")}</p>
      )}
    </section>
  );
}
