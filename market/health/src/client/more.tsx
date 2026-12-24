import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import {
  ArrowUpDown,
  BookOpen,
  ChartColumn,
  DatabaseBackup,
  FileSpreadsheet,
  HeartPulse,
  History,
  Info,
  Moon,
  QrCode,
  Scale,
  ShieldCheck,
  SmartphoneNfc,
} from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AiRow } from "./ai/ai-row.tsx";
import { useBoardOrder } from "./board/board.tsx";
import { countOn } from "./count.ts";
import type { Deps } from "./deps.ts";
import { scanDevice } from "./devices/self-device.tsx";
import { tallyOf } from "./export/backup-reminder.ts";
import { backupName, makeBackup, passwordProblem, restoreBackup } from "./export/export-flow.ts";
import { LinkRecordsRow } from "./link/link-records.tsx";
import { RowButton, TopBar, useSheetHost } from "./parts.tsx";
import { AboutRow } from "./personal.tsx";
import { RoomRow } from "./room/room-self.tsx";
import { AppleRow } from "./sources/apple-import.tsx";
import { CloudRow, ouraCloud, polarCloud, wahooCloud, withingsCloud } from "./sources/cloud.tsx";
import { WhoopRow } from "./sources/whoop.tsx";
import { SyncRow } from "./sync-page.tsx";
import { VERSION } from "./version.ts";
import { WIPE_WORDS, wipeConfirmed } from "./wipe.ts";

const t = domain("health");

const backupFail = (code: string): string => {
  switch (code) {
    case "auth":
      return t("The password is incorrect, or the file is damaged.");
    case "merge":
      return t("Couldn’t merge. Your data wasn’t changed.");
    default:
      return t("This file isn’t recognized.");
  }
};

