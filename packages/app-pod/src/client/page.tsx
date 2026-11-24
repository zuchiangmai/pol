// The words of `t`: pol-pod.
// Pure React view for @pol/app-pod: visualizes 3 privacy rings (`device`, `self`,
// `public`), decoupled domain assets & orphaned data, local media cache, multi-city
// mirrors, `.car` export/import, and Logseq-style live local folder sync.

import { fmt } from "@pol/ui/helpers";
import { Sigil } from "@pol/ui-kit/figures";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ChangeEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { PodCheckResult, PodDomain, PodMediaItem, PodMediaSummary, PodSnapshot } from "../model.ts";
import type { PodProps, PodTab, PodTextDump } from "./face.ts";
import { ExportSheet, ImportSheet, InspectSheet, VerifySheet } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./pod.css";

type T = PodProps["t"];

export function PodPage(props: PodProps): ReactNode {
  const {
    renderFactorySlot,
    usePod,
    useFolder,
    usePersisted,
    useLink,
    useFile,
    useStore,
    actions,
    readHostSpace,
    recoverFromHost,
    pinMissingFiles,
    syncPortableToCity,
    clearLocalType,
    inspectRecord,
    verifyAll,
    requestPersist,
    exportCarFile,
    exportReadableFile,
    importFile,
    connectFolder,
    reconnectFolder,
    syncFolderNow,
    disconnectFolder,
    copyText,
    toast,
    t,
  } = props;

  const snap = usePod((s) => s);
  const folder = useFolder((f) => f);
  const persisted = usePersisted((p) => p);
  const offline = useLink((link) => link === "down");
  const tab = useStore((s) => s.tab);
  const reachFilter = useStore((s) => s.reachFilter);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [importCandidate, setImportCandidate] = useState<File | null>(null);
  const [inspectData, setInspectData] = useState<{ readonly title: string; readonly text: string } | null>(null);
  const [verifyResult, setVerifyResult] = useState<PodCheckResult | null>(null);
  const [busyAction, setBusyAction] = useState("");

  useEffect(() => {
    void readHostSpace();
  }, [readHostSpace]);

  const totalLocalBytes = snap.rings.device.totalBytes + snap.rings.self.cipherBytes + snap.rings.public.bytes + snap.media.cachedBytes;

  const orphanCount = useMemo(() => snap.domains.filter((d) => d.orphaned).length, [snap.domains]);

  const filteredDomains = useMemo(() => {
    if (reachFilter === "") return snap.domains;
    if (reachFilter === "orphan") return snap.domains.filter((d) => d.orphaned);
    return snap.domains.filter((d) => d.reach === reachFilter);
  }, [snap.domains, reachFilter]);

  const maxMonth = useMemo(() => Math.max(1, ...snap.timeline.map((b) => b.count)), [snap.timeline]);

  const onPickFile = (e: ChangeEvent<HTMLInputElement>): void => {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (picked) setImportCandidate(picked);
  };

  const onVerify = async (): Promise<void> => {
    setBusyAction("verify");
    try {
      setVerifyResult(await verifyAll());
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyAction("");
    }
  };

  const onPinAll = async (): Promise<void> => {
    setBusyAction("pin");
    try {
      const res = await pinMissingFiles();
      toast(
        res.stillMissing === 0
          ? t("已拉取 {n} 个缺失文件，所有附件均已存入本机", { n: res.fetched })
          : t("已拉取 {n} 个文件，仍有 {m} 个待联网拉取", { n: res.fetched, m: res.stillMissing }),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyAction("");
    }
  };

  const onRecover = async (): Promise<void> => {
    setBusyAction("recover");
    try {
      const r = await recoverFromHost();
      const diff = r.after - r.before;
      toast(diff > 0 ? t("已从主机找回 {n} 条记录", { n: diff }) : t("本机已持有主机上的全部记录"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyAction("");
    }
  };

  const onSyncPortable = async (): Promise<void> => {
    setBusyAction("sync");
    try {
      const r = await syncPortableToCity();
      toast(t("已将 {recs} 条可携带记录与 {files} 个文件排入当前城邦同步队列", { recs: r.queuedRecords, files: r.queuedFiles }));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyAction("");
    }
  };

  const onPersist = async (): Promise<void> => {
    const ok = await requestPersist();
    toast(ok ? t("已开启浏览器持久存储保护") : t("浏览器暂未授予持久存储保护"), !ok);
  };

  const openInspect = async (id: string, label: string): Promise<void> => {
    const doc = await inspectRecord(id);
    if (doc !== undefined) {
      setInspectData({ title: label, text: JSON.stringify(doc, null, 2) });
    }
  };

  const onDump = (dump: PodTextDump): void => {
    setInspectData({ title: dump.name, text: dump.text });
  };

  return (
    <div className="kiln-shell">
      {renderFactorySlot("city.bar", { title: "Pod", picture: { art: "seal" } })}
      {renderFactorySlot("city.line", {})}
      <div className="pod-page">
        <section className="pod-hero">
          <div className="pod-hero-who">
            {snap.me !== "" ? <Sigil value={snap.me} size={48} /> : null}
            <div className="pod-hero-text">
              <h2>{t("个人数据舱（Pod）")}</h2>
              <p>{snap.me !== "" ? snap.me : t("本机离线模式（未解锁身份密钥）")}</p>
              <div className="pod-badges">
                <span className="pod-badge ok">{t("本机总落盘 {size}", { size: fmt.bytes(totalLocalBytes) })}</span>
                <span className={`pod-badge${persisted.persisted ? " ok" : ""}`}>
                  {persisted.persisted ? t("浏览器防清除已锁存") : t("存储保护未开启")}
                </span>
                {orphanCount > 0 ? <span className="pod-badge warn">{t("{n} 类无应用挂载数据完好保留", { n: orphanCount })}</span> : null}
              </div>
            </div>
          </div>
          <div className="pod-hero-actions">
            <button type="button" className="btn primary" onClick={() => setExportOpen(true)}>
              {t("导出 .car")}
            </button>
            <button type="button" className="btn" onClick={() => fileInputRef.current?.click()}>
              {t("导入 .car")}
            </button>
            <button type="button" className="btn" disabled={busyAction === "verify"} onClick={() => void onVerify()}>
              {t("重验签名")}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".car,.json,application/octet-stream,application/json"
              hidden
              onChange={onPickFile}
            />
          </div>
        </section>

        {/* Logseq-style Live Local Folder Sync bar */}
        <section className="pod-folder-bar" aria-label={t("本地文件夹实时镜像")}>
          <div className="pod-folder-info">
            <b>
              {folder.status === "active"
                ? t("已连接本地文件夹：{name}", { name: folder.folderName })
                : folder.status === "needs-permission"
                  ? t("本地文件夹待恢复授权：{name}", { name: folder.folderName })
                  : t("连接本地磁盘文件夹（实时双向镜像）")}
            </b>
            <span>
              {folder.status === "active"
                ? t("已实时镜像 {n} 个文件（pod.car + 可读目录）{when}", {
                    n: folder.fileCount,
                    when: folder.lastSyncedAt ? ` · ${fmt.stamp(folder.lastSyncedAt)}` : "",
                  })
                : folder.status === "syncing"
                  ? t("正在读写本地磁盘目录…")
                  : folder.error
                    ? folder.error
                    : folder.supported
                      ? t("授权一个电脑文件夹后，每次数据改动自动写入 pod.car 与可读 JSON/原图，亦可通过网盘或 Git 跨机同步。")
                      : t("当前浏览器不支持目录直连 API，请通过上方 .car 文件导入与导出。")}
            </span>
          </div>
          <div className="pod-folder-btns">
            {folder.status === "idle" && folder.supported ? (
              <button
                type="button"
                className="btn"
                onClick={() => void connectFolder().catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))}
              >
                {t("选择本地文件夹")}
              </button>
            ) : null}
            {folder.status === "needs-permission" ? (
              <button
                type="button"
                className="btn primary"
                onClick={() => void reconnectFolder().catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))}
              >
                {t("恢复读写授权")}
              </button>
            ) : null}
            {folder.status === "active" ? (
              <>
                <button type="button" className="btn" onClick={() => void syncFolderNow()}>
                  {t("立即同步")}
                </button>
                <button type="button" className="link" onClick={() => void disconnectFolder()}>
                  {t("断开")}
                </button>
              </>
            ) : null}
          </div>
        </section>

        <nav className="pod-tabs" aria-label={t("数据视图")}>
          {(
            [
              ["overview", t("三圈主权总览")],
              ["domains", t("分类数据（{n}）", { n: snap.domains.length })],
              ["media", t("多媒体文件（{n}）", { n: snap.media.totalReferenced })],
              ["cities", t("多城与本机同步")],
            ] as readonly [PodTab, string][]
          ).map(([key, label]) => (
            <button key={key} type="button" className={`pod-tab${tab === key ? " active" : ""}`} onClick={() => actions.setTab(key)}>
              {label}
            </button>
          ))}
        </nav>

        {tab === "overview" ? (
          <OverviewPane
            snap={snap}
            maxMonth={maxMonth}
            persisted={persisted.persisted === true}
            canPersist={persisted.can}
            onPersist={onPersist}
            goTab={actions.setTab}
            t={t}
          />
        ) : null}

        {tab === "domains" ? (
          <DomainsPane
            domains={filteredDomains}
            reachFilter={reachFilter}
            setFilter={actions.setReachFilter}
            onInspect={openInspect}
            onClearLocal={async (space, type) => {
              const removed = await clearLocalType(space, type);
              toast(t("已清理 {n} 项本机残留数据", { n: removed }));
            }}
            t={t}
          />
        ) : null}

        {tab === "media" ? (
          <MediaPane media={snap.media} offline={offline} busy={busyAction === "pin"} useFile={useFile} onPinAll={onPinAll} t={t} />
        ) : null}

        {tab === "cities" ? (
          <CitiesPane snap={snap} offline={offline} busyAction={busyAction} onRecover={onRecover} onSyncPortable={onSyncPortable} t={t} />
        ) : null}
      </div>

      <ExportSheet
        open={exportOpen}
        onOpenChange={setExportOpen}
        seals={snap.seals}
        exportCarFile={exportCarFile}
        exportReadableFile={exportReadableFile}
        onDump={onDump}
        toast={toast}
        t={t}
      />
      <ImportSheet
        open={importCandidate !== null}
        file={importCandidate}
        onOpenChange={(next) => {
          if (!next) setImportCandidate(null);
        }}
        importFile={importFile}
        toast={toast}
        t={t}
      />
      <InspectSheet
        open={inspectData !== null}
        title={inspectData?.title ?? ""}
        content={inspectData?.text ?? ""}
        onOpenChange={(next) => {
          if (!next) setInspectData(null);
        }}
        copyText={copyText}
        toast={toast}
        t={t}
      />
      <VerifySheet
        open={verifyResult !== null}
        result={verifyResult}
        onOpenChange={(next) => {
          if (!next) setVerifyResult(null);
        }}
        t={t}
      />
    </div>
  );
}

