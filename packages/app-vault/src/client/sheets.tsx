// The words of `t`: pol-vault.
// Minimalist sheets for @pol/app-vault: Export, Import (with pre-flight sync vs local-only preview),
// DID-rooted Disk Mirror, and Item Detail reader.

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useState } from "react";
import type { VaultEntryDetail, VaultExportOptions, VaultImportOptions, VaultImportPreview } from "../model.ts";
import type { FolderSyncSnapshot, VaultProps, VaultTextDump } from "./face.ts";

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
      toast(t("已导出 {name}", { name: out.name }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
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
      else toast(t("已导出 JSON"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("导出")}
      closeLabel={t("关闭")}
      className="vault-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="vault-sheet-actions">
          <Button variant="primary" className="vault-flex-1" disabled={busy} onClick={() => void runCar()}>
            {t("导出 .car")}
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
              {t("照片与音频")}（{fmt.bytes(mediaBytes)}）
            </span>
            <Switch aria-label={t("照片与音频")} checked={includeFiles} onCheckedChange={setIncludeFiles} />
          </div>
          <div className="vault-well-row">
            <span>
              {t("仅此设备的数据")}（{fmt.bytes(deviceBytes)}）
            </span>
            <Switch aria-label={t("仅此设备的数据")} checked={includeLocalData} onCheckedChange={setIncludeLocalData} />
          </div>
        </div>

        {includeLocalData ? (
          <Input
            type="password"
            aria-label={t("口令")}
            value={passphrase}
            placeholder={seals ? t("口令（可选，默认用当前身份加密）") : t("口令（保护仅此设备的数据）")}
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
        setErr(e instanceof Error ? e.message : String(e));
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
        setErr(res.refused[0]?.why ?? t("请输入口令"));
        return;
      }
      const totalAdded = res.recordsKept + res.blobsKept + res.localItemsRestored;
      close();
      toast(totalAdded > 0 ? t("已导入 {n} 项", { n: totalAdded }) : t("所有内容均已在此设备上"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={t("导入")}
      closeLabel={t("关闭")}
      className="vault-sheet"
      {...(err ? { error: err } : {})}
      actions={
        <div className="vault-sheet-actions">
          <Button variant="primary" className="vault-flex-1" disabled={busy || !file} onClick={() => void runImport()}>
            {t("导入")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("取消")}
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
              <span>{preview.cityName ? t("同步到{city}", { city: preview.cityName }) : t("跨设备同步")}</span>
              <b className="vault-num">{t("{n} 项", { n: preview.syncCount })}</b>
            </div>
            <div className="vault-well-row">
              <span>{t("仅存此设备")}</span>
              <b className="vault-num">{t("{n} 项", { n: preview.localOnlyCount })}</b>
            </div>
          </div>
        ) : null}

        {askPassphrase ? (
          <Input
            type="password"
            aria-label={t("口令")}
            value={passphrase}
            placeholder={t("输入导出时设置的口令")}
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
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };

  const onReconnect = async (): Promise<void> => {
    try {
      await reconnectFolder();
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("本机磁盘镜像")}
      closeLabel={t("关闭")}
      className="vault-sheet"
      {...(folder.error ? { error: folder.error } : {})}
      actions={
        connected ? (
          <div className="vault-sheet-actions">
            {folder.status === "needs-permission" ? (
              <Button variant="primary" className="vault-flex-1" onClick={() => void onReconnect()}>
                {t("恢复同步")}
              </Button>
            ) : (
              <Button
                variant="primary"
                className="vault-flex-1"
                disabled={folder.status === "syncing"}
                onClick={() => void syncFolderNow()}
              >
                {t("立即同步")}
              </Button>
            )}
            <Button
              variant="secondary"
              onClick={() => {
                void disconnectFolder();
                onOpenChange(false);
              }}
            >
              {t("停止")}
            </Button>
          </div>
        ) : (
          <div className="vault-sheet-actions">
            <Button variant="primary" className="vault-flex-1" onClick={() => void onPick()}>
              {t("选择磁盘位置")}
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
          <p className="vault-sheet-hint">{t("在所选磁盘位置下按你的 DID 建立独立目录并实时同步。")}</p>
        )}
      </div>
    </Sheet>
  );
}

export function InspectSheet({
  open,
  detail,
  onOpenChange,
  onSendToPublish,
  copyText,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly detail: VaultEntryDetail | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSendToPublish?: (entryId: string) => void;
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
      title={detail?.title || t("详情")}
      {...(description ? { description } : {})}
      closeLabel={t("关闭")}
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
              {onSendToPublish && detail.id !== "dump" ? (
                <Button variant="secondary" onClick={() => onSendToPublish(detail.id)}>
                  {t("送往发布台")}
                </Button>
              ) : null}
              {hasRows ? (
                <Button variant="ghost" onClick={() => setShowRaw((v) => !v)}>
                  {showRaw ? t("内容") : "JSON"}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                onClick={() =>
                  void copyText(detail.json).then((ok) => {
                    toast(ok ? t("已复制") : t("复制失败"), !ok);
                  })
                }
              >
                {t("复制")}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
