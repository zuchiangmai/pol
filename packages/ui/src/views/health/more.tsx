/* 更多：一组一组的行，每行一个入口，右边是当前状态；细节和表单收在点开的纸里（用户 2026-11-18：WHOOP 只要一行）。
   个人资料；「数据来源」（WHOOP、Apple 健康、化验单拍照→「记录」页、检测室扫码）；「备份与导出」（备份、CSV）。
   文字照实说明哪个加密、哪个是明文（需求 7）。 */
import { DatabaseBackup, FileSpreadsheet, QrCode, Scale, ScanText } from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Input } from "../../v02/ui/input";
import { Sheet } from "../../v02/ui/sheet";
import { AppleRow } from "./apple-import.tsx";
import type { Deps } from "./deps.ts";
import { backupName, makeBackup, passwordProblem, restoreBackup } from "./export-flow.ts";
import { RowButton, TopBar } from "./parts.tsx";
import { AboutRow } from "./personal.tsx";
import { deviceFromScan } from "./self-flow.ts";
import { WhoopRow } from "./whoop.tsx";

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

type Form = null | "export" | "import";
/** 「备份与换设备」一行和它的纸：导出（设密码）、导入（选文件、输密码） */
function BackupRow({ deps, changed, host }: { deps: Deps; changed: () => void; host: HTMLElement | null }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<Form>(null);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLInputElement>(null);

  const close = () => {
    setForm(null);
    setPw("");
    setPw2("");
    setFile(null);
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
    /* 备份里有和本机同代码、但单位或类型不同的指标：那些行没有并进来，要说出来 */
    const skipped = r.report.skippedMetrics.length;
    setMsg({ bad: false, text: skipped ? `${done}。${t("有 {n, number} 个指标和本机的单位不同，这些数据未导入", { n: skipped })}` : done });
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
        title={t("备份与换设备")}
        closeLabel={t("关闭")}
        container={host}
        actions={
          form === "export" ? (
            <>
              <Button variant="primary" disabled={!!problem || busy} onClick={() => void doExport()}>
                {t("导出")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("取消")}
              </Button>
            </>
          ) : form === "import" && file ? (
            <>
              <Button variant="primary" disabled={!pw || busy} onClick={() => void doImport()}>
                {t("导入")}
              </Button>
              <Button variant="ghost" onClick={close}>
                {t("取消")}
              </Button>
            </>
          ) : (
            <>
              <Button variant="primary" onClick={() => setForm("export")}>
                {t("导出备份")}
              </Button>
              <Button onClick={() => pick.current?.click()}>{t("导入备份")}</Button>
            </>
          )
        }
      >
        <p className="h-help">{t("用于设备间的数据转移（导入时会自动与已有数据合并）", { $key: true })}</p>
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
        {msg ? (
          <p className={msg.bad ? "h-warn" : "h-ok"} role="status">
            {msg.text}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}

export function More({ deps, back, changed }: { deps: Deps; back: () => void; changed: () => void }) {
  const [past, setPast] = useState(0);
  /* 纸挂在健康这一格里：健康的样式只在 .health 里有效 */
  const [host, setHost] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    void deps.keys.registeredPk().then(async (pk) => {
      if (pk && live) setPast(await deps.keys.drops(pk));
    });
    return () => {
      live = false;
    };
  }, [deps]);

  const scan = () =>
    deps.scan(t("扫描设备码"), t("对准设备旁的二维码"), (code) => {
      const device = deviceFromScan(code, deps.devicePrefix);
      if (!device) return t("此码无效");
      deps.os.go(`health/d/${device}`);
      return true;
    });

  return (
    <div className="h-page h-more" ref={setHost}>
      <TopBar title={t("更多")} back="page" onBack={back} />

      <ul className="h-rows" aria-label={t("个人资料")}>
        <li>
          <AboutRow deps={deps} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-src">
        {t("数据来源")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-src">
        <li>
          <WhoopRow deps={deps} changed={changed} host={host} />
        </li>
        <li>
          <AppleRow deps={deps} changed={changed} host={host} />
        </li>
        <li>
          <RowButton icon={<ScanText />} label={t("化验单拍照")} value={t("拍照或选择文件")} onClick={() => deps.os.go("health/add")} />
        </li>
        <li>
          <RowButton icon={<QrCode />} label={t("检测室")} value={t("扫设备码")} onClick={scan} />
        </li>
      </ul>
      <p className="h-note">{t("Health Connect、食品二维码暂未开放")}</p>

      <h3 className="h-sect" id="h-more-out">
        {t("备份与导出")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-out">
        <li>
          <BackupRow deps={deps} changed={changed} host={host} />
        </li>
        <li>
          <RowButton icon={<FileSpreadsheet />} label={t("导出表格")} value="CSV" onClick={() => deps.os.go("health/share")} />
        </li>
      </ul>

      <h3 className="h-sect" id="h-more-about">
        {t("关于")}
      </h3>
      <ul className="h-rows" aria-labelledby="h-more-about">
        <li>
          <RowButton icon={<Scale />} label={t("开源许可")} onClick={() => deps.os.go("health/licenses")} />
        </li>
      </ul>

      {past > 0 ? <p className="h-note">{t("验证失败，已丢弃 {n, number} 份", { n: past })}</p> : null}
      <p className="h-note">{t("浏览器可能清除本机数据，请添加至主屏幕并定期备份")}</p>
    </div>
  );
}
