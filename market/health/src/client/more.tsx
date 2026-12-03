import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import {
  DatabaseBackup,
  FileSpreadsheet,
  History,
  Info,
  PencilLine,
  QrCode,
  Scale,
  ScanText,
  ShieldCheck,
  SmartphoneNfc,
} from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { AiRow } from "./ai-row.tsx";
import { AppleRow } from "./apple-import.tsx";
import type { Deps } from "./deps.ts";
import { backupName, makeBackup, passwordProblem, restoreBackup } from "./export-flow.ts";
import { LinkRecordsRow } from "./link-records.tsx";
import { RowButton, TopBar, useSheetHost } from "./parts.tsx";
import { AboutRow } from "./personal.tsx";
import { scanDevice } from "./self-device.tsx";
import { SyncRow } from "./sync-page.tsx";
import { VERSION } from "./version.ts";
import { WhoopRow } from "./whoop.tsx";
import { WIPE_WORDS, wipeConfirmed } from "./wipe.ts";

const t = domain("health");

const backupFail = (code: string): string => {
  switch (code) {
    case "auth":
      return t("密码错误或文件已损坏");
    case "merge":
      return t("合并失败，数据库未改动");
    default:
      return t("无法识别此文件");
  }
};

type Form = null | "export" | "import" | "wipe";
function BackupRow({ deps, changed, dbReady = true }: { deps: Deps; changed: () => void; dbReady?: boolean }) {
  const host = useSheetHost();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [typed, setTyped] = useState("");
  const pick = useRef<HTMLInputElement>(null);

  const close = () => {
    setForm(null);
    setPw("");
    setPw2("");
    setFile(null);
    setTyped("");
  };
  const problem = form === "export" ? passwordProblem(pw, pw2) : null;

  const doExport = async () => {
    if (problem || busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const blob = await makeBackup(deps.db, pw, deps.now());
      deps.save(backupName(deps.now()), blob);
      close();
      setMsg({ bad: false, text: t("已导出，请妥善保管文件和密码") });
    } catch {
      setMsg({ bad: true, text: t("导出失败") });
    }
    setBusy(false);
  };
  const doImport = async () => {
    if (!file || !pw || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await restoreBackup(deps.db, file, pw);
    setBusy(false);
    if (!r.ok) return setMsg({ bad: true, text: backupFail(r.code) });
    close();
    changed();
    const done = t("已导入，新增 {n, number} 批数据", { n: r.report.addedImports });
    const skipped = r.report.skippedMetrics.length;
    setMsg({ bad: false, text: skipped ? `${done}。${t("有 {n, number} 个指标和本机的单位不同，这些数据未导入", { n: skipped })}` : done });
  };
  const confirmed = wipeConfirmed(typed);
  const doWipe = async () => {
    if (!confirmed || busy) return;
    setBusy(true);
    setMsg(null);
    const r = await deps.wipe();
    if (r.ok) {
      setMsg({ bad: false, text: t("已清空，正在重新载入") });
      deps.reload();
      return;
    }
    setBusy(false);
    setMsg({ bad: true, text: r.code === "busy" ? t("PhysiMind 在其他标签页中仍在使用，请关闭其他标签页后再试") : t("清空失败") });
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
      <RowButton icon={<DatabaseBackup />} label={t("备份与换设备")} onClick={() => setOpen(true)} />
      <Sheet
        open={open}
        onOpenChange={shut}
        dismissOutside={!busy}
        closable={!busy}
        title={t("备份与换设备")}
        closeLabel={t("关闭")}
        container={host}
        actions={
          form === "export" ? (
            <>
              <Button variant="primary" disabled={!!problem || busy || !dbReady} onClick={() => void doExport()}>
                {t("导出")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("取消")}
              </Button>
            </>
          ) : form === "import" && file ? (
            <>
              <Button variant="primary" disabled={!pw || busy || !dbReady} onClick={() => void doImport()}>
                {t("导入")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("取消")}
              </Button>
            </>
          ) : form === "wipe" ? (
            <>
              <Button variant="danger" disabled={!confirmed || busy} onClick={() => void doWipe()}>
                {t("清空数据")}
              </Button>
              <Button variant="ghost" disabled={busy} onClick={close}>
                {t("取消")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" disabled={!dbReady} onClick={() => setForm("export")}>
                {t("导出备份")}
              </Button>
              <Button disabled={!dbReady} onClick={() => pick.current?.click()}>
                {t("导入备份")}
              </Button>
              <Button
                variant="danger"
                className="h-wipe-open"
                onClick={() => {
                  setForm("wipe");
                  setMsg(null);
                }}
              >
                {t("清空数据")}
              </Button>
            </>
          )
        }
      >
        <p className="h-help">{t("用于设备间的数据转移（导入时会自动与已有数据合并）", { $key: true })}</p>
        {dbReady || form === "wipe" ? null : <p className="h-m">{t("本机数据库打开后才能使用")}</p>}
        <input ref={pick} type="file" hidden onChange={chosen} aria-label={t("选择备份文件")} />
        {form === "export" ? (
          <div className="h-form-in">
            <Input label={t("密码")} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
            <Input label={t("确认密码")} type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
            {pw && problem ? <p className="h-warn">{problem === "short" ? t("密码至少 8 位") : t("两次输入不一致")}</p> : null}
            <p className="h-help">{t("忘记密码将无法恢复备份", { $key: true })}</p>
          </div>
        ) : null}
        {form === "import" && file ? (
          <div className="h-form-in">
            <p className="h-m">{file.name}</p>
            <Input label={t("密码")} type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
          </div>
        ) : null}
        {form === "wipe" ? (
          <div className="h-form-in">
            <p className="h-warn">
              {t("将删除本机的全部健康数据：所有记录、PhysiMind 账户与身份码、与其他设备的连接和设置。此操作无法撤销。")}
            </p>
            <p className="h-help">{t("如需保留，请先导出备份。其他设备上的数据不受影响；要再次同步，需要重新连接。")}</p>
            <Input
              label={t("请输入「{words}」以确认", { words: WIPE_WORDS })}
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

/** notice：库开不了时放在最上面的说明。页照样摆出来：隐私说明、开源许可、检测室这些不用库的还能用 */
/** dbReady：库开着没有（默认开着）。没开时要用库的行（WHOOP 同步、Apple 导入、备份）点不了，纸上说为什么 */
export function More({
  deps,
  changed,
  stamp,
  notice,
  dbReady = true,
}: {
  deps: Deps;
  changed: () => void;
  stamp?: number;
  notice?: ReactNode;
  dbReady?: boolean;
}) {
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

  return (
    <div className="h-page h-more">
      <TopBar title={t("更多")} />
      {notice}

      <ul className="h-rows" aria-label={t("个人资料")}>
        <li>
          <AboutRow deps={deps} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-ai">
        {t("隐私 AI")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-ai">
        <li>
          <AiRow deps={deps} dbReady={dbReady} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-src">
        {t("数据来源")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-src">
        <li>
          <RowButton icon={<History />} label={t("管理数据")} value={t("查看与删除")} onClick={() => deps.shell.go("health/sources")} />
        </li>
        <li>
          <WhoopRow deps={deps} changed={changed} stamp={stamp} dbReady={dbReady} />
        </li>
        <li>
          <AppleRow deps={deps} changed={changed} dbReady={dbReady} last={last ? (last.apple_health ?? null) : undefined} />
        </li>
        <li>
          <RowButton icon={<ScanText />} label={t("化验单拍照")} value={t("拍照或选择文件")} onClick={() => deps.shell.go("health/add")} />
        </li>
        <li>
          <RowButton icon={<PencilLine />} label={t("手动记录")} value={t("自己填一项数据")} onClick={() => deps.shell.go("health/add")} />
        </li>
        <li>
          <RowButton icon={<QrCode />} label={t("检测室")} value={t("扫设备码")} onClick={() => scanDevice(deps)} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-out">
        {t("备份与导出")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-out">
        <li>
          <BackupRow deps={deps} changed={changed} dbReady={dbReady} />
        </li>
        <li>
          <RowButton icon={<FileSpreadsheet />} label={t("导出表格")} value="CSV" onClick={() => deps.shell.go("health/share")} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-link">
        {t("其他设备")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-link">
        <li>
          <SyncRow deps={deps} />
        </li>
        <li>
          <LinkRecordsRow deps={deps} />
        </li>
        <li>
          <RowButton icon={<SmartphoneNfc />} label={t("连接其他设备")} onClick={() => deps.shell.go("health/link")} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-about">
        {t("关于")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-about">
        <li>
          <RowButton icon={<ShieldCheck />} label={t("隐私说明")} onClick={() => deps.shell.go("health/privacy")} />
        </li>
        <li>
          <RowButton icon={<Scale />} label={t("开源许可")} onClick={() => deps.shell.go("health/licenses")} />
        </li>
        <li>
          <div className="h-rowbtn h-rowstatic">
            <Info aria-hidden="true" />
            <span className="h-rowbtn-l">{t("版本")}</span>
            <span className="h-rowbtn-v">{VERSION}</span>
          </div>
        </li>
      </ul>

      {past > 0 ? <p className="h-note">{t("验证失败，已丢弃 {n, number} 份", { n: past })}</p> : null}
      <p className="h-note">{t("浏览器可能清除本机数据，请添加至主屏幕并定期备份")}</p>
    </div>
  );
}
