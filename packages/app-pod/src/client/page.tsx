// The words of `t`: pol-pod.
// Minimalist master-detail view for @pol/app-pod:
// - Desktop (>= 760px): left directory sidebar + right item list / media grid.
// - Mobile (< 760px): 2-step drill-in (Directory -> `<- Pod` Item list).
// - Exception-only badges (`仅此设备`, `加密`, `未安装`, `未发送`).

import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import {
  Activity,
  Archive,
  Calendar,
  ChevronLeft,
  ChevronRight,
  FileAudio,
  FileText,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LayoutGrid,
  MapPin,
  Mic,
} from "lucide-react";
import { type ChangeEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { PodEntryDetail, PodEntryItem, PodGroup, PodGroupIcon, PodMediaItem } from "../model.ts";
import type { PodProps, PodTextDump } from "./face.ts";
import { DiskSheet, ExportSheet, ImportSheet, InspectSheet, shortDate } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./pod.css";

type T = PodProps["t"];

function shortDid(did: string): string {
  if (did.length <= 20) return did;
  return `${did.slice(0, 11)}…${did.slice(-4)}`;
}

function mediaExt(mime: string): string {
  const clean = (mime.split(";")[0] ?? "").trim().toLowerCase();
  const map: Readonly<Record<string, string>> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "audio/mpeg": "mp3",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/mp4": "m4a",
    "video/mp4": "mp4",
    "application/pdf": "pdf",
  };
  return map[clean] ?? "bin";
}

function GroupGlyph({ icon }: { readonly icon: PodGroupIcon }): ReactNode {
  switch (icon) {
    case "doc":
      return <FileText size={16} aria-hidden="true" />;
    case "cal":
      return <Calendar size={16} aria-hidden="true" />;
    case "mic":
      return <Mic size={16} aria-hidden="true" />;
    case "heart":
      return <Activity size={16} aria-hidden="true" />;
    case "key":
      return <KeyRound size={16} aria-hidden="true" />;
    case "archive":
      return <Archive size={16} aria-hidden="true" />;
    case "layers":
      return <Layers size={16} aria-hidden="true" />;
  }
}

function translateGroupName(g: PodGroup, t: T): string {
  if (g.id === "space:health") return t("健康");
  if (g.id === "space:personal") return t("本地数据");
  if (g.id === "self:box") return t("应用与设置");
  return g.name;
}

function groupBadgeLabel(badge: PodGroup["badge"], t: T): string {
  if (badge === "uninstalled") return t("未安装");
  if (badge === "device") return t("仅此设备");
  if (badge === "encrypted") return t("加密");
  return "";
}

function entryBadgeLabel(item: PodEntryItem, t: T): string {
  if (item.badge === "device") return t("仅此设备");
  if (item.badge === "encrypted") return t("加密");
  if (item.badge === "foreign") {
    return item.foreignCityName ? t("{city} · 仅此设备", { city: item.foreignCityName }) : t("仅此设备");
  }
  return "";
}

