// The words of `t`: pol-pod.
// Sheets for @pol/app-pod: `.car` export configuration, archive import & passphrase
// unlock, cryptographic verification report, and raw/decrypted record inspector.

import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { PodCheckResult, PodExportOptions, PodExportScope, PodImportOptions, PodImportResult } from "../model.ts";
import type { PodProps, PodTextDump } from "./face.ts";

type T = PodProps["t"];

export function ExportSheet({
  open,
  onOpenChange,
  seals,
  exportCarFile,
  exportReadableFile,
  onDump,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly seals: boolean;
  readonly exportCarFile: PodProps["exportCarFile"];
  readonly exportReadableFile: PodProps["exportReadableFile"];
  readonly onDump: (dump: PodTextDump) => void;
  readonly toast: PodProps["toast"];
  readonly t: T;
}): ReactNode {
  const [scope, setScope] = useState<PodExportScope>("mine");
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
      const opts: PodExportOptions = {
        scope,
        includeFiles,
        includeLocalData,
        ...(passphrase.trim() !== "" ? { passphrase: passphrase.trim() } : {}),
      };
      const out = await exportCarFile(opts);
      close();
      toast(t("已导出 {name}（{size}）", { name: out.name, size: fmt.bytes(out.bytes) }));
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
      const dump = await exportReadableFile(scope);
      close();
      if (dump) onDump(dump);
      else toast(t("已导出可读 JSON 归档"));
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
      title={t("导出可携带数据（.car）")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="links">
          <button type="button" className="btn primary" disabled={busy} onClick={() => void runCar()}>
            {t("导出 .car 归档")}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void runReadable()}>
            {t("导出可读 JSON")}
          </button>
          <button type="button" className="link" onClick={close}>
            {t("取消")}
          </button>
        </div>
      }
    >
      <p className="meta">{t("DASL .car 文件将签名记录头、正文、多媒体附件与加密本机数据打包为单一自证归档。")}</p>
      <fieldset className="pod-filters" aria-label={t("导出范围")}>
        <button type="button" className={`pod-chip${scope === "mine" ? " on" : ""}`} onClick={() => setScope("mine")}>
          {t("仅我的数据（含旧版认领）")}
        </button>
        <button type="button" className={`pod-chip${scope === "all" ? " on" : ""}`} onClick={() => setScope("all")}>
          {t("本机持有的全部记录")}
        </button>
      </fieldset>
      <label className="pod-check-row">
        <input type="checkbox" checked={includeFiles} onChange={(e) => setIncludeFiles(e.target.checked)} />
        <span>{t("包含本机已缓存的图片、录音等原始文件")}</span>
      </label>
      <label className="pod-check-row">
        <input type="checkbox" checked={includeLocalData} onChange={(e) => setIncludeLocalData(e.target.checked)} />
        <span>{t("包含所有本机独享空间（含 health）")}</span>
      </label>
      {includeLocalData ? (
        <div className="pod-sheet-field">
          <label htmlFor="pod-export-pass">{t("加密口令（可选）")}</label>
          <input
            id="pod-export-pass"
            type="password"
            value={passphrase}
            placeholder={
              seals ? t("留空则默认使用本人签名私钥派生的 self-key 自动封包") : t("当前未解锁签名密钥，请设置口令以加密导出本机数据")
            }
            onChange={(e) => setPassphrase(e.target.value)}
          />
        </div>
      ) : null}
    </Sheet>
  );
}

