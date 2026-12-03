import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import { AiSteps, useSteps } from "./ai-steps.tsx";
import { failLabel } from "./ai-trust.tsx";
import type { Deps } from "./deps.ts";
import type { AiFailCode } from "./lib/ai/protocol.ts";
import { type Failure, importReport, type Stage } from "./ocr-flow.ts";

const t = domain("health");

const STEP: Record<Stage, number> = { reading: 0.05, verifying: 0.2, sending: 0.5, saving: 0.95 };

const SAID: ReadonlySet<AiFailCode> = new Set(["auth", "quota", "rate", "shared", "network"]);

const keyFault = (ai?: AiFailCode): boolean => ai === "auth" || ai === "quota" || ai === "shared";

export const failText = (code: Failure, ai?: AiFailCode): string => {
  if (code === "ai_failed" && ai && SAID.has(ai)) return t("AI 识别没有完成，报告没有保存：{why}", { why: failLabel(ai) });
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
    case "empty":
      return t("没有识别到检验项目，请重拍，保持画面清晰、平整");
    case "unconfigured":
      return t("识别化验单需要先设置隐私 AI");
    case "save":
      return t("保存失败");
    case "ai_failed":
      return t("AI 识别没有完成，报告没有保存");
    default:
      return t("识别失败，请重试");
  }
};

/** Why the model could not name a saved report's rows, which then wait for the person on the review page. */
export const unnamedText = (ai: AiFailCode): string => t("AI 没能对应指标，请在核对页手动确认：{why}", { why: failLabel(ai) });

type State = null | { k: "run"; stage: Stage; frac: number } | { k: "fail"; code: Failure; detail?: string; ai?: AiFailCode; file?: File };

export function ReportImport({ deps, changed, onBusy }: { deps: Deps; changed: () => void; onBusy?: (busy: boolean) => void }) {
  const [st, setSt] = useState<State>(null);
  const { steps, push, reset, started } = useSteps();
  const snap = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const cancelled = useRef(false);
  const busy = st?.k === "run";
  const [ai, setAi] = useState<boolean | null>(null);
  useEffect(() => {
    void deps.ai.usable().then(
      (k) => setAi(!!k),
      () => setAi(false),
    );
  }, [deps]);
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    return () => {
      cancelled.current = true;
      abort.current?.abort();
    };
  }, []);

  const run = async (file: File) => {
    cancelled.current = false;
    reset();
    setSt({ k: "run", stage: "reading", frac: 0 });
    const usable = !!(await deps.ai.usable().catch(() => null));
    const ctl = new AbortController();
    abort.current = ctl;
    const r = await importReport(
      { db: deps.db, now: deps.now, cancelled: () => cancelled.current, ai: usable ? deps.ai : null, signal: ctl.signal, onStep: push },
      file,
      (stage) => setSt({ k: "run", stage, frac: STEP[stage] }),
    );
    if (cancelled.current) return setSt(null);
    if (!r.ok) return setSt({ k: "fail", code: r.code, ...(r.detail ? { detail: r.detail } : {}), ...(r.ai ? { ai: r.ai } : {}), file });
    setSt(null);
    changed();
    if (r.unnamed) deps.shell.toast(unnamedText(r.unnamed), true);
    deps.shell.go("health/review");
  };
  const cancel = () => {
    cancelled.current = true;
    abort.current?.abort();
  };
  const chosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (!f) return;
    if (!(await deps.ai.usable().catch(() => null))) return setSt({ k: "fail", code: "unconfigured" });
    void run(f);
  };
  const line = (): string => {
    if (st?.k !== "run") return "";
    switch (st.stage) {
      case "reading":
        return t("正在读取文件…");
      case "verifying":
        return t("正在验证 AI 服务…");
      case "sending":
        return t("正在加密发送给已验证的 AI 识别…");
      default:
        return t("正在保存…");
    }
  };

  return (
    <section className="h-card">
      <h2>{t("化验单拍照")}</h2>
      <p className="h-help">
        {ai === false
          ? t("识别化验单会把报告加密发送到已验证的 Phala 可信硬件。先在「隐私 AI」里填好 Phala API key。")
          : t("拍照或选择化验单（图片、PDF），加密发送到已验证的 Phala 可信硬件识别")}
      </p>
      {ai === false ? (
        <div className="h-actions">
          <Button variant="primary" onClick={() => deps.shell.go("health/ai")}>
            {t("去设置")}
          </Button>
        </div>
      ) : null}
      <div className="h-actions" hidden={ai === false}>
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
      {st?.k === "run" ? (
        <div className="h-form-in" role="status">
          <progress value={st.frac} max={1} aria-label={line()} />
          <div className="h-line-h">
            <p className="h-m">{line()}</p>
            <Button variant="ghost" onClick={cancel}>
              {t("取消识别")}
            </Button>
          </div>
          {steps.length ? <AiSteps steps={steps} started={started} /> : null}
        </div>
      ) : null}
      {st?.k === "fail" ? (
        <>
          <p className="h-warn" role="alert">
            {failText(st.code, st.ai)}
          </p>
          {st.code !== "cancelled" && steps.some((x) => x.status === "fail") ? <AiSteps steps={steps} started={started} /> : null}
          {st.detail ? <p className="h-help">{st.detail}</p> : null}
          {st.code === "unconfigured" || keyFault(st.ai) ? (
            <div className="h-actions">
              <Button onClick={() => deps.shell.go("health/ai")}>{t("去设置")}</Button>
            </div>
          ) : st.file && (st.code === "ai_failed" || st.code === "save") ? (
            <div className="h-actions">
              <Button onClick={() => st.file && void run(st.file)}>{t("重试")}</Button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