export function PodPage(props: PodProps): ReactNode {
  const {
    renderFactorySlot,
    usePod,
    useFolder,
    useLink,
    useFile,
    useStore,
    actions,
    go,
    readHostSpace,
    pinMissingFiles,
    inspectEntry,
    previewFile,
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
  const offline = useLink((link) => link === "down");
  const rawNav = useStore((s) => s.nav);
  const mobileIn = useStore((s) => s.mobileIn);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [diskOpen, setDiskOpen] = useState(false);
  const [importCandidate, setImportCandidate] = useState<File | null>(null);
  const [inspectDetail, setInspectDetail] = useState<PodEntryDetail | null>(null);
  const [busyPin, setBusyPin] = useState(false);

  useEffect(() => {
    void readHostSpace();
  }, [readHostSpace]);

  const mediaBytes = snap.media.cachedBytes;
  const recordBytes = snap.rings.public.bytes + snap.rings.self.cipherBytes;
  const deviceBytes = snap.rings.device.totalBytes;
  const totalBytes = mediaBytes + recordBytes + deviceBytes;
  const totalItems = snap.entries.length;
  const isEmpty = totalItems === 0 && snap.media.items.length === 0;

  const cityNavRows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of snap.entries) {
      if (entry.cityDid !== "") counts.set(entry.cityDid, (counts.get(entry.cityDid) ?? 0) + 1);
    }
    return snap.cities
      .filter((c) => !c.personal && (counts.get(c.did) ?? 0) > 0)
      .map((c) => ({
        id: `city:${c.did}`,
        did: c.did,
        name: c.name,
        count: counts.get(c.did) ?? 0,
        localOnly: c.localOnly,
      }));
  }, [snap.cities, snap.entries]);

  const activeNav = useMemo(() => {
    if (rawNav === "all" || rawNav === "media") return rawNav;
    if (snap.groups.some((g) => g.id === rawNav)) return rawNav;
    if (cityNavRows.some((c) => c.id === rawNav)) return rawNav;
    return "all";
  }, [rawNav, snap.groups, cityNavRows]);

  const activeNavTitle = useMemo(() => {
    if (activeNav === "all") return t("全部");
    if (activeNav === "media") return t("照片与音频");
    const g = snap.groups.find((x) => x.id === activeNav);
    if (g) return translateGroupName(g, t);
    const c = cityNavRows.find((x) => x.id === activeNav);
    return c ? c.name : t("全部");
  }, [activeNav, snap.groups, cityNavRows, t]);

  const filteredEntries = useMemo(() => {
    if (activeNav === "all") return snap.entries;
    if (activeNav.startsWith("city:")) {
      const targetDid = activeNav.slice(5);
      return snap.entries.filter((e) => e.cityDid === targetDid);
    }
    return snap.entries.filter((e) => e.groupId === activeNav);
  }, [activeNav, snap.entries]);

  const sampleTypePath = useMemo(() => {
    const firstRecord = snap.domains.find((d) => d.reach === "public" && d.type.includes("/"));
    return firstRecord ? firstRecord.type : "garden/page";
  }, [snap.domains]);

  const onPickFile = (e: ChangeEvent<HTMLInputElement>): void => {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = "";
    if (picked) setImportCandidate(picked);
  };

  const onCopyDid = async (): Promise<void> => {
    if (!snap.me) return;
    const ok = await copyText(snap.me);
    toast(ok ? t("已复制") : t("复制失败"), !ok);
  };

  const openEntry = async (id: string): Promise<void> => {
    const detail = await inspectEntry(id);
    if (detail) setInspectDetail(detail);
  };

  const onDump = (dump: PodTextDump): void => {
    setInspectDetail({
      id: "dump",
      ref: dump.name,
      title: dump.name,
      at: 0,
      bytes: dump.text.length,
      rows: [],
      json: dump.text,
    });
  };

  const onPinMissing = async (): Promise<void> => {
    setBusyPin(true);
    try {
      const res = await pinMissingFiles();
      toast(res.fetched > 0 ? t("已下载 {n} 个文件", { n: res.fetched }) : t("暂无可下载文件"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyPin(false);
    }
  };

  const diskDotClass =
    folder.status === "active"
      ? "pod-dot-ind on"
      : folder.status === "needs-permission" || folder.status === "syncing"
        ? "pod-dot-ind warn"
        : "pod-dot-ind";

  return (
    <div className="pod-frame">
      {renderFactorySlot("city.bar", { title: "Pod", picture: { art: "seal" } })}
      {renderFactorySlot("city.line", {})}

      <div className="pod-page">
        {/* 顶栏：数量体积 + DID + 本机磁盘/导入/导出 */}
        <header className="pod-top" data-mobile-hide={mobileIn && !isEmpty ? "true" : "false"}>
          <div className="pod-top-row">
            <div className="pod-summary">
              <span className="pod-summary-main pod-num">
                {isEmpty ? t("0 项") : `${t("{n} 项", { n: totalItems })} · ${fmt.bytes(totalBytes)}`}
              </span>
              {snap.me !== "" ? (
                <button type="button" className="pod-did-btn" title={snap.me} aria-label={t("复制 DID")} onClick={() => void onCopyDid()}>
                  {shortDid(snap.me)}
                </button>
              ) : null}
            </div>

            <div className="pod-actions">
              {folder.supported ? (
                <button type="button" className="pod-btn" onClick={() => setDiskOpen(true)}>
                  <i className={diskDotClass} aria-hidden="true" />
                  <span>{t("本机磁盘")}</span>
                </button>
              ) : null}
              <button type="button" className="pod-btn" onClick={() => fileInputRef.current?.click()}>
                {t("导入")}
              </button>
              <button type="button" className="pod-btn primary" disabled={isEmpty} onClick={() => setExportOpen(true)}>
                {t("导出")}
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".car,.json,application/octet-stream,application/json"
                hidden
                onChange={onPickFile}
              />
            </div>
          </div>

          {!isEmpty && totalBytes > 0 ? (
            <div className="pod-meter">
              <div className="pod-meter-track" role="img" aria-label={t("存储占用")}>
                {mediaBytes > 0 ? <i className="pod-seg seg-1" style={{ flexGrow: Math.max(1, mediaBytes) }} /> : null}
                {recordBytes > 0 ? <i className="pod-seg seg-2" style={{ flexGrow: Math.max(1, recordBytes) }} /> : null}
                {deviceBytes > 0 ? <i className="pod-seg seg-3" style={{ flexGrow: Math.max(1, deviceBytes) }} /> : null}
              </div>
              <div className="pod-meter-legend pod-num">
                <span>
                  <b className="pod-leg-dot seg-1" />
                  {t("照片与音频")} {fmt.bytes(mediaBytes)}
                </span>
                <span>
                  <b className="pod-leg-dot seg-2" />
                  {t("记录")} {fmt.bytes(recordBytes)}
                </span>
                <span>
                  <b className="pod-leg-dot seg-3" />
                  {t("仅此设备")} {fmt.bytes(deviceBytes)}
                </span>
              </div>
            </div>
          ) : null}
        </header>

        {isEmpty ? (
          <div className="pod-empty">
            <div className="pod-empty-label">{t("暂无数据")}</div>
            <button type="button" className="pod-btn" onClick={() => fileInputRef.current?.click()}>
              {t("导入")}
            </button>
          </div>
        ) : (
          <div className="pod-split" data-mobile-in={mobileIn ? "true" : "false"}>
            {/* 左栏：目录索引 */}
            <aside className="pod-master">
              <nav className="pod-side" aria-label="Pod">
                <div className="pod-side-sec">
                  <SideRow
                    active={activeNav === "all"}
                    icon={<LayoutGrid size={16} aria-hidden="true" />}
                    label={t("全部")}
                    count={totalItems}
                    tag=""
                    onClick={() => actions.pickNav("all")}
                  />
                  <SideRow
                    active={activeNav === "media"}
                    icon={<ImageIcon size={16} aria-hidden="true" />}
                    label={t("照片与音频")}
                    count={snap.media.items.length}
                    tag=""
                    onClick={() => actions.pickNav("media")}
                  />
                </div>

                {snap.groups.length > 0 ? (
                  <div className="pod-side-sec divided">
                    {snap.groups.map((g) => (
                      <SideRow
                        key={g.id}
                        active={activeNav === g.id}
                        icon={<GroupGlyph icon={g.icon} />}
                        label={translateGroupName(g, t)}
                        count={g.count}
                        tag={groupBadgeLabel(g.badge, t)}
                        onClick={() => actions.pickNav(g.id)}
                      />
                    ))}
                  </div>
                ) : null}

                {cityNavRows.length > 0 ? (
                  <div className="pod-side-sec divided">
                    {cityNavRows.map((c) => (
                      <SideRow
                        key={c.id}
                        active={activeNav === c.id}
                        icon={<MapPin size={16} aria-hidden="true" />}
                        label={c.name}
                        count={c.count}
                        tag={c.localOnly ? t("仅此设备") : ""}
                        onClick={() => actions.pickNav(c.id)}
                      />
                    ))}
                  </div>
                ) : null}

                <div className="pod-side-foot divided">
                  <button type="button" className="pod-log-link" onClick={() => go("/settings/log")}>
                    {t("签名记录")} ›
                  </button>
                </div>
              </nav>
            </aside>

            {/* 右栏：条目列表 / 照片与音频网格 */}
            <section className="pod-detail">
              <div className="pod-mobile-head">
                <button type="button" className="pod-back-btn" onClick={() => actions.backToIndex()}>
                  <ChevronLeft size={15} aria-hidden="true" />
                  <span>Pod</span>
                </button>
                <span className="pod-mobile-title">{activeNavTitle}</span>
                <span className="pod-mobile-spacer" aria-hidden="true" />
              </div>

              {activeNav === "media" ? (
                <MediaGrid
                  items={snap.media.items}
                  missingCount={snap.media.missingCount}
                  offline={offline}
                  busy={busyPin}
                  useFile={useFile}
                  onPinMissing={onPinMissing}
                  onOpenRecord={(recordId) => void openEntry(`rec:${recordId}`)}
                  t={t}
                />
              ) : filteredEntries.length > 0 ? (
                <div className="pod-list-box">
                  {filteredEntries.map((item) => {
                    const tag = entryBadgeLabel(item, t);
                    const date = shortDate(item.at);
                    return (
                      <button key={item.id} type="button" className="pod-row-btn" onClick={() => void openEntry(item.id)}>
                        <div className="pod-row-top">
                          <div className="pod-row-title-wrap">
                            <span className="pod-row-title">{item.title}</span>
                            {tag ? <span className="pod-tag">{tag}</span> : null}
                            <Unsent pending={item.pending} />
                          </div>
                          {date ? <span className="pod-row-date pod-num">{date}</span> : null}
                        </div>
                        <div className="pod-row-sub">{item.sub}</div>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="pod-pane-empty">{t("暂无数据")}</div>
              )}
            </section>
          </div>
        )}
      </div>

      <ExportSheet
        open={exportOpen}
        onOpenChange={setExportOpen}
        seals={snap.seals}
        mediaBytes={mediaBytes}
        deviceBytes={deviceBytes}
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
        previewFile={previewFile}
        importFile={importFile}
        toast={toast}
        t={t}
      />
      <DiskSheet
        open={diskOpen}
        onOpenChange={setDiskOpen}
        folder={folder}
        sampleTypePath={sampleTypePath}
        connectFolder={connectFolder}
        reconnectFolder={reconnectFolder}
        syncFolderNow={syncFolderNow}
        disconnectFolder={disconnectFolder}
        toast={toast}
        t={t}
      />
      <InspectSheet
        open={inspectDetail !== null}
        detail={inspectDetail}
        onOpenChange={(next) => {
          if (!next) setInspectDetail(null);
        }}
        copyText={copyText}
        toast={toast}
        t={t}
      />
    </div>
  );
}

function SideRow({
  active,
  icon,
  label,
  count,
  tag,
  onClick,
}: {
  readonly active: boolean;
  readonly icon: ReactNode;
  readonly label: string;
  readonly count: number;
  readonly tag: string;
  readonly onClick: () => void;
}): ReactNode {
  return (
    <button type="button" className={active ? "pod-side-item on" : "pod-side-item"} onClick={onClick}>
      <span className="pod-side-left">
        <span className="pod-side-icon">{icon}</span>
        <span className="pod-side-label">{label}</span>
        {tag ? <span className="pod-tag">{tag}</span> : null}
      </span>
      <span className="pod-side-right pod-num">
        <span>{count}</span>
        <ChevronRight size={14} className="pod-side-chev" aria-hidden="true" />
      </span>
    </button>
  );
}

function MediaGrid({
  items,
  missingCount,
  offline,
  busy,
  useFile,
  onPinMissing,
  onOpenRecord,
  t,
}: {
  readonly items: readonly PodMediaItem[];
  readonly missingCount: number;
  readonly offline: boolean;
  readonly busy: boolean;
  readonly useFile: PodProps["useFile"];
  readonly onPinMissing: () => Promise<void>;
  readonly onOpenRecord: (recordId: string) => void;
  readonly t: T;
}): ReactNode {
  if (items.length === 0) {
    return <div className="pod-pane-empty">{t("暂无照片与音频")}</div>;
  }

  return (
    <div className="pod-media-wrap">
      {missingCount > 0 ? (
        <div className="pod-missing-bar">
          <span>{t("{n} 个文件尚未下载到此设备", { n: missingCount })}</span>
          <button type="button" className="pod-inline-act" disabled={offline || busy} onClick={() => void onPinMissing()}>
            {t("下载")}
          </button>
        </div>
      ) : null}

      <div className="pod-media-grid">
        {items.map((item) => (
          <MediaCard key={item.cid} item={item} useFile={useFile} onOpen={() => onOpenRecord(item.recordId)} t={t} />
        ))}
      </div>
    </div>
  );
}

function MediaCard({
  item,
  useFile,
  onOpen,
  t,
}: {
  readonly item: PodMediaItem;
  readonly useFile: PodProps["useFile"];
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const isImage = item.mime.startsWith("image/");
  const isAudio = item.mime.startsWith("audio/");
  const resolvedUrl = useFile(item.cid, item.mime);
  const url = item.local && isImage ? resolvedUrl : undefined;
  const label = `${item.word} · ${item.cid.slice(-6)}.${mediaExt(item.mime)}`;

  return (
    <button type="button" className="pod-media-card" onClick={onOpen}>
      <div className="pod-media-thumb">
        {url ? (
          <img src={url} alt={label} loading="lazy" />
        ) : isAudio ? (
          <FileAudio size={20} aria-hidden="true" />
        ) : isImage ? (
          <ImageIcon size={20} aria-hidden="true" />
        ) : (
          <FileText size={20} aria-hidden="true" />
        )}
      </div>
      <div className="pod-media-meta">
        <div className="pod-media-name">{label}</div>
        <div className="pod-media-foot pod-num">
          <span>{fmt.bytes(item.size)}</span>
          {!item.local ? <span className="pod-tag">{t("云端")}</span> : null}
          <Unsent pending={item.state === "pending"} />
        </div>
      </div>
    </button>
  );
}
