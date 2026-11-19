// Social Layer's own page (pol's: V0.2 gave the app none, and put its parts
// into 活动, 策展 and 大使馆). A coordinator or a curator sets the group the
// city sends to, whether sending is on, and which coming events go; the app
// keeps the records (market/sola board.ts) and this only draws, in the
// person's words. An event's time is in its own zone, followed by the zone
// when the device's differs, as 活动 writes it. Whether a row is sent is said
// once, by its switch; titles wrap, never cut.

import { NOT_IN_OFFICE, SERVICE_MISSING, type SolaBoard, type SolaBoardEvent, type SolaBoardRead } from "@pol/app-kit/views/sola";
import { type FormEvent, type ReactNode, useEffect, useReducer, useState } from "react";
import type { ViewOs } from "../../os.ts";
import { CHEVRON } from "../../v02/lib/frame.js";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { zoneSuffix } from "../../v02/ui/zone-picker.tsx";
import { clock, dayLabel, wall } from "./lib/ev.js";
import "./sola.css";

const t = domain("sola");
const tOs = domain("os");

interface Given {
  readonly os: ViewOs;
  readonly api: SolaBoard;
}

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

/** What the app rejects with, in the person's words; anything else as it came. */
const said = (err: unknown): string => {
  const m = err instanceof Error ? err.message : String(err);
  return m === NOT_IN_OFFICE ? t("仅协调者和策展人可设置发送") : m === SERVICE_MISSING ? t("此服务器未启用 Social Layer 发件箱") : m;
};

export function SolaPage({ os, api }: Given): ReactNode {
  const [, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => api.watch(bump), [api]);
  useEffect(() => api.load(), [api]);
  const city = os.city.now();
  const read = api.read();
  return (
    <div className="frame sl-frame">
      <div className="sl-page">
        <header className="sl-top">
          <button type="button" className="home" data-home aria-label={tOs("返回桌面")}>
            <Raw html={CHEVRON} />
          </button>
          <h1>{os.title()}</h1>
          {city ? (
            <span className="sl-city" dir="auto">
              {city.name}
            </span>
          ) : null}
        </header>
        <main className="sl-main">
          {!api.may() ? (
            <p className="sl-quiet">{t("仅协调者和策展人可设置发送")}</p>
          ) : read ? (
            <>
              <Bind api={api} read={read} />
              <Events api={api} read={read} />
            </>
          ) : (
            <p className="sl-quiet">{t("正在读取")}</p>
          )}
        </main>
      </div>
    </div>
  );
}

function Bind({ api, read }: { readonly api: SolaBoard; readonly read: SolaBoardRead }): ReactNode {
  const [group, setGroup] = useState(read.group);
  const [on, setOn] = useState(read.on);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  // The form follows the records until the person changes it.
  useEffect(() => {
    if (dirty) return;
    setGroup(read.group);
    setOn(read.on);
  }, [read.group, read.on, dirty]);
  const edit = (): void => {
    setDirty(true);
    setSaved(false);
  };
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!group.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await api.save(group, on);
      setDirty(false);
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
            setGroup(e.target.value);
            edit();
          }}
        />
      </label>
      <label className="sl-line">
        <span>{t("同时发送至 Social Layer")}</span>
        <input
          type="checkbox"
          role="switch"
          aria-checked={on}
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            edit();
          }}
        />
      </label>
      <div className="sl-save">
        {saved ? <span className="sl-ok">{tOs("已保存")}</span> : null}
        <button type="submit" className="btn primary" disabled={busy || !group.trim()}>
          {tOs("保存")}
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

function Events({ api, read }: { readonly api: SolaBoard; readonly read: SolaBoardRead }): ReactNode {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const flip = (e: SolaBoardEvent, send: boolean) => async (): Promise<void> => {
    setBusy(e.id);
    setError("");
    try {
      await api.pick(e.id, send);
    } catch (err) {
      setError(said(err));
    }
    setBusy("");
  };
  const { events } = read;
  return (
    <section className="sl-card sl-events">
      {api.served() ? null : <p className="sl-quiet">{t("此服务器未启用 Social Layer 发件箱")}</p>}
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
                <label className="sl-ev">
                  <span className="sl-ev-t">
                    <b dir="auto">{e.title || t("未命名")}</b>
                    <span>{whenOf(e)}</span>
                  </span>
                  <span className="sl-ev-go">
                    <span>{t("发送", { $ctx: "开关：本城把这一场发到 Social Layer" })}</span>
                    <input type="checkbox" role="switch" aria-checked={e.send} checked={e.send} disabled={busy !== ""} onChange={flip(e, !e.send)} />
                  </span>
                </label>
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
