import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { Wifi } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import type { Deps } from "./deps.ts";
import type { PeerRow } from "./lib/health/sync/lan.ts";
import { peerKind } from "./lib/health/sync/names.ts";
import { Failed, RowButton, TopBar, useLive, Waiting } from "./parts.tsx";

const t = domain("health");

function useSyncState(deps: Deps) {
  const [st, setSt] = useState<{ enabled: boolean; paused: boolean } | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    const s = await deps.sync.state().catch(() => null);
    setFailed(!s);
    setSt(s ? { enabled: s.enabled, paused: s.paused } : null);
  }, [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return { st, failed, load };
}

export function SyncRow({ deps }: { deps: Deps }) {
  const live = useLive().useLan((x) => x);
  const up = live.peers.filter((p) => p.state === "up_to_date").length;
  const value =
    live.idle === "off"
      ? t("Off")
      : live.idle === "paused"
        ? t("Paused")
        : live.peers.length
          ? `${fmt.number(up)}/${fmt.number(live.peers.length)}`
          : null;
  return <RowButton icon={<Wifi />} label={t("Local Network Sync")} value={value} onClick={() => deps.shell.go("health/sync")} />;
}

function shownName(name: string): string {
  const k = peerKind(name);
  if (k.kind === "desktop") return t("Health for {os}", { os: k.os });
  if (k.kind === "web") return k.browser ? t("Health for Web · {browser}", { browser: k.browser }) : t("Health for Web");
  return k.name || t("Another device");
}

function stateText(p: PeerRow): string {
  switch (p.state) {
    case "connecting":
      return t("Connecting…");
    case "syncing":
      return p.wanted ? t("Syncing {done} of {all}…", { done: fmt.number(p.received ?? 0), all: fmt.number(p.wanted) }) : t("Syncing…");
    case "up_to_date":
      return t("Up to date");
    case "partly":
      return p.skipped
        ? t("Partly synced: {n, plural, one {# item} other {# items}} couldn’t be merged yet", { n: p.skipped })
        : t("Partly synced");
    case "asking":
      return t("Waiting for your confirmation");
    case "cant_connect":
      return t("Can’t connect");
    case "ended":
      return p.code === "paused"
        ? t("Paused")
        : p.code === "declined"
          ? t("Not synced")
          : t("Sync stopped. It will try again automatically.");
  }
}

function Peer({ deps, p, answered }: { deps: Deps; p: PeerRow; answered: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean) => {
    setBusy(true);
    void deps.lan
      .answer(p.device, allow)
      .catch(() => {})
      .then(answered)
      .finally(() => setBusy(false));
  };
  const q = p.state === "asking" ? p.asking : undefined;
  return (
    <div className="h-sync-peer">
      <p className="h-sync-name">{shownName(p.name)}</p>
      <p className="h-m">
        <span>{stateText(p)}</span>
        {p.last_synced ? <span>{t("Last synced {when}", { when: fmt.dateTime(p.last_synced) })}</span> : null}
      </p>
      {q?.ask === "join" ? (
        <div className="h-sync-ask">
          <p>
            {t(
              "First sync with this device: the data on both devices will be combined. After that, they sync automatically whenever they’re on the same network.",
            )}
          </p>
          <div className="h-actions">
            <Button disabled={busy} onClick={() => answer(true)}>
              {t("Sync")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => answer(false)}>
              {t("Not This Time")}
            </Button>
          </div>
        </div>
      ) : null}
      {q?.ask === "erase" ? (
        <div className="h-sync-ask">
          <p>
            {t(
              "The other device deleted {imports, plural, one {# import} other {# imports}}, {rows, plural, one {# record} other {# records}} in all. Syncing deletes them on this device too.",
              { imports: q.imports, rows: q.rows },
            )}
          </p>
          <div className="h-actions">
            <Button disabled={busy} onClick={() => answer(true)}>
              {t("Delete Here Too")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => answer(false)}>
              {t("Don’t Sync for Now")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function idleText(why: string | undefined): string | undefined {
  if (why === "no_account")
    return t("This device doesn’t have a PhysiMind identity yet. To sync, connect your earlier device in More → Connect Another Device.");
  if (why === "not_linked") return t("No other device is connected yet.");
  if (why === "other_tab") return t("Another tab is syncing");
  if (why === "failed") return t("Couldn’t start syncing.");
  if (why === "locked") return t("Available once the database on this device is open.");
  return undefined;
}

export function SyncPage({ deps, back }: { deps: Deps; back: () => void }) {
  const live = useLive().useLan((x) => x);
  const { st, failed, load } = useSyncState(deps);
  const id = useId();
  const set = async (fn: (s: { enabled: boolean; paused: boolean }) => void) => {
    try {
      await deps.sync.update(fn);
    } catch {
      deps.shell.toast(t("Couldn’t save. Try again."), true);
    }
    await load();
    deps.lan.refresh();
  };
  const idle = idleText(live.idle);
  return (
    <div className="h-page h-sync">
      <TopBar title={t("Local Network Sync")} back="page" onBack={back} />
      <div className="h-sync-on">
        <label htmlFor={id}>{t("Sync on this network")}</label>
        <Switch
          id={id}
          checked={st?.enabled ?? true}
          disabled={!st}
          onCheckedChange={(on) =>
            void set((s) => {
              s.enabled = on;
            })
          }
        />
      </div>
      {failed ? <Failed title={t("Can’t read the data.")} retry={() => void load()} /> : null}
      {st?.paused ? (
        <div className="h-sync-ask">
          <p>{t("Sync is paused. Last time, another device deleted a lot of data, and you chose not to sync for now.")}</p>
          <Button
            onClick={() =>
              void set((s) => {
                s.paused = false;
              })
            }
          >
            {t("Resume Syncing")}
          </Button>
        </div>
      ) : null}
      {live.idle === "failed" ? (
        <Failed title={idle ?? ""} retry={() => deps.lan.refresh()} />
      ) : idle ? (
        <p className="h-note">{idle}</p>
      ) : null}
      {live.idle === "not_linked" ? (
        <Button variant="secondary" onClick={() => deps.shell.go("health/link")}>
          {t("Connect Another Device")}
        </Button>
      ) : null}
      {live.clock_off ? (
        <p className="h-note" data-tone="warn">
          {t("This device’s clock is more than 2 minutes off from your other devices, so sync can’t connect. Set the correct time.")}
        </p>
      ) : null}
      {st?.enabled && !st.paused ? (
        <ul className="h-rows" aria-label={t("Other Devices")} aria-live="polite">
          {live.peers.map((p) => (
            <li key={p.device}>
              <Peer deps={deps} p={p} answered={load} />
            </li>
          ))}
        </ul>
      ) : null}
      {st?.enabled && !st.paused && !live.peers.length && !idle && live.idle !== "starting" ? (
        <Waiting title={t("Looking for your other devices on this network…")} soon />
      ) : null}
      <p className="h-note">{t("Connected devices sync automatically when PhysiMind is open on the same local network.")}</p>
    </div>
  );
}
