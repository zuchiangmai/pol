/* 化验单拍照的入口卡片，在「记录」页上（「更多」里只有一行，点了来这里）。
   拍照（调系统相机）或选文件（图片、PDF）→ 第一次先问要不要下载模型 → 进度（可取消）→ 去待确认。
   识别和匹配的细节在 ocr-flow.ts；这里只管界面的状态。 */

import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import { ALL_MODEL_BYTES } from "./lib/health/ocr/models.ts";
import { type Failure, importReport, type Stage } from "./ocr-flow.ts";

const t = domain("health");

const failText = (code: Failure): string => {
  switch (code) {
    case "cancelled":
      return "";
    case "dup":
      return t("这份化验单已经导入过");
    case "too_big":
      return t("文件太大，上限 40 MB");
    case "unsupported":
      return t("只支持图片和 PDF");
    case "unreadable":
      return t("无法读取这个文件");
    case "password":
      return t("此 PDF 设有密码，请移除密码后重新选择");
    case "load":
      return t("读取组件加载失败，请刷新页面后重试");
    case "network":
      return t("无法下载识别模型，请检查网络后重试");
    case "integrity":
      return t("识别模型校验失败，已丢弃，请稍后重试");
    case "empty":
      return t("没有识别到检验项目，请重拍，保持画面清晰、平整");
    case "unconfigured":
      return t("后端地址尚未配置，无法下载识别模型");
    case "save":
      return t("保存失败");
    default:
      return t("识别失败，请重试");
  }
};

/** ask 第一次要先问用户下载模型；run 进行中；fail 失败 */
type State = null | { k: "ask"; file: File } | { k: "run"; stage: Stage; frac: number } | { k: "fail"; code: Failure; detail?: string };

export function ReportImport({ deps, changed, onBusy }: { deps: Deps; changed: () => void; onBusy?: (busy: boolean) => void }) {
  const [st, setSt] = useState<State>(null);
  const snap = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const busy = st?.k === "run";
  /* 识别中、或者正问着要不要下载模型：告诉「记录」页手动填写先让开，免得一点指标卡片就收起、这一步被悄悄丢掉 */
  const engaged = busy || st?.k === "ask";
  useEffect(() => onBusy?.(engaged), [engaged, onBusy]);
  /* 离开这个页面（或这张卡片收起来，比如开始手动填写）：停掉识别，不入库，也不再把人带去待确认 */
  useEffect(() => {
    return () => {
      cancelled.current = true;
      deps.ocr.close();
    };
  }, [deps]);

  const run = async (file: File) => {
    cancelled.current = false;
    setSt({ k: "run", stage: "reading", frac: 0 });
    const r = await importReport(
      { db: deps.db, ocr: deps.ocr, base: deps.ocrBase, now: deps.now, cancelled: () => cancelled.current },
      file,
      (stage, done, total) => setSt({ k: "run", stage, frac: done !== undefined && total ? done / total : 0 }),
    );
    if (cancelled.current) return setSt(null);
    if (!r.ok) return setSt({ k: "fail", code: r.code, ...(r.detail ? { detail: r.detail } : {}) });
    setSt(null);
    changed();
    deps.shell.go("health/review");
  };
  /** 取消：收掉 worker，下载和识别立刻停；下载到一半的文件不存（核对不过），下次再下 */
  const cancel = () => {
    cancelled.current = true;
    deps.ocr.close();
  };
  const chosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (!f) return;
    if (await deps.ocrCached()) void run(f);
    else setSt({ k: "ask", file: f });
  };
  const line = (): string => {
    if (st?.k !== "run") return "";
    const pct = Math.round(st.frac * 100);
    switch (st.stage) {
      case "reading":
        return t("正在读取文件…");
      case "download":
        return t("正在下载识别模型 {pct}%", { pct });
      case "recognizing":
        return t("正在识别 {pct}%", { pct });
      case "matching":
        return t("正在匹配指标…");
      default:
        return t("正在保存…");
    }
  };

  return (
    <section className="h-card">
      <h2>{t("化验单拍照")}</h2>
      <p className="h-help">{t("拍照或选择化验单（图片、PDF），在本机识别，无隐私泄露风险", { $key: true })}</p>
      <div className="h-actions">
        <Button disabled={busy} onClick={() => snap.current?.click()}>
          {t("拍照")}
        </Button>
        <Button disabled={busy} onClick={() => files.current?.click()}>
          {t("选择文件")}
        </Button>
        <input
          ref={snap}
          type="file"
          hidden
          accept="image/*"
          capture="environment"
          onChange={(e) => void chosen(e)}
          aria-label={t("拍照")}
        />
        <input
          ref={files}
          type="file"
          hidden
          accept="image/*,application/pdf"
          onChange={(e) => void chosen(e)}
          aria-label={t("选择文件")}
        />
      </div>
      {st?.k === "ask" ? (
        <div className="h-form-in">
          <p className="h-help">
            {t("首次使用需下载识别模型（约 {size} MB），只需一次。识别在本机完成，图片不会上传", {
              size: Math.round(ALL_MODEL_BYTES / 1e6),
            })}
          </p>
          <div className="h-actions">
            <Button variant="primary" onClick={() => void run(st.file)}>
              {t("下载并识别")}
            </Button>
            <Button variant="ghost" onClick={() => setSt(null)}>
              {t("稍后再说")}
            </Button>
          </div>
        </div>
      ) : null}
      {st?.k === "run" ? (
        <div className="h-form-in" role="status">
          <progress value={st.frac} max={1} aria-label={line()} />
          <div className="h-line-h">
            <p className="h-m">{line()}</p>
            <Button variant="ghost" onClick={cancel}>
              {t("取消识别")}
            </Button>
          </div>
        </div>
      ) : null}
      {st?.k === "fail" ? (
        <>
          <p className="h-warn" role="alert">
            {failText(st.code)}
          </p>
          {st.detail ? <p className="h-help">{st.detail}</p> : null}
        </>
      ) : null}
    </section>
  );
}
