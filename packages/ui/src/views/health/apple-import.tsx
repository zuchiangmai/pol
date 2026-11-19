/* 「更多」里的 Apple 健康导入（一行，点开纸看步骤、选文件；进度和结果也写在行上）：选 iPhone「健康」导出的 zip，整个在库的 worker 里读（只解压主 XML、边读边写），这里只显示进度和结果。
   文件几十 MB、解压后近 1 GB：导入时用 longOp 挡住新版自动重载，并提示保持页面打开。 */
import { Heart } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Button } from "../../v02/ui/button";
import { Sheet } from "../../v02/ui/sheet";
import type { AppleImportResult } from "./db/handlers.ts";
import type { Deps } from "./deps.ts";
import { RowButton } from "./parts.tsx";

const t = domain("health");

type State = { s: "idle" } | { s: "running"; pct: number } | { s: "done"; r: AppleImportResult } | { s: "fail"; code: string };

const failText = (code: string): string => {
  switch (code) {
    case "not_apple":
      return t("这不是 Apple 健康的导出文件");
    default:
      return t("导入失败，请重试");
  }
};

export function AppleRow({ deps, changed, host }: { deps: Deps; changed: () => void; host: HTMLElement | null }) {
  const [state, setState] = useState<State>({ s: "idle" });
  const [open, setOpen] = useState(false);
  const pick = useRef<HTMLInputElement>(null);

  const chosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setState({ s: "running", pct: 0 });
    const off = deps.db.onProgress((p) => {
      if (p.op === "apple" && p.total > 0) setState({ s: "running", pct: Math.min(99, Math.floor((p.done / p.total) * 100)) });
    });
    try {
      /* 库还在开（刚打开页面就选了文件）：等开好再导 */
      const st = await deps.db.open();
      if (st.state !== "ready") throw Object.assign(new Error("db"), { code: "db" });
      const r = await deps.db.longOp(() => deps.db.rpc.importApple({ file }));
      setState({ s: "done", r });
      changed();
    } catch (err) {
      setState({ s: "fail", code: String((err as { code?: unknown })?.code ?? "") });
    } finally {
      off();
    }
  };

  const running = state.s === "running";
  /* 行上的状态：导入时关掉纸也看得到进度和结果 */
  const value =
    state.s === "running"
      ? t("导入中 {pct, number}%", { pct: state.pct })
      : state.s === "done"
        ? t("新增 {n, number} 条", { n: state.r.added })
        : state.s === "fail"
          ? t("导入失败")
          : null;
  return (
    <>
      <RowButton
        icon={<Heart />}
        label={t("Apple 健康")}
        value={value}
        tone={state.s === "fail" ? "warn" : state.s === "done" ? "ok" : undefined}
        onClick={() => setOpen(true)}
      />
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={t("Apple 健康")}
        closeLabel={t("关闭")}
        container={host}
        actions={
          <Button variant="primary" disabled={running} onClick={() => pick.current?.click()}>
            {t("选择 Apple 健康文件")}
          </Button>
        }
      >
        <ol className="h-steps">
          <li>{t("打开 iPhone 上的「健康」App，点右上角头像")}</li>
          <li>{t("选「导出所有健康数据」，等待生成 zip 文件")}</li>
          <li>{t("在这里选择这个 zip 文件")}</li>
        </ol>
        <input ref={pick} type="file" accept=".zip,application/zip" hidden onChange={(e) => void chosen(e)} aria-label={t("选择 Apple 健康导出文件")} />
        {state.s === "running" ? (
          <div className="h-apple-run" role="status">
            <progress max={100} value={state.pct} aria-label={t("导入进度")} />
            <p className="h-m">{state.pct >= 99 ? t("正在整理数据，请保持页面打开") : t("正在导入 {pct, number}%，请保持页面打开", { pct: state.pct })}</p>
          </div>
        ) : null}
        {state.s === "done" ? (
          <p className="h-ok" role="status">
            {t("导入完成：新增 {n, number} 条数据，来自 {k, number} 个设备", { n: state.r.added, k: state.r.sources })}
          </p>
        ) : null}
        {state.s === "fail" ? (
          <p className="h-warn" role="status">
            {failText(state.code)}
          </p>
        ) : null}
      </Sheet>
    </>
  );
}
