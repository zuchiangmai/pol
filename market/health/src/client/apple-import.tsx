/* 「更多」里的 Apple 健康导入（一行，点开纸看步骤、选文件；进度和结果也写在行上）：选 iPhone「健康」导出的 zip，整个在库的 worker 里读（只解压主 XML、边读边写），这里只显示进度和结果。
   文件几十 MB、解压后近 1 GB：导入时用 longOp 挡住新版自动重载，并提示保持页面打开。 */

import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Heart } from "lucide-react";
import { type ChangeEvent, useEffect, useRef, useState } from "react";
import type { AppleState } from "./apple-state.ts";
import type { Deps } from "./deps.ts";
import { RowButton, useLive, useSheetHost } from "./parts.tsx";

const t = domain("health");

type State = AppleState;

const failText = (code: string): string => {
  switch (code) {
    case "not_apple":
      return t("这不是 Apple 健康的导出文件");
    default:
      return t("导入失败，请重试");
  }
};

/** last：上次导入的时间（数据来源里 Apple 健康最新的一次），没在导入时写在行上；null 是没导入过，undefined 是还不知道（库没开、还没读到） */
export function AppleRow({
  deps,
  changed,
  dbReady = true,
  last,
  onOpen,
}: {
  deps: Deps;
  changed: () => void;
  dbReady?: boolean;
  last?: number | null | undefined;
  /** pol: word when its sheet opens or closes (the 看板 keeps its getting-started card while the sheet is open) */
  onOpen?: (open: boolean) => void;
}) {
  const host = useSheetHost();
  /* 导入的进度和结果跟着页面的连线（apple-state.ts）：导入中切到别的页再回「更多」，行上照样是「导入中」，也不会再开一次。
     导完的结果只留到离开「更多」（这一行卸下时清掉），下次进来是干净的一行 */
  const state = useLive().useApple((x) => x);
  const setState = deps.apple.set;
  useEffect(
    () => () => {
      if (deps.apple.getSnapshot().s !== "running") deps.apple.set({ s: "idle" });
    },
    [deps.apple],
  );
  const [open, setShown] = useState(false);
  const setOpen = (o: boolean) => {
    setShown(o);
    onOpen?.(o);
  };
  /* gone while open (the page changed): the sheet went with it */
  const told = useRef(onOpen);
  told.current = onOpen;
  useEffect(() => () => told.current?.(false), []);
  const pick = useRef<HTMLInputElement>(null);

  const chosen = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || deps.apple.getSnapshot().s === "running") return;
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
          : last === undefined
            ? null
            : last !== null
              ? t("已导入 {at}", { at: fmt.stamp(last) })
              : t("未导入");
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
          <Button variant="primary" disabled={running || !dbReady} onClick={() => pick.current?.click()}>
            {t("选择 Apple 健康文件")}
          </Button>
        }
      >
        {dbReady ? null : <p className="h-m">{t("本机数据库打开后才能使用")}</p>}
        <ol className="h-steps">
          <li>{t("打开 iPhone 上的「健康」App，点右上角头像")}</li>
          <li>{t("选「导出所有健康数据」，等待生成 zip 文件")}</li>
          <li>{t("在这里选择这个 zip 文件")}</li>
        </ol>
        <input
          ref={pick}
          type="file"
          accept=".zip,application/zip"
          hidden
          onChange={(e) => void chosen(e)}
          aria-label={t("选择 Apple 健康导出文件")}
        />
        {state.s === "running" ? (
          <div className="h-apple-run" role="status">
            <progress max={100} value={state.pct} aria-label={t("导入进度")} />
            <p className="h-m">
              {state.pct >= 99 ? t("正在整理数据，请保持页面打开") : t("正在导入 {pct, number}%，请保持页面打开", { pct: state.pct })}
            </p>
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