export function ImportSheet({
  open,
  file,
  onOpenChange,
  importFile,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly file: File | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly importFile: PodProps["importFile"];
  readonly toast: PodProps["toast"];
  readonly t: T;
}): ReactNode {
  const [syncToCity, setSyncToCity] = useState(true);
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [report, setReport] = useState<PodImportResult | null>(null);

  const close = (): void => {
    setErr("");
    setReport(null);
    setPassphrase("");
    onOpenChange(false);
  };

  const runImport = async (): Promise<void> => {
    if (!file) return;
    setBusy(true);
    setErr("");
    try {
      const opts: PodImportOptions = {
        syncToCity,
        ...(passphrase.trim() !== "" ? { passphrase: passphrase.trim() } : {}),
      };
      const res = await importFile(file, opts);
      setReport(res);
      if (!res.needsPassphrase) {
        toast(
          t("已导入 {recs} 条新记录、{blobs} 个文件、{local} 项本机数据", {
            recs: res.recordsKept,
            blobs: res.blobsKept,
            local: res.localItemsRestored,
          }),
        );
      }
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
      title={t("导入数据归档")}
      closeLabel={t("关闭")}
      {...(err ? { error: err } : {})}
      actions={
        <div className="links">
          {!report || report.needsPassphrase ? (
            <button type="button" className="btn primary" disabled={busy || !file} onClick={() => void runImport()}>
              {report?.needsPassphrase ? t("用口令解锁并恢复") : t("核验并导入")}
            </button>
          ) : null}
          <button type="button" className="link" onClick={close}>
            {report && !report.needsPassphrase ? t("完成") : t("取消")}
          </button>
        </div>
      }
    >
      {file ? (
        <p className="mono">
          {file.name} · {fmt.bytes(file.size)}
        </p>
      ) : null}
      <label className="pod-check-row">
        <input type="checkbox" checked={syncToCity} onChange={(e) => setSyncToCity(e.target.checked)} />
        <span>{t("仅将无城邦归属（如 me/box）与写给当前城邦的本人记录同步至主机，其余记录仅存本地")}</span>
      </label>
      <div className="pod-sheet-field">
        <label htmlFor="pod-import-pass">{t("解密口令（若归档设过口令）")}</label>
        <input
          id="pod-import-pass"
          type="password"
          value={passphrase}
          placeholder={t("默认 self-key 封包无需填写")}
          onChange={(e) => setPassphrase(e.target.value)}
        />
      </div>
      {report ? (
        <div className="pod-slot-item">
          <b>{t("核验结果")}</b>
          <p className="pod-slot-meta">
            {t("新增记录 {kept} 条（已有 {held} 条） · 新增文件 {bKept} 个 · 恢复本机数据 {local} 项", {
              kept: report.recordsKept,
              held: report.recordsHeld,
              bKept: report.blobsKept,
              local: report.localItemsRestored,
            })}
          </p>
          <p className="pod-slot-meta">
            {t("排入当前城邦同步 {synced} 条 · 仅留本地 {localOnly} 条", {
              synced: report.syncedRecords,
              localOnly: report.localOnlyRecords,
            })}
          </p>
          {report.refused.slice(0, 5).map((r) => (
            <p key={r.id + r.why} className="pod-slot-meta">
              {r.id}: {r.why}
            </p>
          ))}
        </div>
      ) : null}
    </Sheet>
  );
}

export function InspectSheet({
  open,
  title,
  content,
  onOpenChange,
  copyText,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly title: string;
  readonly content: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly copyText: PodProps["copyText"];
  readonly toast: PodProps["toast"];
  readonly t: T;
}): ReactNode {
  const onCopy = async (): Promise<void> => {
    const ok = await copyText(content);
    toast(ok ? t("已复制到剪贴板") : t("浏览器未允许复制，请手动选中复制"), !ok);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      closeLabel={t("关闭")}
      actions={
        <div className="links">
          <button type="button" className="btn" onClick={() => void onCopy()}>
            {t("复制")}
          </button>
          <button type="button" className="link" onClick={() => onOpenChange(false)}>
            {t("关闭")}
          </button>
        </div>
      }
    >
      <pre className="pod-json-pre">{content}</pre>
    </Sheet>
  );
}

export function VerifySheet({
  open,
  result,
  onOpenChange,
  t,
}: {
  readonly open: boolean;
  readonly result: PodCheckResult | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly t: T;
}): ReactNode {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("全量密码学重验结果")}
      closeLabel={t("关闭")}
      actions={
        <div className="links">
          <button type="button" className="btn primary" onClick={() => onOpenChange(false)}>
            {t("确定")}
          </button>
        </div>
      }
    >
      {result ? (
        <div className="pod-slot-item">
          <b>
            {t("通过 {passed} 条 · 待联网查公钥 {unchecked} 条 · 异常 {failed} 条", {
              passed: result.passed,
              unchecked: result.unchecked,
              failed: result.failed.length,
            })}
          </b>
          {result.failed.map((f) => (
            <p key={f.id} className="pod-slot-meta">
              {f.type} ({f.id.slice(0, 14)}…): {f.why}
            </p>
          ))}
        </div>
      ) : null}
    </Sheet>
  );
}
