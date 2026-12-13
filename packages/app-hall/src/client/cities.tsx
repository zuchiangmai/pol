import { domain } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import { type HallCity, HOME, isSyncCandidate } from "../model.ts";
import type { HallProps } from "./kit.ts";
import { section } from "./section.tsx";
import { SyncSheet } from "./sync-sheet.tsx";

type Words = HallProps["words"];

const standingOf = (words: Words): Readonly<Record<NonNullable<HallCity["standing"]>, string>> => ({
  coordinator: words.os("Coordinator"),
  curator: words.os("Curator"),
  resident: words.os("Resident"),
  waiting: words.os("Awaiting admission"),
  visitor: words.os("Visiting"),
});

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export function Cities(props: HallProps & { readonly inner: string }): ReactNode {
  const { useHall, useMe, words, inner, t } = props;
  const list = useHall((h) => h.cities);
  const syncCity = useHall((h) => h.syncCity);
  const me = useMe((m) => m.did);
  const target = decoded(inner);
  const one = inner ? list.find((c) => c.did === target || c.handle === target) : undefined;
  if (one) return <City {...props} c={one} />;
  const unaffiliated = list.length === 0 || (Boolean(me) && (syncCity === "" || !list.some(isSyncCandidate)));
  return (
    <>
      {unaffiliated ? <p className="hl-note hl-cities-empty">{t("You’re not in any city.")}</p> : null}
      {list.length > 0 ? (
        <ul className="plain set hl-rows hl-cities">
          {list.map((c) => (
            <li key={c.did}>
              <a className="hl-city" href={`${HOME}/cities/${c.handle ?? encodeURIComponent(c.did)}`}>
                <span className="hl-sig">
                  <Sigil value={c.did} size={28} />
                </span>
                <span className="grow">{c.name}</span>
                {c.standing ? <span className="chip sm">{standingOf(words)[c.standing]}</span> : null}
                <i className="hl-go">›</i>
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function City(props: HallProps & { readonly c: HallCity }): ReactNode {
  if (props.c.closed !== undefined) return <ClosedCity {...props} closed={props.c.closed} />;
  return <OpenCity {...props} />;
}

function OpenCity({ useHall, quiet, forgetCity, leave, setSyncCity, toast, t, words, c }: HallProps & { readonly c: HallCity }): ReactNode {
  const settled = useHall((h) => h.settled);
  const syncCity = useHall((h) => h.syncCity);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const lives = c.standing === "resident" || c.standing === "coordinator" || c.standing === "curator";
  const chooseSync = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await setSyncCity(c.did);
      toast(t("Now syncing through {city}", { city: c.name }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const go = async (): Promise<void> => {
    if (!sure) {
      setSure(true);
      return;
    }
    setBusy(true);
    setErr("");
    try {
      await leave(c.did);
      setSure(false);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const again = c.lastCoordinator
    ? t("Select again to leave {name}. The city will have no coordinator.", { name: c.name })
    : t("Select again to leave {name}", { name: c.name });
  return (
    <>
      <div className="hl-cityhead">
        <span>
          <Sigil value={c.did} size={48} />
        </span>
        <b>{c.name}</b>
        {c.about ? <span className="meta">{c.about}</span> : null}
        {c.host ? (
          <a className="link" href={c.host} target="_blank" rel="noopener">
            {hostOf(c.host)} ↗
          </a>
        ) : null}
      </div>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("Dots for new activity")}</span>
          <button
            type="button"
            role="switch"
            className={`hl-switch${c.quiet ? "" : " on"}`}
            aria-checked={!c.quiet}
            aria-label={t("Dots for new activity")}
            disabled={c.shown}
            onClick={() => void quiet(c.did, !c.quiet)}
          >
            <i />
          </button>
        </li>
        <li>
          <span>{t("Data on this device")}</span>
          <a className="link" href="/settings/log">
            {settled ? t("{n, plural, one {# record} other {# records}}", { n: c.records }) : "…"} ›
          </a>
        </li>
        {lives && syncCity !== undefined ? (
          <li>
            <span>{t("Sync")}</span>
            {syncCity === c.did ? (
              <span className="meta">{t("In use")}</span>
            ) : (
              <button type="button" className="link" disabled={busy} onClick={() => void chooseSync()}>
                {t("Use for Sync")}
              </button>
            )}
          </li>
        ) : null}
      </ul>
      {lives ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="link bad" disabled={busy} onClick={() => void go()}>
              {sure ? again : t("Leave This City…")}
            </button>
          </li>
        </ul>
      ) : !c.own && !c.shown && c.standing !== "waiting" ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="link bad" onClick={() => void forgetCity(c.did)}>
              {words.os("Remove {name} from the List", { name: c.name })}
            </button>
          </li>
        </ul>
      ) : null}
      {err ? <p className="say bad">{err}</p> : null}
    </>
  );
}

function ClosedCity({
  useHall,
  setSyncCity,
  exportCity,
  removeCity,
  toast,
  t,
  words,
  c,
  closed,
}: HallProps & { readonly c: HallCity; readonly closed: number }): ReactNode {
  const settled = useHall((h) => h.settled);
  const syncCity = useHall((h) => h.syncCity);
  const cities = useHall((h) => h.cities);
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pickingSync, setPickingSync] = useState(false);
  const isActiveSync = syncCity === c.did;
  const canSwitchSync = isActiveSync && cities.some((other) => other.did !== c.did && isSyncCandidate(other));
  const standing = c.standing === "coordinator" || c.standing === "curator" ? c.standing : c.days !== undefined ? "resident" : c.standing;
  const stood = standing === undefined ? "" : standingOf(words)[standing];
  const run = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (): Promise<void> => {
    if (!sure) {
      setSure(true);
      return;
    }
    await run(() => removeCity(c.did));
    setSure(false);
  };
  return (
    <>
      <div className="hl-cityhead closed">
        <span>
          <Sigil value={c.did} size={48} />
        </span>
        <b>{c.name}</b>
        <span className="meta">{t("Closed on {date}", { date: fmt.date(closed) })}</span>
      </div>
      <ul className="plain set hl-rows">
        <li>
          <span>{t("You were here")}</span>
          <span className="meta">{c.days === undefined ? stood : t("{standing} · {n} days", { standing: stood, n: c.days })}</span>
        </li>
        <li>
          <span>{t("Data on this device")}</span>
          <a className="link" href="/settings/log">
            {settled ? t("{n, plural, one {# record} other {# records}}", { n: c.records }) : "…"} ›
          </a>
        </li>
        {canSwitchSync ? (
          <li>
            <span>{t("Sync")}</span>
            <button type="button" className="link bad" disabled={busy} onClick={() => setPickingSync(true)}>
              {t("Closed · Change")} ›
            </button>
          </li>
        ) : null}
        <li>
          <span>{t("Export This City’s Data")}</span>
          <button type="button" className="link" disabled={busy} onClick={() => void run(() => exportCity(c.did))}>
            {t("Export")} ›
          </button>
        </li>
      </ul>
      <ul className="plain set hl-rows hl-city-remove">
        <li>
          <button type="button" className="link bad" disabled={busy} onClick={() => void remove()}>
            {sure
              ? t("Select again to remove {name} from this device", { name: c.name })
              : t("Remove {name} from This Device", { name: c.name })}
          </button>
        </li>
      </ul>
      <p className="hl-note">{t("This city has closed. After you remove it, its data on this device can’t be recovered.")}</p>
      {err ? <p className="say bad">{err}</p> : null}
      {canSwitchSync ? (
        <SyncSheet
          open={pickingSync}
          onOpenChange={setPickingSync}
          syncCity={syncCity}
          cities={cities}
          setSyncCity={setSyncCity}
          words={words}
          toast={toast}
          t={t}
        />
      ) : null}
    </>
  );
}

const os = domain("os");

export const plugin = section({
  id: "cities",
  order: 1,
  label: () => os("Cities"),
  color: "#3E7B3B",
  icon: <path d="M4 20V9.5l5-3V20M9 20V4l6 3.5V20M15 20v-8.5l5 2V20M3 20h18" />,
  Pane: Cities,
  Peek({ useHall, t }) {
    const n = useHall((h) => h.cities.length);
    return n ? t("{n}", { $ctx: "city count", n }) : "";
  },
});