function OverviewPane({
  snap: s,
  maxMonth,
  persisted,
  canPersist,
  onPersist,
  goTab,
  t,
}: {
  readonly snap: PodSnapshot;
  readonly maxMonth: number;
  readonly persisted: boolean;
  readonly canPersist: boolean;
  readonly onPersist: () => Promise<void>;
  readonly goTab: (tab: PodTab) => void;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <div className="pod-rings">
        <article className="pod-ring-card">
          <div className="pod-ring-head">
            <b>{t("本机独享（ctx.data）")}</b>
            <span className="pod-ring-tag device">{t("服务器 0 字节")}</span>
          </div>
          <div className="pod-ring-num">{t("{n} 项", { n: s.rings.device.totalItems })}</div>
          <p className="pod-ring-sub">
            {t("跨 {spaces} 个隔离空间 · AES-GCM 本机加密 · {size}", {
              spaces: s.rings.device.spaces.length,
              size: fmt.bytes(s.rings.device.totalBytes),
            })}
          </p>
          <ul className="pod-slot-list">
            {s.rings.device.spaces.map((sp) => (
              <li key={sp.space} className="pod-slot-item">
                <b>{sp.space}</b>
                <span className="pod-slot-meta">
                  {t("{types} 类 · {items} 项 · {size}", { types: sp.types, items: sp.items, size: fmt.bytes(sp.bytes) })}
                </span>
              </li>
            ))}
          </ul>
        </article>

        <article className="pod-ring-card">
          <div className="pod-ring-head">
            <b>{t("本人私密（me/box）")}</b>
            <span className="pod-ring-tag self">{t("端到端自封")}</span>
          </div>
          <div className="pod-ring-num">{t("{n} 格", { n: s.rings.self.slots.length })}</div>
          <p className="pod-ring-sub">
            {t("共 {recs} 版记录 · 主机仅见 {size} 密文块", {
              recs: s.rings.self.records,
              size: fmt.bytes(s.rings.self.cipherBytes),
            })}
          </p>
          <ul className="pod-slot-list">
            {s.rings.self.slots.map((slot) => (
              <li key={slot.key} className="pod-slot-item">
                <b>{slot.label}</b>
                <div>{slot.preview}</div>
                <span className="pod-slot-meta">
                  {t("主机仅见 {kib} KiB 填充密文 · {v} 个版本", { kib: slot.paddedKiB, v: slot.versions })}
                </span>
              </li>
            ))}
          </ul>
        </article>

        <article className="pod-ring-card">
          <div className="pod-ring-head">
            <b>{t("公开签名（Ed25519）")}</b>
            <span className="pod-ring-tag public">{t("全网可自证")}</span>
          </div>
          <div className="pod-ring-num">{t("{n} 条", { n: s.rings.public.mine + s.rings.public.v02Mine })}</div>
          <p className="pod-ring-sub">
            {t("当前有效状态 {active} 项 · 历史演进 {hist} 版 · {size}", {
              active: s.rings.public.activePaths,
              hist: s.rings.public.historyVersions,
              size: fmt.bytes(s.rings.public.bytes),
            })}
          </p>
          <div className="pod-slot-item">
            <span className="pod-slot-meta">
              {t("另缓存本城他人记录 {others} 条 · 旧版认领 {v02} 条", {
                others: s.rings.public.others,
                v02: s.rings.public.v02Mine,
              })}
            </span>
          </div>
        </article>
      </div>

      {s.timeline.length > 0 ? (
        <>
          <h3 className="pod-section-title">{t("签名与创作时间线")}</h3>
          <div className="pod-timeline" role="img" aria-label={t("按月签名记录统计")}>
            {s.timeline.map((b) => (
              <div key={b.month} className="pod-bar-col" title={`${b.month}: ${b.count}`}>
                <span className="pod-bar-label">{b.count}</span>
                <div className="pod-bar-fill" style={{ height: `${Math.max(8, Math.round((b.count / maxMonth) * 52))}px` }} />
                <span className="pod-bar-label">{b.month.slice(2)}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}

      <h3 className="pod-section-title">
        <span>{t("本机主权保障")}</span>
        <a className="link" href="/settings/log">
          {t("打开底层签名账本 ›")}
        </a>
      </h3>
      <ul className="pod-cities-list">
        <li className="pod-city-row">
          <div>
            <b>{t("防止浏览器自动清理本机存储")}</b>
            <div className="pod-slot-meta">{t("请求浏览器将 IndexedDB 标记为持久存储，避免磁盘紧张时回收你的密钥与记录。")}</div>
          </div>
          <button type="button" className="btn" disabled={persisted || !canPersist} onClick={() => void onPersist()}>
            {persisted ? t("已开启保护") : t("开启持久保护")}
          </button>
        </li>
        <li className="pod-city-row">
          <div>
            <b>{t("多媒体文件本地完整度")}</b>
            <div className="pod-slot-meta">
              {t("已缓存 {cached}/{total} 个附件（{size}）", {
                cached: s.media.cachedCount,
                total: s.media.totalReferenced,
                size: fmt.bytes(s.media.cachedBytes),
              })}
            </div>
          </div>
          <button type="button" className="link" onClick={() => goTab("media")}>
            {t("查看附件柜 ›")}
          </button>
        </li>
      </ul>
    </>
  );
}

function DomainsPane({
  domains,
  reachFilter,
  setFilter,
  onInspect,
  onClearLocal,
  t,
}: {
  readonly domains: readonly PodDomain[];
  readonly reachFilter: "" | "device" | "self" | "public" | "orphan";
  readonly setFilter: (f: "" | "device" | "self" | "public" | "orphan") => void;
  readonly onInspect: (id: string, title: string) => Promise<void>;
  readonly onClearLocal: (space: string, type: string) => Promise<void>;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <fieldset className="pod-filters" aria-label={t("按圈层筛选")}>
        {(
          [
            ["", t("全部")],
            ["device", t("本机独享")],
            ["public", t("公开签名")],
            ["orphan", t("无应用挂载（孤儿数据）")],
          ] as const
        ).map(([val, label]) => (
          <button key={val || "all"} type="button" className={`pod-chip${reachFilter === val ? " on" : ""}`} onClick={() => setFilter(val)}>
            {label}
          </button>
        ))}
      </fieldset>
      {domains.length === 0 ? (
        <p className="pod-ring-sub">{t("当前筛选下暂无数据。")}</p>
      ) : (
        <div className="pod-domains">
          {domains.map((d) => (
            <article key={d.id} className={`pod-domain-card${d.orphaned ? " orphan" : ""}`}>
              <div className="pod-domain-top">
                <b>{d.word}</b>
                <span className="pod-domain-type">{d.space ? `${d.space}:${d.type}` : d.type}</span>
              </div>
              <p className="pod-ring-sub">
                {t("{count} 项有效 · 共 {ver} 版 · {size}", {
                  count: d.count,
                  ver: d.versions,
                  size: fmt.bytes(d.bytes),
                })}
                {d.appTitle ? ` · ${d.appTitle}` : ""}
              </p>
              {d.orphaned ? (
                <div className="pod-orphan-note">
                  {t("应用未安装或已停用，数据独立保存在 Pod 中")}
                  {d.reach === "device" && d.space !== undefined ? (
                    <>
                      {" · "}
                      <button type="button" className="link" onClick={() => void onClearLocal(d.space ?? "", d.type)}>
                        {t("清理残留")}
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
              {d.samples.length > 0 ? (
                <ul className="pod-sample-list">
                  {d.samples.map((s) => (
                    <li key={s.id}>
                      <button type="button" className="link" onClick={() => void onInspect(s.id, `${d.word} · ${s.title}`)}>
                        {s.title}
                      </button>
                      <span className="pod-slot-meta">
                        <Unsent pending={s.pending} /> {s.at ? fmt.date(s.at) : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </>
  );
}

function MediaCard({ item, useFile, t }: { readonly item: PodMediaItem; readonly useFile: PodProps["useFile"]; readonly t: T }): ReactNode {
  const url = useFile(item.cid, item.mime);
  const isImage = item.mime.startsWith("image/");
  const isAudio = item.mime.startsWith("audio/");
  return (
    <div className="pod-media-card">
      {isImage && url ? (
        <img className="pod-media-thumb" src={url} alt={item.word} />
      ) : isAudio && url ? (
        <div className="pod-media-placeholder">
          <audio controls src={url} style={{ width: "100%" }}>
            <track kind="captions" />
          </audio>
        </div>
      ) : (
        <div className="pod-media-placeholder">{item.mime}</div>
      )}
      <b>{item.word}</b>
      <span className="pod-slot-meta">
        {fmt.bytes(item.size)} · {item.local ? t("已存本机") : t("仅在主机")}
      </span>
    </div>
  );
}

function MediaPane({
  media,
  offline,
  busy,
  useFile,
  onPinAll,
  t,
}: {
  readonly media: PodMediaSummary;
  readonly offline: boolean;
  readonly busy: boolean;
  readonly useFile: PodProps["useFile"];
  readonly onPinAll: () => Promise<void>;
  readonly t: T;
}): ReactNode {
  return (
    <>
      <div className="pod-city-row" style={{ marginBottom: 14 }}>
        <div>
          <b>
            {t("共引用 {total} 个文件 · 本机已存 {cached} 个（{size}）", {
              total: media.totalReferenced,
              cached: media.cachedCount,
              size: fmt.bytes(media.cachedBytes),
            })}
          </b>
          <div className="pod-slot-meta">
            {media.missingCount > 0
              ? t("尚有 {n} 个文件未缓存到本机，拉取后导出 .car 可完整带走。", { n: media.missingCount })
              : t("你所有记录引用的文件每一字节均已保存在这台设备上。")}
          </div>
        </div>
        {media.missingCount > 0 ? (
          <button type="button" className="btn primary" disabled={offline || busy} onClick={() => void onPinAll()}>
            {offline ? t("拉取缺失附件 · 要联网") : t("全量拉取到本机（{n}）", { n: media.missingCount })}
          </button>
        ) : null}
      </div>
      {media.items.length === 0 ? (
        <p className="pod-ring-sub">{t("暂无记录引用的多媒体文件。")}</p>
      ) : (
        <div className="pod-media-grid">
          {media.items.map((item) => (
            <MediaCard key={item.cid} item={item} useFile={useFile} t={t} />
          ))}
        </div>
      )}
    </>
  );
}

function CitiesPane({
  snap,
  offline,
  busyAction,
  onRecover,
  onSyncPortable,
  t,
}: {
  readonly snap: PodSnapshot;
  readonly offline: boolean;
  readonly busyAction: string;
  readonly onRecover: () => Promise<void>;
  readonly onSyncPortable: () => Promise<void>;
  readonly t: T;
}): ReactNode {
  return (
    <>
      {snap.hostSpace ? (
        <div className="pod-city-row" style={{ marginBottom: 14 }}>
          <div>
            <b>
              {t("{city} 主机配额：已用 {used} / {quota}", {
                city: snap.hostSpace.city,
                used: fmt.bytes(snap.hostSpace.used),
                quota: fmt.bytes(snap.hostSpace.quota),
              })}
            </b>
            <div className="pod-slot-meta">{snap.hostSpace.host}</div>
          </div>
          <div className="pod-folder-btns">
            <button type="button" className="btn" disabled={offline || busyAction === "recover"} onClick={() => void onRecover()}>
              {offline ? t("从主机找回 · 要联网") : t("从主机找回")}
            </button>
            <button type="button" className="btn" disabled={offline || busyAction === "sync"} onClick={() => void onSyncPortable()}>
              {offline ? t("同步可携带记录 · 要联网") : t("同步可携带记录至本城")}
            </button>
          </div>
        </div>
      ) : (
        <div className="pod-city-row" style={{ marginBottom: 14 }}>
          <div>
            <b>{t("与当前城邦主机对齐")}</b>
            <div className="pod-slot-meta">
              {t("仅无 to 的个人记录（如 me/box）与写给当前城邦的记录会投递给本城主机，其他城邦记录仅存本机。")}
            </div>
          </div>
          <div className="pod-folder-btns">
            <button type="button" className="btn" disabled={offline || busyAction === "recover"} onClick={() => void onRecover()}>
              {offline ? t("从主机找回 · 要联网") : t("从主机找回")}
            </button>
            <button type="button" className="btn" disabled={offline || busyAction === "sync"} onClick={() => void onSyncPortable()}>
              {offline ? t("同步可携带记录 · 要联网") : t("同步可携带记录至本城")}
            </button>
          </div>
        </div>
      )}

      <ul className="pod-cities-list">
        {snap.cities.map((c) => (
          <li key={c.did || "personal"} className="pod-city-row">
            <div>
              <b>{c.personal ? t("个人随身记录（无 to 城邦绑定）") : c.name}</b>
              <div className="pod-slot-meta">
                {c.personal
                  ? t("随身跨城同步（如 me/box 等）")
                  : c.shown
                    ? t("当前城邦同步副本{host}", { host: c.host ? ` · ${c.host}` : "" })
                    : t("其他城邦历史记录 · 仅保存在本机")}
              </div>
            </div>
            <span className="pod-badge">
              {t("{n} 条", { n: c.count })}
              {c.pending > 0 ? ` · ${t("{n} 待发", { n: c.pending })}` : ""}
              {c.refused > 0 ? ` · ${t("{n} 被拒", { n: c.refused })}` : ""}
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
