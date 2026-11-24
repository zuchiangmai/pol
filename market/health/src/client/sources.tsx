/* pol: 数据来源 — where the data came from, and taking it back (lib/health/db/batches.ts).
   /health/sources lists each source with how many times data came from it; /health/sources/<connector> lists
   those times, newest first. One opens on a sheet with what it holds now, and can be deleted; at the bottom
   everything from that source can be. Every delete asks twice and cannot be undone. WHOOP is deleted only as a
   whole, and is disconnected with it: a sync fetches the last days again, so one sync deleted would come back. */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import type { BatchPreview, BatchRow, SourceSummary } from "./lib/health/db/batches.ts";
import { unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Confirm, RowButton, TopBar, useSheetHost } from "./parts.tsx";

/** A connector as the person knows it. */
export function sourceName(t: T, connector: string): string {
  switch (connector) {
    case "manual":
      return t("手动");
    case "ocr":
      return t("化验单拍照");
    case "apple_health":
      return t("Apple 健康");
    case "whoop":
      return "WHOOP";
    case "lab":
      return t("检测室");
    case "staff":
      return t("人工录入");
    case "room":
      return t("睡眠屋");
    default:
      return connector;
  }
}

/** Sources whose batches name a device, a lab or a room: the name tells one batch from another. */
const NAMED = new Set(["apple_health", "lab", "room"]);
/** Sources deleted only as a whole. */
const WHOLE_ONLY = new Set(["whoop"]);

const when = (ms: number | null): string => (ms === null ? "–" : fmt.dateTime(ms));

/** Asks twice before a delete that cannot be undone: what goes, then once more. */
function TwiceConfirm({
  open,
  title,
  description,
  onCancel,
  onConfirm,
  t,
}: {
  open: boolean;
  title: string;
  description: string;
  onCancel: () => void;
  onConfirm: () => void;
  t: T;
}) {
  const [step, setStep] = useState<0 | 1 | 2>(0);
  // Radix closes a dialog after its action runs, and that close reaches onOpenChange too: what a button chose is
  // kept here, so the close that follows "删除" is not taken for a cancel.
  const chose = useRef(false);
  useEffect(() => {
    chose.current = false;
    setStep(open ? 1 : 0);
  }, [open]);
  const closed = (o: boolean) => {
    if (o) return;
    if (chose.current) chose.current = false;
    else {
      setStep(0);
      onCancel();
    }
  };
  return (
    <>
      <Confirm
        open={step === 1}
        onOpenChange={closed}
        title={title}
        description={description}
        cancelLabel={t("取消")}
        actionLabel={t("删除")}
        danger
        onAction={() => {
          chose.current = true;
          setStep(2);
        }}
      />
      <Confirm
        open={step === 2}
        onOpenChange={closed}
        title={t("确定删除？")}
        description={t("删除后无法恢复。之前导出的备份里仍有这些数据")}
        cancelLabel={t("取消")}
        actionLabel={t("确定删除")}
        danger
        onAction={() => {
          chose.current = true;
          setStep(0);
          onConfirm();
        }}
      />
    </>
  );
}

export function SourcesPage({ deps, ready, back, stamp, t }: { deps: Deps; ready: boolean; back: () => void; stamp?: number; t: T }) {
  const [list, setList] = useState<SourceSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Read once the database is open: asked before, the worker answers not_ready and nothing would ask again.
    if (!ready) return;
    let live = true;
    void stamp;
    setFailed(false);
    deps.db.rpc.sources().then(
      (s) => live && setList(s),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, stamp]);
  return (
    <div className="h-page h-more">
      <TopBar title={t("管理数据")} back="page" onBack={back} t={t} />
      {failed ? <p className="h-note">{t("无法读取数据")}</p> : null}
      {list && !list.length ? <p className="h-note">{t("暂无数据")}</p> : null}
      {list?.length ? (
        <>
          <ul className="h-rows" aria-label={t("管理数据")}>
            {list.map((s) => (
              <li key={s.connector}>
                <RowButton
                  label={sourceName(t, s.connector)}
                  value={t("{n, number} 次", { n: s.batches })}
                  onClick={() => deps.shell.go(`health/sources/${encodeURIComponent(s.connector)}`)}
                />
              </li>
            ))}
          </ul>
          <p className="h-note">{t("在此管理您已添加的数据")}</p>
        </>
      ) : null}
    </div>
  );
}

