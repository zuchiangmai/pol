// The words of `t`: pol-vault.

import { sentence } from "@pol/locale/said";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useState } from "react";
import type { VaultEntryDetail, VaultExportOptions, VaultImportOptions, VaultImportPreview } from "../model.ts";
import type { FolderSyncSnapshot, VaultProps, VaultTextDump } from "./nav.tsx";

type T = VaultProps["t"];

export function shortDate(at: number): string {
  if (!at || at <= 0) return "";
  const d = new Date(at);
  const nowYear = new Date().getUTCFullYear();
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return y === nowYear ? `${m}/${day}` : `${y}/${m}`;
}

function shortDidDir(didDir: string): string {
  if (didDir.length <= 24) return didDir;
  return `${didDir.slice(0, 15)}…${didDir.slice(-4)}`;
}

export function ExportSheet({
  open,
  onOpenChange,
  seals,
  mediaBytes,
  deviceBytes,
  exportCarFile,
  exportReadableFile,
  onDump,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly seals: boolean;
  readonly mediaBytes: number;
  readonly deviceBytes: number;
  readonly exportCarFile: VaultProps["exportCarFile"];
  readonly exportReadableFile: VaultProps["exportReadableFile"];
  readonly onDump: (dump: VaultTextDump) => void;
  readonly toast: VaultProps["toast"];
  readonly t: T;
}): ReactNode {
  const [includeFiles, setIncludeFiles] = useState(true);
  const [includeLocalData, setIncludeLocalData] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };

  const runCar = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const opts: VaultExportOptions = {
        scope: "mine",
        includeFiles,
        includeLocalData,
        ...(passphrase.trim() !== "" ? { passphrase: passphrase.trim() } : {}),
      };
      const out = await exportCarFile(opts);
      close();
      toast(t("Exported {name}", { name: out.name }));
    } catch (e) {
      setErr(sentence("pol-vault", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const runReadable = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const dump = await exportReadableFile("mine");
      close();
      if (dump) onDump(dump);
      else toast(t("Exported JSON"));
    } catch (e) {
      setErr(sentence("pol-vault", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("Export")}
      closeLabel={t("Close")}
      className="vault-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="vault-sheet-actions">
          <Button variant="primary" className="vault-flex-1" disabled={busy} onClick={() => void runCar()}>
            {t("Export .car")}
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void runReadable()}>
            JSON
          </Button>
        </div>
      }
    >
      <div className="vault-sheet-body">
        <div className="vault-well-list">
          <div className="vault-well-row">
            <span>
              {t("Files & Media")}（{fmt.bytes(mediaBytes)}）
            </span>
            <Switch aria-label={t("Files & Media")} checked={includeFiles} onCheckedChange={setIncludeFiles} />
          </div>
          <div className="vault-well-row">
            <span>
              {t("Data on this device only")}（{fmt.bytes(deviceBytes)}）
            </span>
            <Switch aria-label={t("Data on this device only")} checked={includeLocalData} onCheckedChange={setIncludeLocalData} />
          </div>
        </div>

        {includeLocalData ? (
          <Input
            type="password"
            aria-label={t("Passphrase")}
            value={passphrase}
            placeholder={
              seals
                ? t("Passphrase (optional; encrypted with your identity by default)")
                : t("Passphrase (protects data kept only on this device)")
            }
            onChange={(e) => setPassphrase(e.target.value)}
          />
        ) : null}
      </div>
    </Sheet>
  );
}

export function ImportSheet({
  open,
  file,
  onOpenChange,
  previewFile,
  importFile,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly file: File | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly previewFile: VaultProps["previewFile"];
  readonly importFile: VaultProps["importFile"];
  readonly toast: VaultProps["toast"];
  readonly t: T;
}): ReactNode {
  const [preview, setPreview] = useState<VaultImportPreview | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [askPassphrase, setAskPassphrase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!file) {
      setPreview(null);
      setAskPassphrase(false);
      setPassphrase("");
      setErr("");
      return;
    }
    let cancelled = false;
    setPreview(null);
    setErr("");
    void previewFile(file)
      .then((p) => {
        if (cancelled) return;
        setPreview(p);
        setAskPassphrase(p.needsPassphrase);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setErr(sentence("pol-vault", e instanceof Error ? e.message : String(e)));
      });
    return () => {
      cancelled = true;
    };
  }, [file, previewFile]);

  const close = (): void => {
    setErr("");
    setPassphrase("");
    setAskPassphrase(false);
    setPreview(null);
    onOpenChange(false);
  };

  const runImport = async (): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setErr("");
    try {
      const opts: VaultImportOptions = {
        syncToCity: true,
        ...(passphrase.trim() !== "" ? { passphrase: passphrase.trim() } : {}),
      };
      const res = await importFile(file, opts);
      if (res.needsPassphrase) {
        setAskPassphrase(true);
        const first = res.refused[0];
        setErr(
          first?.words
            ? sentence("pol-vault", first.words.s, first.words.values)
            : first?.why
              ? sentence("pol-vault", first.why)
              : t("Enter a passphrase."),
        );
        return;
      }
      const totalAdded = res.recordsKept + res.blobsKept + res.localItemsRestored;
      close();
      toast(totalAdded > 0 ? t("Imported {n} items", { n: totalAdded }) : t("Everything is already on this device"));
    } catch (e) {
      setErr(sentence("pol-vault", e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("Import")}
      closeLabel={t("Close")}
      className="vault-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="vault-sheet-actions">
          <Button variant="primary" className="vault-flex-1" disabled={busy || !file} onClick={() => void runImport()}>
            {t("Import")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("Cancel")}
          </Button>
        </div>
      }
    >
      <div className="vault-sheet-body">
        {file ? (
          <div className="vault-file-caption">
            {file.name} · {fmt.bytes(file.size)}
          </div>
        ) : null}

        {preview ? (
          <div className="vault-well-list">
            <div className="vault-well-row">
              <span>{preview.cityName ? t("Sync to {city}", { city: preview.cityName }) : t("Sync across devices")}</span>
              <b className="vault-num">{t("{n, plural, one {# item} other {# items}}", { n: preview.syncCount })}</b>
            </div>
            <div className="vault-well-row">
              <span>{t("Keep on this device only")}</span>
              <b className="vault-num">{t("{n, plural, one {# item} other {# items}}", { n: preview.localOnlyCount })}</b>
            </div>
          </div>
        ) : null}

        {askPassphrase ? (
          <Input
            type="password"
            aria-label={t("Passphrase")}
            value={passphrase}
            placeholder={t("Enter the passphrase you set when exporting")}
            onChange={(e) => setPassphrase(e.target.value)}
          />
        ) : null}
      </div>
    </Sheet>
  );
}

