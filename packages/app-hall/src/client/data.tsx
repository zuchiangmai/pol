// 设置's 数据, said after Apple's settings: the space the city gives, whether
// everything reached the city (records and files), reading again from it,
// keeping it when the browser clears space, and the newest signed records.
// Reading again asks first, in the parts library's Sheet.

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useState } from "react";
import { isSyncCandidate } from "../model.ts";
import type { HallProps, T } from "./kit.ts";
import { SyncSheet } from "./sync-sheet.tsx";

export function Data({ useHall, useKept, readSpace, recover, setSyncCity, keep, named, words, toast, t }: HallProps): ReactNode {
  const d = useHall((h) => h.data);
  const signed = useHall((h) => h.signed);
  const city = useHall((h) => h.city);
  const host = useHall((h) => h.host);
  const syncCity = useHall((h) => h.syncCity);
  const cities = useHall((h) => h.cities);
  const space = useHall((h) => h.space);
  const files = useHall((h) => h.files);
  /* pol: before the first count, the rows that depend on it say … (as 语言 does while it reads), not 0 条 or 已是最新 */
  const known = useHall((h) => h.settled);
  const kept = useKept((k) => k);
  const [asking, setAsking] = useState(false);
  const [pickingSync, setPickingSync] = useState(false);
  // The space is the city's host's word: asked for as 数据 is shown.
  useEffect(() => {
    void readSpace();
  }, [readSpace]);
  const onKeep = async (): Promise<void> => {
    try {
      if (!(await keep())) toast(t("浏览器没有答应，空间不够时它可能清掉这些数据"), true);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  /* pol: the whole line goes to translation, so each language orders it its own way; the amount used stays bold,
     found in the translated line and wrapped there */
  const spaceLine = (used: string, quota: string): ReactNode => {
    const line = t("已用 {used}，共 {quota}", { used, quota });
    const at = line.indexOf(used);
    if (at < 0) return <span className="meta">{line}</span>;
    return (
      <>
        <span className="meta">{line.slice(0, at)}</span>
        <b>{used}</b>
        <span className="meta">{line.slice(at + used.length)}</span>
      </>
    );
  };
  const share = space && space.quota > 0 ? Math.min(100, (space.used / space.quota) * 100) : 0;
  const waiting = [
    d.pending ? t("{n} 条未发送", { n: d.pending }) : "",
    files?.pending ? t("{n} 个文件未发送", { n: files.pending }) : "",
    d.refused ? t("{n} 条被拒绝", { n: d.refused }) : "",
  ].filter(Boolean);
  const sync = waiting.length ? waiting.join(" · ") : t("已是最新");
  const candidates = cities.filter(isSyncCandidate);
  const anchorEntry = syncCity ? cities.find((c) => c.did === syncCity) : undefined;
  const anchorClosed = anchorEntry?.closed !== undefined;
  const canSwitchSync =
    syncCity !== undefined && (anchorClosed ? candidates.length > 0 : syncCity === "" ? candidates.length > 0 : candidates.length > 1);
  const syncSummary = !known
    ? "…"
    : syncCity === ""
      ? t("仅在本机 · 不属于任何城邦")
      : anchorClosed && anchorEntry
        ? t("{city}（已关闭）", { city: anchorEntry.name })
        : anchorEntry
          ? `${anchorEntry.name} · ${sync}`
          : sync;
  return (
    <>
      {space ? (
        <>
          <div className="hl-space">
            <p>{spaceLine(fmt.bytes(space.used), fmt.bytes(space.quota))}</p>
            <span className="hl-meter" role="img" aria-label={`${Math.round(share)}%`}>
              <i style={{ width: `${share}%` }} />
            </span>
          </div>
          <p className="hl-foot">{t("{city} 为每位居民提供 {quota}。", { city, quota: fmt.bytes(space.quota) })}</p>
        </>
      ) : null}
      <ul className="plain set hl-rows">
        <li>
          <span>{words["pol-hall"]("数据舱")}</span>
          <a className="link" href="/settings/vault">
            {words["pol-hall"]("打开数据舱")} ›
          </a>
        </li>
        <li>
          <span>{t("记录")}</span>
          <a className="link" href="/settings/log">
            {known ? t("{n} 条", { n: d.records }) : "…"} ›
          </a>
        </li>
        <li>
          <span>{t("同步")}</span>
          {canSwitchSync ? (
            <span className="links">
              <span className={`meta${d.refused || anchorClosed ? " bad" : ""}`}>{syncSummary}</span>
              <button type="button" className="link" onClick={() => setPickingSync(true)}>
                {t("更换")} ›
              </button>
            </span>
          ) : (
            <span className={`meta${d.refused || anchorClosed ? " bad" : ""}`}>{syncSummary}</span>
          )}
        </li>
        <li>
          <span>{t("从城的服务器找回")}</span>
          <button type="button" className="link" onClick={() => setAsking(true)}>
            {t("找回")} ›
          </button>
        </li>
        <li>
          <span>{t("防止浏览器清除")}</span>
          <button
            type="button"
            role="switch"
            className={`hl-switch${kept?.persisted ? " on" : ""}`}
            aria-checked={!!kept?.persisted}
            aria-label={t("防止浏览器清除")}
            disabled={!kept || kept.persisted === true || !kept.can}
            onClick={() => void onKeep()}
          >
            <i />
          </button>
        </li>
      </ul>
      {signed.length ? (
        <>
          <h3 className="hl-sub">{t("最近签过的")}</h3>
          <ul className="plain set hl-rows">
            {signed.map((r) => (
              <li key={r.type + r.at}>
                {/* pol: named by the app that signs its kind, in the person's language as the workshop says it; the kind's
                    word otherwise (perm.js: every class pol signs has one), and a class no word names as itself, never as
                    其他 (zumind 0166) */}
                <span>{named(r)}</span>
                <span className="meta">{fmt.date(r.at)}</span>
              </li>
            ))}
            <li>
              <a className="link" href="/settings/log">
                {t("全部签名记录…")}
              </a>
            </li>
          </ul>
        </>
      ) : null}
      <Recover open={asking} onOpenChange={setAsking} host={host} recover={recover} toast={toast} t={t} />
      <SyncSheet
        open={pickingSync}
        onOpenChange={setPickingSync}
        syncCity={syncCity}
        cities={cities}
        setSyncCity={setSyncCity}
        words={words}
        toast={toast}
        t={t}
      />
    </>
  );
}

/* 从城的服务器找回：pol's device talks to its city's host, so the sheet names it instead of asking for an address */
function Recover({
  open,
  onOpenChange,
  host,
  recover,
  toast,
  t,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly host: string;
  readonly recover: HallProps["recover"];
  readonly toast: HallProps["toast"];
  readonly t: T;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const close = (): void => {
    setErr("");
    onOpenChange(false);
  };
  const go = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      const r = await recover();
      close();
      const n = r.after - r.before;
      toast(n > 0 ? t("已找回 {n} 条记录", { n }) : t("本机已有这台服务器上的全部记录"));
    } catch (e) {
      setErr((e instanceof Error && e.message) || t("找回失败"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={(on) => (on ? onOpenChange(true) : close())}
      title={t("从城的服务器找回")}
      closeLabel={t("取消")}
      closable={false}
      {...(err ? { error: err } : {})}
      actions={
        <div className="hl-sheet-acts">
          <Button variant="primary" data-yes disabled={busy} onClick={() => void go()}>
            {t("找回")}
          </Button>
          <Button variant="ghost" onClick={close}>
            {t("取消")}
          </Button>
        </div>
      }
    >
      <p className="hl-sheet-meta">{t("将从此服务器获取你的记录")}</p>
      <p className="hl-sheet-mono">{host}</p>
      <p className="hl-sheet-meta">
        {t("和本城的主机再对一遍：本机缺的记录取回来，本机写的、主机还没有的送出去。不删除这台设备上的任何东西。")}
      </p>
    </Sheet>
  );
}