type Form = null | "export" | "import" | "wipe";
const FLASH_MS = 3_000;
function BackupRow({
  deps,
  changed,
  dbReady = true,
  ask = 0,
  asked,
  flash = 0,
  flashed,
}: {
  deps: Deps;
  changed: () => void;
  dbReady?: boolean;
  ask?: number;
  asked?: (() => void) | undefined;
  flash?: number;
  flashed?: (() => void) | undefined;
}) {
  const host = useSheetHost();
  const [open, setOpen] = useState(false);
  const [lit, setLit] = useState(false);
  const spot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!flash) return;
    setLit(true);
    spot.current?.scrollIntoView({ block: "center" });
    const row = spot.current?.firstElementChild;
    if (row instanceof HTMLElement) row.focus({ preventScroll: true });
    flashed?.();
  }, [flash, flashed]);
  useEffect(() => {
    if (!lit) return;
    const off = setTimeout(() => setLit(false), FLASH_MS);
    return () => clearTimeout(off);
  }, [lit]);
  const [form, setForm] = useState<Form>(null);
  useEffect(() => {
    if (!ask) return;
    setOpen(true);
    setForm("wipe");
    asked?.();
  }, [ask, asked]);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [since, setSince] = useState<number | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (since === null) return;
    const id = setInterval(() => setTick(deps.now()), 1000);
    const release = deps.keepOpen();
    return () => {
      clearInterval(id);
      release();
    };
  }, [since, deps]);
  const working = since !== null && (form === "export" || form === "import");
  const elapsed = since === null ? 0 : Math.max(0, Math.floor((Math.max(tick, since) - since) / 1000));
  const [typed, setTyped] = useState("");
  const [tried, setTried] = useState(false);
  const pick = useRef<HTMLInputElement>(null);

  const close = () => {
    setForm(null);
    setPw("");
    setPw2("");
    setFile(null);
    setTyped("");
    setTried(false);
  };
  const problem = form === "export" ? passwordProblem(pw, pw2) : null;

  const doExport = async () => {
    setTried(true);
    if (problem || busy) return;
    setBusy(true);
    setSince(deps.now());
    setMsg(null);
    try {
      const kept = await deps.db.rpc.sources().then(tallyOf, () => null);
      const { blob, left } = await makeBackup(deps.db, pw, deps.now());
      deps.save(backupName(deps.now()), blob);
      const at = deps.now();
      void (kept ? Promise.resolve(kept) : deps.db.rpc.sources().then(tallyOf))
        .then((tally) => deps.backups.backedUp(at, tally))
        .catch(() => {});
      close();
      const done = t("Exported. Keep the file and password safe.");
      setMsg({
        bad: false,
        text: left
          ? `${done} ${t("{n, number} imported library files were too big to fit in the backup. Keep the original files.", { n: left })}`
          : done,
      });
    } catch {
      setMsg({ bad: true, text: t("Couldn’t export the backup. Try again, and reload the page if it keeps failing.") });
    }
    setSince(null);
    setBusy(false);
  };
  const doImport = async () => {
    setTried(true);
    if (!file || !pw || busy) return;
    setBusy(true);
    setSince(deps.now());
    setMsg(null);
    const before = await deps.db.rpc.sources().then(tallyOf, () => null);
    const r = await restoreBackup(deps.db, file, pw).catch(() => ({ ok: false as const, code: "merge" }));
    setSince(null);
    setBusy(false);
    if (!r.ok) return setMsg({ bad: true, text: backupFail(r.code) });
    if (before?.records === 0)
      void Promise.all([deps.backups.read(), deps.db.rpc.sources()])
        .then(([note, list]) => (note.at === null ? deps.backups.backedUp(deps.now(), tallyOf(list)) : undefined))
        .catch(() => {});
    close();
    changed();
    void deps.library.sync();
    const done = t("Imported. Added {n, number} new batches.", { n: r.report.addedImports });
    const skipped = r.report.skippedMetrics.length;
    const lines = [
      skipped ? t("{n, number} metrics use a different unit on this device. Their data wasn’t imported.", { n: skipped }) : "",
      r.lib.added ? t("Restored {n, number} library files.", { n: r.lib.added }) : "",
      r.lib.failed ? t("{n, number} library files couldn’t be restored.", { n: r.lib.failed }) : "",
    ].filter(Boolean);
    setMsg({ bad: false, text: [done, ...lines].join(" ") });
  };
  const confirmed = wipeConfirmed(typed);
  const doWipe = async () => {
    if (!confirmed || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await deps.wipe();
    if (r.ok) {
      setMsg({ bad: false, text: t("Cleared. Reloading…") });
      deps.reload();
      return;
    }
    setBusy(false);
    setMsg({
      bad: true,
      text:
        r.code === "busy"
          ? t("PhysiMind is still in use in another tab. Close the other tabs and try again.")
          : t("Couldn’t clear the data. Reload the page and try again."),
    });
    void deps.db.open();
  };
  const chosen = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (!f) return;
    setFile(f);
    setForm("import");
    setPw("");
    setMsg(null);
  };
  const shut = (o: boolean) => {
    if (!o && busy) return;
    setOpen(o);
    if (!o) {
      close();
      setMsg(null);
    }
  };

  return (
    <>
      <div ref={spot} className="h-flash" data-on={lit ? "" : undefined}>
        <RowButton
          icon={<DatabaseBackup />}
          label={t("Backup and Switching Devices")}
          onClick={() => {
            setLit(false);
            setOpen(true);
          }}
        />
      </div>
      <Sheet
        open={open}
        onOpenChange={shut}
        dismissOutside={!busy}
        closable={!busy}
        title={t("Backup and Switching Devices")}
        closeLabel={t("Close")}
        container={host}
        actions={
          working ? null : form === "export" ? (
            <>
              <Button variant="primary" disabled={busy || !dbReady} onClick={() => void doExport()}>
                {t("Export")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("Cancel")}
              </Button>
            </>
          ) : form === "import" && file ? (
            <>
              <Button variant="primary" disabled={busy || !dbReady} onClick={() => void doImport()}>
                {t("Import")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("Cancel")}
              </Button>
            </>
          ) : form === "wipe" ? (
            <>
              <Button variant="danger" disabled={!confirmed || busy} onClick={() => void doWipe()}>
                {t("Clear Data")}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={close}>
                {t("Cancel")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" disabled={!dbReady} onClick={() => setForm("export")}>
                {t("Export Backup")}
              </Button>
              <Button disabled={!dbReady} onClick={() => pick.current?.click()}>
                {t("Import Backup")}
              </Button>
              <Button
                variant="danger"
                className="h-wipe-open"
                onClick={() => {
                  setForm("wipe");
                  setMsg(null);
                }}
              >
                {t("Clear Data")}
              </Button>
            </>
          )
        }
      >
        <p className="h-help">{t("Moves data between devices. Importing merges it with existing data automatically.", { $key: true })}</p>
        {dbReady || form === "wipe" ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
        <input ref={pick} type="file" hidden onChange={chosen} aria-label={t("Choose Backup File")} />
        {working ? (
          <div className="h-notice h-wait" role="status">
            <span className="h-spin" aria-hidden="true" />
            <p className="h-notice-t">{form === "export" ? t("Exporting the backup…") : t("Importing the backup…")}</p>
            <p className="h-note">
              {form === "export"
                ? t("This can take a minute. Keep this page open and don’t reload it, or the export stops.")
                : t("This can take a minute. Keep this page open and don’t reload it, or the import stops.")}
            </p>
            <p className="h-m">{t("{n, number} s so far", { n: elapsed })}</p>
          </div>
        ) : null}
        {form === "export" && !working ? (
          <div className="h-form-in">
            <Input
              label={t("Password")}
              type="password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoComplete="new-password"
              error={problem === "short" && (tried || pw) ? t("Use at least 8 characters.") : undefined}
            />
            <Input
              label={t("Confirm password")}
              type="password"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              autoComplete="new-password"
              error={problem === "mismatch" && (tried || pw2) ? t("The passwords don’t match.") : undefined}
            />
            <p className="h-help">{t("If you forget the password, the backup can’t be restored.", { $key: true })}</p>
          </div>
        ) : null}
        {form === "import" && file && !working ? (
          <div className="h-form-in">
            <p className="h-m">{file.name}</p>
            <Input
              label={t("Password")}
              type="password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              autoComplete="current-password"
              error={tried && !pw ? t("Enter the backup’s password.") : undefined}
            />
          </div>
        ) : null}
        {form === "wipe" ? (
          <div className="h-form-in">
            <p className="h-warn" data-tone="bad">
              {t(
                "This deletes all health data on this device: every record, your PhysiMind account and identity code, connections to other devices, and settings. This can’t be undone.",
              )}
            </p>
            <p className="h-help">
              {t("To keep your data, export a backup first. Data on your other devices isn’t affected. To sync again, connect them again.")}
            </p>
            <Input
              label={t("Type “{words}” to confirm.", { words: WIPE_WORDS })}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              disabled={busy}
            />
          </div>
        ) : null}
        {msg ? (
          <p className={msg.bad ? "h-warn" : "h-ok"} role="status">
            {msg.text}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}

function CountRow({ deps }: { deps: Deps }) {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const gpc = typeof navigator !== "undefined" && (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
    void deps.count.state().then((s) => live && setOn(countOn(s, gpc)));
    return () => {
      live = false;
    };
  }, [deps]);
  return (
    <RowButton
      icon={<ChartColumn />}
      label={t("Anonymous Usage Count")}
      value={on === null ? "" : on ? t("On") : t("Off")}
      onClick={() => deps.shell.go("health/stats")}
    />
  );
}

export function More({
  deps,
  changed,
  stamp,
  notice,
  dbReady = true,
  wipeAsk = 0,
  onWipeAsked,
  flash = 0,
  onFlashed,
}: {
  deps: Deps;
  changed: () => void;
  stamp?: number;
  notice?: ReactNode;
  dbReady?: boolean;
  wipeAsk?: number;
  onWipeAsked?: () => void;
  flash?: number;
  onFlashed?: () => void;
}) {
  const oura = useMemo(() => ouraCloud(deps), [deps]);
  const withings = useMemo(() => withingsCloud(deps), [deps]);
  const polar = useMemo(() => polarCloud(deps), [deps]);
  const wahoo = useMemo(() => wahooCloud(deps), [deps]);
  const [past, setPast] = useState(0);
  const [last, setLast] = useState<Record<string, number | null> | null>(null);
  useEffect(() => {
    if (!dbReady) return;
    let live = true;
    void stamp;
    deps.db.rpc.sources().then(
      (list) => live && setLast(Object.fromEntries(list.map((s) => [s.connector, s.last]))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [deps, dbReady, stamp]);

  useEffect(() => {
    let live = true;
    void deps.keys.registeredPk().then(async (pk) => {
      if (pk && live) setPast(await deps.keys.drops(pk));
    });
    return () => {
      live = false;
    };
  }, [deps]);

  const [order, swap] = useBoardOrder(deps, stamp, dbReady);

  return (
    <div className="h-page h-more">
      <TopBar title={t("More")} />
      {notice}

      <ul className="h-rows" aria-label={t("Personal Details")}>
        <li>
          <AboutRow deps={deps} />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-ai">
        {t("Health Assistant")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-ai">
        <li>
          <AiRow deps={deps} dbReady={dbReady} />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-cards">
        {t("Dashboard Cards")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-cards">
        {order.map((k) => (
          <li key={k}>
            {k === "sleep" ? (
              <RowButton icon={<Moon />} label={t("Sleep")} onClick={() => deps.shell.go("health/sleep")} />
            ) : (
              <RowButton icon={<HeartPulse />} label={t("Cardiovascular risk")} onClick={() => deps.shell.go("health/cvd")} />
            )}
          </li>
        ))}
      </ul>
      <Button variant="ghost" className="h-swap" disabled={!dbReady} onClick={swap}>
        <ArrowUpDown aria-hidden="true" /> {t("Swap Order")}
      </Button>

      <h2 className="h-sect" id="h-more-src">
        {t("Data Sources")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-src">
        <li>
          <RowButton
            icon={<History />}
            label={t("Manage Data")}
            value={t("View and Delete")}
            onClick={() => deps.shell.go("health/sources")}
          />
        </li>
        <RoomRow deps={deps} ready={dbReady} />
        <li>
          <AppleRow deps={deps} changed={changed} dbReady={dbReady} last={last ? (last.apple_health ?? null) : undefined} />
        </li>
        <li>
          <WhoopRow deps={deps} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <CloudRow deps={deps} cloud={oura} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <CloudRow deps={deps} cloud={withings} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <CloudRow deps={deps} cloud={polar} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <CloudRow deps={deps} cloud={wahoo} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <RowButton
            icon={<QrCode />}
            label={t("Testing room")}
            value={t("Scan Device Code", { $ctx: "row action" })}
            onClick={() => scanDevice(deps)}
          />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-out">
        {t("Backup and Export")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-out">
        <li>
          <BackupRow deps={deps} changed={changed} dbReady={dbReady} ask={wipeAsk} asked={onWipeAsked} flash={flash} flashed={onFlashed} />
        </li>
        <li>
          <RowButton icon={<FileSpreadsheet />} label={t("Export Spreadsheet")} value="CSV" onClick={() => deps.shell.go("health/share")} />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-link">
        {t("Other Devices")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-link">
        <li>
          <SyncRow deps={deps} />
        </li>
        <li>
          <LinkRecordsRow deps={deps} />
        </li>
        <li>
          <RowButton icon={<SmartphoneNfc />} label={t("Connect Another Device")} onClick={() => deps.shell.go("health/link")} />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-priv">
        {t("Privacy and Statistics")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-priv">
        <li>
          <CountRow deps={deps} />
        </li>
      </ul>

      <h2 className="h-sect" id="h-more-about">
        {t("About")}
      </h2>
      <ul className="h-rows" aria-labelledby="h-more-about">
        <li>
          <RowButton icon={<ShieldCheck />} label={t("Privacy")} onClick={() => deps.shell.go("health/privacy")} />
        </li>
        <li>
          <RowButton icon={<BookOpen />} label={t("References")} onClick={() => deps.shell.go("health/references")} />
        </li>
        <li>
          <RowButton icon={<Scale />} label={t("Open Source Licenses")} onClick={() => deps.shell.go("health/licenses")} />
        </li>
        <li>
          <div className="h-rowbtn h-rowstatic">
            <span className="h-rowbtn-i" aria-hidden="true">
              <Info />
            </span>
            <span className="h-rowbtn-l">{t("Version")}</span>
            <span className="h-rowbtn-v">{VERSION}</span>
          </div>
        </li>
      </ul>

      {past > 0 ? <p className="h-note">{t("Couldn’t verify {n, number} results, so they were discarded.", { n: past })}</p> : null}
      <p className="h-note">{t("The browser may clear data on this device. Add Health to your Home Screen and back up regularly.")}</p>
    </div>
  );
}
