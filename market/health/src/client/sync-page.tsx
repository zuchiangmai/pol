/* pol: 局域网同步（health/sync，「更多 → 其他设备」进来；the health repo's docs/lan-sync.md §11）。同一个健康账户的设备在同一个
   局域网里直接互传数据：这一页开关同步、暂停后继续、每台设备一行实时状态，第一次同步和对方要删很多时在这里问。
   行来自 lib/health/sync/lan.ts（经 useLan），开关写同步状态（sync-store.ts）。每一句都要和实际做法对得上。 */

import { fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { Wifi } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import type { Deps } from "./deps.ts";
import type { T } from "./face.ts";
import type { PeerRow } from "./lib/health/sync/lan.ts";
import { peerKind } from "./lib/health/sync/names.ts";
import { RowButton, TopBar, useLive } from "./parts.tsx";

function useSyncState(deps: Deps) {
  const [st, setSt] = useState<{ enabled: boolean; paused: boolean } | null>(null);
  const load = useCallback(async () => {
    const s = await deps.sync.state().catch(() => null);
    setSt(s ? { enabled: s.enabled, paused: s.paused } : null);
  }, [deps]);
  useEffect(() => {
    void load();
  }, [load]);
  return { st, load };
}

/** The row in 更多: how sync stands here */
export function SyncRow({ deps, t }: { deps: Deps; t: T }) {
  const live = useLive().useLan((x) => x);
  const up = live.peers.filter((p) => p.state === "up_to_date").length;
  const value =
    live.idle === "off"
      ? t("已关闭")
      : live.idle === "paused"
        ? t("已暂停")
        : live.peers.length
          ? `${fmt.number(up)}/${fmt.number(live.peers.length)}`
          : null;
  return <RowButton icon={<Wifi />} label={t("局域网同步")} value={value} onClick={() => deps.shell.go("health/sync")} />;
}

/** A device as its hello names it: 「Mac 版 Health」, 「网页版 · Chrome」, or the name as sent */
function shownName(t: T, name: string): string {
  const k = peerKind(name);
  if (k.kind === "desktop") return t("{os} 版 Health", { os: k.os });
  if (k.kind === "web") return k.browser ? t("网页版 · {browser}", { browser: k.browser }) : t("网页版");
  return k.name || t("另一台设备");
}

function stateText(t: T, p: PeerRow): string {
  switch (p.state) {
    case "connecting":
      return t("正在连接");
    case "syncing":
      return p.wanted ? t("正在同步 {done}/{all}", { done: fmt.number(p.received ?? 0), all: fmt.number(p.wanted) }) : t("正在同步");
    case "up_to_date":
      return t("已是最新");
    case "partly":
      return p.skipped ? t("部分同步：{n} 项暂时没能合并", { n: fmt.number(p.skipped) }) : t("部分同步");
    case "asking":
      return t("等你确认");
    case "cant_connect":
      return t("连不上");
    case "ended":
      return p.code === "paused" ? t("已暂停") : p.code === "declined" ? t("没有同步") : t("中断了（{code}）", { code: p.code ?? "" });
  }
}

function Peer({ deps, p, t }: { deps: Deps; p: PeerRow; t: T }) {
  const [busy, setBusy] = useState(false);
  const answer = (allow: boolean) => {
    setBusy(true);
    void deps.lan.answer(p.device, allow).finally(() => setBusy(false));
  };
  const q = p.state === "asking" ? p.asking : undefined;
  return (
    <div className="h-sync-peer">
      <p className="h-sync-name">{shownName(t, p.name)}</p>
      <p className="h-m">
        <span>{stateText(t, p)}</span>
        {p.last_synced ? <span>{t("上次同步 {when}", { when: fmt.dateTime(p.last_synced) })}</span> : null}
      </p>
      {q?.ask === "join" ? (
        <div className="h-sync-ask">
          <p>{t("第一次和这台设备同步：两台的数据会合在一起，以后每次在同一个网络里都会自动同步。")}</p>
          <div className="h-actions">
            <Button disabled={busy} onClick={() => answer(true)}>
              {t("同步")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => answer(false)}>
              {t("这次不要")}
            </Button>
          </div>
        </div>
      ) : null}
      {q?.ask === "erase" ? (
        <div className="h-sync-ask">
          <p>
            {t("对方删除了 {imports} 次导入，共 {rows} 条数据。同步后这台也会删除。", {
              imports: fmt.number(q.imports),
              rows: fmt.number(q.rows),
            })}
          </p>
          <div className="h-actions">
            <Button disabled={busy} onClick={() => answer(true)}>
              {t("一起删除")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => answer(false)}>
              {t("暂不同步")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function idleText(t: T, why: string | undefined): string | undefined {
  if (why === "no_account") return t("这台设备还没有健康身份。在「更多 → 连接其他设备」里连接你之前的设备后就能同步");
  if (why === "other_tab") return t("另一个标签页在同步");
  return undefined;
}

export function SyncPage({ deps, back, t }: { deps: Deps; back: () => void; t: T }) {
  const live = useLive().useLan((x) => x);
  const { st, load } = useSyncState(deps);
  const id = useId();
  const set = async (fn: (s: { enabled: boolean; paused: boolean }) => void) => {
    await deps.sync.update(fn);
    await load();
    deps.lan.refresh();
  };
  const idle = idleText(t, live.idle);
  return (
    <div className="h-page h-sync">
      <TopBar title={t("局域网同步")} back="page" onBack={back} t={t} />
      <div className="h-sync-on">
        <label htmlFor={id}>{t("在这个网络上同步")}</label>
        <Switch
          id={id}
          checked={st?.enabled ?? true}
          disabled={!st}
          onCheckedChange={(on) =>
            void set((s) => {
              s.enabled = on;
            })
          }
        />
      </div>
      {st?.paused ? (
        <div className="h-sync-ask">
          <p>{t("同步已暂停：上次另一台设备删除了很多数据，你选了暂不同步。")}</p>
          <Button
            onClick={() =>
              void set((s) => {
                s.paused = false;
              })
            }
          >
            {t("继续同步")}
          </Button>
        </div>
      ) : null}
      {idle ? <p className="h-note">{idle}</p> : null}
      {live.clock_off ? (
        <p className="h-note" data-tone="warn">
          {t("这台设备的时钟和其他设备差了两分钟以上，同步连不上。请校准时间。")}
        </p>
      ) : null}
      {st?.enabled && !st.paused ? (
        <ul className="h-rows" aria-label={t("其他设备")}>
          {live.peers.map((p) => (
            <li key={p.device}>
              <Peer deps={deps} p={p} t={t} />
            </li>
          ))}
        </ul>
      ) : null}
      {st?.enabled && !st.paused && !live.peers.length && !idle ? (
        <p className="h-note">{t("同一个网络里还没有找到你的其他设备")}</p>
      ) : null}
      <p className="h-note">{t("已经连接过的设备在同一个局域网内打开健康页面后会自动同步数据。")}</p>
    </div>
  );
}