export function DiskSheet({
  open,
  onOpenChange,
  folder,
  sampleTypePath,
  connectFolder,
  reconnectFolder,
  syncFolderNow,
  disconnectFolder,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly folder: FolderSyncSnapshot;
  readonly sampleTypePath: string;
  readonly connectFolder: () => Promise<void>;
  readonly reconnectFolder: () => Promise<void>;
  readonly syncFolderNow: () => Promise<void>;
  readonly disconnectFolder: () => Promise<void>;
  readonly toast: VaultProps["toast"];
  readonly t: T;
}): ReactNode {
  const connected = folder.status === "active" || folder.status === "syncing" || folder.status === "needs-permission";

  const onPick = async (): Promise<void> => {
    try {
      await connectFolder();
      onOpenChange(false);
    } catch (e) {
      toast(sentence("pol-vault", e instanceof Error ? e.message : String(e)), true);
    }
  };

  const onReconnect = async (): Promise<void> => {
    try {
      await reconnectFolder();
    } catch (e) {
      toast(sentence("pol-vault", e instanceof Error ? e.message : String(e)), true);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("Copy on local disk")}
      closeLabel={t("Close")}
      className="vault-sheet"
      {...(folder.error ? { error: sentence("pol-vault", folder.error) } : {})}
      actions={
        connected ? (
          <div className="vault-sheet-actions">
            {folder.status === "needs-permission" ? (
              <Button variant="primary" className="vault-flex-1" onClick={() => void onReconnect()}>
                {t("Resume Sync")}
              </Button>
            ) : (
              <Button
                variant="primary"
                className="vault-flex-1"
                disabled={folder.status === "syncing"}
                onClick={() => void syncFolderNow()}
              >
                {t("Sync Now")}
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => {
                void disconnectFolder();
                onOpenChange(false);
              }}
            >
              {t("Stop")}
            </Button>
          </div>
        ) : (
          <div className="vault-sheet-actions">
            <Button variant="primary" className="vault-flex-1" onClick={() => void onPick()}>
              {t("Choose Disk Location")}
            </Button>
          </div>
        )
      }
    >
      <div className="vault-sheet-body">
        {connected ? (
          <pre className="vault-tree-box">{`${shortDidDir(folder.didDir)}/
├─ did.json
├─ ${sampleTypePath}/*.json
├─ blobs/*
└─ .zu/`}</pre>
        ) : (
          <p className="vault-sheet-hint">{t("Creates a separate folder for your DID in the chosen location and keeps it in sync.")}</p>
        )}
      </div>
    </Sheet>
  );
}

export function InspectSheet({
  open,
  detail,
  onOpenChange,
  copyText,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly detail: VaultEntryDetail | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly copyText: (text: string) => Promise<boolean>;
  readonly toast: VaultProps["toast"];
  readonly t: T;
}): ReactNode {
  const [showRaw, setShowRaw] = useState(false);
  const hasRows = (detail?.rows.length ?? 0) > 0;
  const datePart = detail && detail.at > 0 ? `${shortDate(detail.at)} · ` : "";
  const description = detail && detail.bytes > 0 ? `${datePart}${fmt.bytes(detail.bytes)}` : undefined;

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setShowRaw(false);
        onOpenChange(next);
      }}
      title={detail?.title || t("Details")}
      {...(description ? { description } : {})}
      closeLabel={t("Close")}
      className="vault-sheet vault-sheet-wide"
    >
      {detail ? (
        <div className="vault-sheet-body">
          {hasRows && !showRaw ? (
            <div className="vault-well-list">
              {detail.rows.map((row) => (
                <div key={row.label} className="vault-kv-row">
                  <span className="vault-kv-key">{row.label}</span>
                  <span className="vault-kv-val">{row.value}</span>
                </div>
              ))}
            </div>
          ) : (
            <pre className="vault-code-box">{detail.json}</pre>
          )}

          <div className="vault-inspect-foot">
            <span className="vault-ref-mono">
              {detail.ref.length > 26 ? `${detail.ref.slice(0, 18)}…${detail.ref.slice(-4)}` : detail.ref}
            </span>
            <div className="vault-inspect-btns">
              {hasRows ? (
                <Button variant="ghost" onClick={() => setShowRaw((v) => !v)}>
                  {showRaw ? t("Content") : "JSON"}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                onClick={() =>
                  void copyText(detail.json).then((ok) => {
                    toast(ok ? t("Copied") : t("Couldn’t copy."), !ok);
                  })
                }
              >
                {t("Copy")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
