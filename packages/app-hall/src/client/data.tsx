import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import { isSyncCandidate } from "../model.ts";
import { type HallProps, type T, tHall } from "./kit.ts";
import { section } from "./section.tsx";
import { SyncSheet } from "./sync-sheet.tsx";

export function Data({ useHall, useKept, readSpace, recover, setSyncCity, keep, named, words, toast, t }: HallProps): ReactNode {
  const d = useHall((h) => h.data);
  const signed = useHall((h) => h.signed);
  const city = useHall((h) => h.city);
  const host = useHall((h) => h.host);
  const syncCity = useHall((h) => h.syncCity);
  const cities = useHall((h) => h.cities);
  const space = useHall((h) => h.space);
  const files = useHall((h) => h.files);
  const known = useHall((h) => h.settled);
  const kept = useKept((k) => k);
  const [asking, setAsking] = useState(false);
  const [pickingSync, setPickingSync] = useState(false);
  useEffect(() => {
    void readSpace();
  }, [readSpace]);
  const onKeep = async (): Promise<void> => {
    try {
      if (!(await keep())) toast(t("The browser didn’t allow this, so it may clear this data when space runs low."), true);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  const spaceLine = (used: string, quota: string): ReactNode => {
    const line = t("{used} of {quota} used", { used, quota });
    const at = line.indexOf(used);
    if (at < 0) return <span className="meta">{line}</span>;
    return (
      <>
        <span className="meta">{line.slice(0, at)}</span>
        <b>{used}</b>
        <span className="meta">{line.slice(at + used.length)}</span>
      </>
    );
  };
  const counts = new Map<string, number>();
  const recent = signed.map((record) => {
    const group = `${record.type}:${record.at}`;
    const occurrence = (counts.get(group) ?? 0) + 1;
    counts.set(group, occurrence);
    return { record, key: `${group}:${occurrence}` };
  });
  const share = space && space.quota > 0 ? Math.min(100, (space.used / space.quota) * 100) : 0;
  const waiting = [
    d.pending ? t("{n} not sent", { n: d.pending }) : "",
    files?.pending ? t("{n} files not sent", { n: files.pending }) : "",
    d.refused ? t("{n} rejected", { n: d.refused }) : "",
  ].filter(Boolean);
  const sync = waiting.length ? waiting.join(" · ") : t("Up to date");
  const candidates = cities.filter(isSyncCandidate);
  const anchorEntry = syncCity ? cities.find((c) => c.did === syncCity) : undefined;
  const anchorClosed = anchorEntry?.closed !== undefined;
  const canSwitchSync =
    syncCity !== undefined && (anchorClosed ? candidates.length > 0 : syncCity === "" ? candidates.length > 0 : candidates.length > 1);
  const syncSummary = !known
    ? "…"
    : syncCity === ""
      ? t("On this device · Not in any city")
      : anchorClosed && anchorEntry
        ? t("{city} (Closed)", { city: anchorEntry.name })
        : anchorEntry
          ? `${anchorEntry.name} · ${sync}`
          : sync;
  return (
    <>
      {space ? (
        <>
          <div className="hl-space">
            <p>{spaceLine(fmt.bytes(space.used), fmt.bytes(space.quota))}</p>
            <span className="hl-meter" role="img" aria-label={`${Math.round(share)}%`}>
              <i style={{ width: `${share}%` }} />
            </span>
          </div>
          <p className="hl-foot">{t("{city} gives each resident {quota}.", { city, quota: fmt.bytes(space.quota) })}</p>
        </>
      ) : null}
      <ul className="plain set hl-rows">
        <li>
          <span>{words["pol-hall"]("Vault")}</span>
          <a className="link" href="/settings/vault">
            {words["pol-hall"]("Open Vault")} ›
          </a>
        </li>
        <li>
          <span>{t("Records")}</span>
          <a className="link" href="/settings/log">
            {known ? t("{n, plural, one {# record} other {# records}}", { n: d.records }) : "…"} ›
          </a>
        </li>
        <li>
          <span>{t("Sync")}</span>
          {canSwitchSync ? (
            <span className="links">
              <span className={`meta${d.refused || anchorClosed ? " bad" : ""}`}>{syncSummary}</span>
              <button type="button" className="link" onClick={() => setPickingSync(true)}>
                {t("Change")} ›
              </button>
            </span>
          ) : (
            <span className={`meta${d.refused || anchorClosed ? " bad" : ""}`}>{syncSummary}</span>
          )}
        </li>
        <li>
          <span>{t("Recover from the City’s Server")}</span>
          <button type="button" className="link" onClick={() => setAsking(true)}>
            {t("Recover")} ›
          </button>
        </li>
        <li>
          <span>{t("Stop the browser from clearing data")}</span>
          <button
            type="button"
            role="switch"
            className={`hl-switch${kept?.persisted ? " on" : ""}`}
            aria-checked={!!kept?.persisted}
            aria-label={t("Stop the browser from clearing data")}
            disabled={!kept || kept.persisted === true || !kept.can}
            onClick={() => void onKeep()}
          >
            <i />
          </button>
        </li>
      </ul>
      {recent.length ? (
        <>
          <h3 className="hl-sub">{t("Recently Signed")}</h3>
          <ul className="plain set hl-rows">
            {recent.map(({ record, key }) => (
              <li key={key}>
                <span>{named(record)}</span>
                <span className="meta">{fmt.date(record.at)}</span>
              </li>
            ))}
            <li>
              <a className="link" href="/settings/log">
                {t("All Signed Records…")}
              </a>
            </li>
          </ul>
        </>
      ) : null}
      <Recover open={asking} onOpenChange={setAsking} host={host} recover={recover} toast={toast} t={t} />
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
    </>
  );
}

function Recover({
  open,
  onOpenChange,
  host,
  recover,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly host: string;
  readonly recover: HallProps["recover"];
  readonly toast: HallProps["toast"];
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };
  const go = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const r = await recover();
      close();
      const n = r.after - r.before;
      toast(n > 0 ? t("Recovered {n} records", { n }) : t("This device already has every record from this server."));
    } catch (e) {
      setErr((e instanceof Error && e.message) || t("Couldn’t recover. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(on) => (on ? onOpenChange(true) : close())}
      title={t("Recover from the City’s Server")}
      closeLabel={t("Cancel")}
      closable={false}
      {...(err ? { error: err } : {})}
      actions={
        <div className="hl-sheet-acts">
          <Button variant="primary" data-yes disabled={busy} onClick={() => void go()}>
            {t("Recover")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("Cancel")}
          </Button>
        </div>
      }
    >
      <p className="hl-sheet-meta">{t("Your records will be fetched from this server.")}</p>
      <p className="hl-sheet-mono">{host}</p>
      <p className="hl-sheet-meta">
        {t(
          "Check again with this city’s server: get the records this device is missing, and send the records written here that the server doesn’t have yet. Nothing on this device is deleted.",
        )}
      </p>
    </Sheet>
  );
}

export const plugin = section({
  id: "data",
  order: 4,
  label: () => tHall("Data"),
  color: "#2E6FA6",
  icon: (
    <>
      <path d="M5 6.5c0-1.4 3.1-2.5 7-2.5s7 1.1 7 2.5-3.1 2.5-7 2.5-7-1.1-7-2.5Z" />
      <path d="M5 6.5v11c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5v-11M5 12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5" />
    </>
  ),
  Pane: Data,
  Peek({ useHall, t }) {
    const n = useHall((h) => (h.settled ? h.data.records : undefined));
    return n === undefined ? "" : t("{n, plural, one {# record} other {# records}}", { n });
  },
});