export function SourcePage({
  deps,
  ready,
  connector,
  back,
  changed,
  t,
}: {
  deps: Deps;
  ready: boolean;
  connector: string;
  back: () => void;
  changed: () => void;
  t: T;
}) {
  const host = useSheetHost();
  const [list, setList] = useState<BatchRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<BatchRow | null>(null);
  const [preview, setPreview] = useState<BatchPreview | null>(null);
  const [ask, setAsk] = useState<"one" | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | undefined>(undefined);
  const name = sourceName(t, connector);
  const wholeOnly = WHOLE_ONLY.has(connector);

  const load = useCallback(() => {
    if (!ready) return;
    let live = true;
    setFailed(false);
    deps.db.rpc.batches({ connector }).then(
      (b) => live && setList(b),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [deps, ready, connector]);
  useEffect(load, [load]);

  useEffect(() => {
    setPreview(null);
    setErr(undefined);
    if (!open) return;
    let live = true;
    deps.db.rpc.batch({ importId: open.importId, limit: 50 }).then(
      (p) => live && setPreview(p),
      () => live && setErr(t("无法读取数据")),
    );
    return () => {
      live = false;
    };
  }, [deps, open, t]);

  const eraseOne = async () => {
    if (!open) return;
    setBusy(true);
    try {
      await deps.db.rpc.eraseBatch({ importId: open.importId });
      setOpen(null);
      deps.shell.toast(t("已删除"));
      changed();
      load();
    } catch {
      setErr(t("删除失败"));
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };

  const eraseAll = async () => {
    setBusy(true);
    try {
      await deps.db.rpc.eraseSource({ connector });
      if (connector === "whoop") await deps.whoop.disconnect();
      deps.shell.toast(t("已删除"));
      changed();
      back();
    } catch {
      deps.shell.toast(t("删除失败"), true);
      load();
    } finally {
      setBusy(false);
      setAsk(null);
    }
  };

  const shown = (v: number | string | null): string => (typeof v === "number" ? fmt.number(v) : (v ?? "–"));

  return (
    <div className="h-page h-more h-src">
      <TopBar title={name} back="page" onBack={back} t={t} />
      {failed ? <p className="h-note">{t("无法读取数据")}</p> : null}
      {list && !list.length ? <p className="h-note">{t("暂无数据")}</p> : null}
      {list?.length ? (
        <>
          <ul className="h-rows" aria-label={name}>
            {list.map((b) => (
              <li key={b.importId}>
                <RowButton
                  label={when(b.at)}
                  value={b.status === "review" ? t("待确认") : NAMED.has(connector) ? b.source : t("{n, number} 项", { n: b.metrics })}
                  tone={b.status === "review" ? "warn" : undefined}
                  onClick={() => setOpen(b)}
                />
              </li>
            ))}
          </ul>
          {wholeOnly ? <p className="h-note">{t("WHOOP 每次同步会重新获取最近几天的数据，只能全部删除")}</p> : null}
          <Button variant="danger" disabled={busy} onClick={() => setAsk("all")}>
            {wholeOnly ? t("删除全部并断开") : t("删除全部")}
          </Button>
        </>
      ) : null}

      <Sheet
        open={open !== null}
        onOpenChange={(o) => !o && !busy && setOpen(null)}
        dismissOutside={!busy}
        closable={!busy}
        title={open ? `${name} · ${when(open.at)}` : name}
        closeLabel={t("关闭")}
        container={host}
        {...(err === undefined ? {} : { error: err })}
        actions={
          wholeOnly ? undefined : (
            <Button variant="danger" disabled={busy || !preview} onClick={() => setAsk("one")}>
              {t("删除这一次")}
            </Button>
          )
        }
      >
        {open && NAMED.has(connector) ? <p className="h-m">{open.source}</p> : null}
        {preview ? (
          <>
            <p className="h-m">{t("共 {n, number} 条", { n: preview.rows })}</p>
            <ul className="h-batch">
              {preview.items.map((i) => (
                <li key={`${i.code}|${i.start_ms}`} className="h-batch-i">
                  <span>{metricName(t, i.code, i.name)}</span>
                  <span>
                    {shown(i.value)} {unitLabel(i.unit)}
                  </span>
                  <span className="h-m">{fmt.dateTime(i.start_ms)}</span>
                </li>
              ))}
            </ul>
            {preview.rows > preview.items.length ? (
              <p className="h-m">{t("只显示最新的 {n, number} 条", { n: preview.items.length })}</p>
            ) : null}
          </>
        ) : null}
      </Sheet>

      <TwiceConfirm
        open={ask === "one"}
        title={t("删除这一次的数据？")}
        description={t("将删除 {n, number} 条数据", { n: preview?.rows ?? 0 })}
        onCancel={() => setAsk(null)}
        onConfirm={() => void eraseOne()}
        t={t}
      />
      <TwiceConfirm
        open={ask === "all"}
        title={t("删除「{name}」的全部数据？", { name })}
        description={
          wholeOnly
            ? t("将删除 {n, number} 次同步的数据，并断开 WHOOP", { n: list?.length ?? 0 })
            : t("将删除 {n, number} 次添加的数据", { n: list?.length ?? 0 })
        }
        onCancel={() => setAsk(null)}
        onConfirm={() => void eraseAll()}
        t={t}
      />
    </div>
  );
}
