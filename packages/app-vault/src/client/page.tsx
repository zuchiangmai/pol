// The words of `t`: pol-vault.

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageSkeleton } from "@pol/ui-kit/page-state";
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
  UserRound,
} from "lucide-react";
import { type ChangeEvent, type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  VAULT_HOME,
  type VaultEntryDetail,
  type VaultEntryItem,
  type VaultGroup,
  type VaultGroupIcon,
  type VaultMediaItem,
  type VaultSnapshot,
} from "../model.ts";
import type { VaultProps, VaultTextDump } from "./face.ts";
import { DiskSheet, ExportSheet, ImportSheet, InspectSheet, shortDate } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./vault.css";

type T = VaultProps["t"];

const VAULT_PAGE_SIZE = 40;

export interface VaultNavFace {
  readonly hooks: { readonly vault: Source<VaultSnapshot> };
}

export interface VaultSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

export type VaultNavProps = Omit<MainProps<VaultNavFace, "pol-vault">, "sub"> & VaultSectionOwner;

export function VaultSettingsNav({ useVault, t, place }: VaultNavProps): ReactNode {
  const settled = useVault((s) => s.settled);
  const count = useVault((s) => s.entries.length);
  if (place !== "nav") return null;
  return (
    <a className="hl-item" href={VAULT_HOME}>
      <i className="hl-ico" style={{ "--k": "#4A5899" } as CSSProperties}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="16" height="16" rx="3" />
          <circle cx="12" cy="12" r="3.2" />
          <path d="M12 8.8V7M12 17v-1.8M8.8 12H7M17 12h-1.8" />
        </svg>
      </i>
      <span className="grow">{t("数据舱")}</span>
      <span className="hl-peek">{settled ? t("{n} 项", { n: count }) : ""}</span>
      <i className="hl-go">›</i>
    </a>
  );
}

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
    "video/quicktime": "mov",
    "video/webm": "webm",
    "application/pdf": "pdf",
  };
  return map[clean] ?? "bin";
}

function GroupGlyph({ icon }: { readonly icon: VaultGroupIcon }): ReactNode {
  switch (icon) {
    case "user":
      return <UserRound size={16} aria-hidden="true" />;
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

function translateGroupName(g: VaultGroup, t: T): string {
  if (g.id === "sys:identity") return t("身份与名片");
  if (g.id === "sys:city") return t("城邦治理");
  if (g.id === "sys:notes") return t("笔记");
  if (g.id === "space:personal") return t("本地数据");
  if (g.id === "self:box") return t("账号与偏好");
  if (g.id === "app:workshop" || g.name === "工坊") return t("工坊");
  if (g.id === "app:push" || g.name === "出品") return t("出品");
  if (g.id === "app:hall") return t("设置");
  if (g.id === "app:services") return t("服务");
  if (g.id === "app:vault") return t("数据舱");
  return g.name;
}

function translateEntrySub(sub: string, t: T): string {
  if (sub === "城") return t("城");
  if (sub.startsWith("城 · ")) return `${t("城")}${sub.slice(1)}`;
  return sub;
}

function groupBadgeLabel(badge: VaultGroup["badge"], t: T): string {
  if (badge === "uninstalled") return t("未安装");
  if (badge === "device") return t("仅此设备");
  if (badge === "encrypted") return t("加密");
  return "";
}

function entryBadgeLabel(item: VaultEntryItem, t: T): string {
  if (item.badge === "device") return t("仅此设备");
  if (item.badge === "encrypted") return t("加密");
  if (item.badge === "foreign") {
    return item.foreignCityName ? t("{city} · 仅此设备", { city: item.foreignCityName }) : t("仅此设备");
  }
  return "";
}

export function VaultPage(props: VaultProps): ReactNode {
  const {
    renderFactorySlot,
    useVault,
    useFolder,
    useLink,
    useFile,
    usePanelInfo,
    useStore,
    actions,
    go,
    readHostSpace,
    pinMissingFiles,
    clearCityCache,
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

  const snap = useVault((s) => s);
  const folder = useFolder((f) => f);
  const offline = useLink((link) => link === "down");
  const fromAddress = usePanelInfo((info) => info.from);
  const rawNav = useStore((s) => s.nav);
  const mobileIn = useStore((s) => s.mobileIn);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [diskOpen, setDiskOpen] = useState(false);
  const [importCandidate, setImportCandidate] = useState<File | null>(null);
  const [inspectDetail, setInspectDetail] = useState<VaultEntryDetail | null>(null);
  const [busyPin, setBusyPin] = useState(false);
  const [busyClearCity, setBusyClearCity] = useState<string | null>(null);
  const [pageState, setPageState] = useState<{ readonly nav: string; readonly count: number }>({
    nav: "",
    count: VAULT_PAGE_SIZE,
  });

  useEffect(() => {
    void readHostSpace();
  }, [readHostSpace]);

  const mediaBytes = snap.media.cachedBytes;
  const recordBytes = snap.rings.public.bytes + snap.rings.self.cipherBytes;
  const deviceBytes = snap.rings.device.totalBytes;
  const totalBytes = mediaBytes + recordBytes + deviceBytes;
  const totalItems = snap.entries.length;
  const hasCachedOthers = snap.cities.some((c) => (c.cachedOthers ?? 0) > 0);
  const isEmpty = totalItems === 0 && snap.media.items.length === 0 && !hasCachedOthers;

  const cityNavRows = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of snap.entries) {
      if (entry.cityDid !== "") counts.set(entry.cityDid, (counts.get(entry.cityDid) ?? 0) + 1);
    }
    return snap.cities
      .filter((c) => !c.personal && ((counts.get(c.did) ?? 0) > 0 || (c.cachedOthers ?? 0) > 0))
      .map((c) => ({
        id: `city:${c.did}`,
        did: c.did,
        name: c.name,
        count: counts.get(c.did) ?? 0,
        cachedOthers: c.cachedOthers ?? 0,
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
    if (activeNav === "media") return t("文件与媒体");
    const g = snap.groups.find((x) => x.id === activeNav);
    if (g) return translateGroupName(g, t);
    const c = cityNavRows.find((x) => x.id === activeNav);
    return c ? c.name : t("全部");
  }, [activeNav, snap.groups, cityNavRows, t]);

  const activeCityRow = useMemo(
    () => (activeNav.startsWith("city:") ? cityNavRows.find((x) => x.id === activeNav) : undefined),
    [activeNav, cityNavRows],
  );

  const filteredEntries = useMemo(() => {
    if (activeNav === "all") return snap.entries;
    if (activeNav.startsWith("city:")) {
      const targetDid = activeNav.slice(5);
      return snap.entries.filter((e) => e.cityDid === targetDid);
    }
    return snap.entries.filter((e) => e.groupId === activeNav);
  }, [activeNav, snap.entries]);

  const visibleCount = pageState.nav === activeNav ? pageState.count : VAULT_PAGE_SIZE;
  const visibleEntries = useMemo(() => filteredEntries.slice(0, visibleCount), [filteredEntries, visibleCount]);
  const hiddenEntryCount = Math.max(0, filteredEntries.length - visibleEntries.length);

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

  const onDump = (dump: VaultTextDump): void => {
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

  const onClearCityCache = async (cityDid: string): Promise<void> => {
    setBusyClearCity(cityDid);
    try {
      const removed = await clearCityCache(cityDid);
      toast(removed > 0 ? t("已清理 {n} 条缓存记录", { n: removed }) : t("暂无可清理缓存"));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusyClearCity(null);
    }
  };

  const diskDotClass =
    folder.status === "active"
      ? "vault-dot-ind on"
      : folder.status === "needs-permission" || folder.status === "syncing"
        ? "vault-dot-ind warn"
        : "vault-dot-ind";

  return (
    <div className="vault-frame">
      {renderFactorySlot("city.bar", {
        title: t("数据舱"),
        picture: { art: "seal" },
        goBack:
          mobileIn && !isEmpty
            ? () => {
                if (typeof window !== "undefined" && window.matchMedia?.("(max-width: 759px)").matches) {
                  actions.backToIndex();
                  return;
                }
                go(fromAddress ?? "/settings");
              }
            : fromAddress !== undefined
              ? true
              : () => go("/settings"),
      })}
      {renderFactorySlot("city.line", {})}

      <div className="vault-page">
        {!snap.settled && isEmpty ? (
          <PageSkeleton />
        ) : (
          <>
            <header className="vault-top" data-mobile-hide={mobileIn && !isEmpty ? "true" : "false"}>
              <div className="vault-top-row">
                <div className="vault-summary">
                  <span className="vault-summary-main vault-num">
                    {isEmpty ? t("0 项") : `${t("{n} 项", { n: totalItems })} · ${fmt.bytes(totalBytes)}`}
                  </span>
                  {snap.me !== "" ? (
                    <button
                      type="button"
                      className="vault-did-btn"
                      title={snap.me}
                      aria-label={t("复制 DID")}
                      onClick={() => void onCopyDid()}
                    >
                      {shortDid(snap.me)}
                    </button>
                  ) : null}
                </div>

                <div className="vault-actions">
                  {folder.supported ? (
                    <button type="button" className="vault-btn" onClick={() => setDiskOpen(true)}>
                      <i className={diskDotClass} aria-hidden="true" />
                      <span>{t("本机磁盘")}</span>
                    </button>
                  ) : null}
                  <button type="button" className="vault-btn" onClick={() => fileInputRef.current?.click()}>
                    {t("导入")}
                  </button>
                  <button type="button" className="vault-btn primary" disabled={isEmpty} onClick={() => setExportOpen(true)}>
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
                <div className="vault-meter">
                  <div className="vault-meter-track" role="img" aria-label={t("存储占用")}>
                    {mediaBytes > 0 ? <i className="vault-seg seg-1" style={{ flexGrow: Math.max(1, mediaBytes) }} /> : null}
                    {recordBytes > 0 ? <i className="vault-seg seg-2" style={{ flexGrow: Math.max(1, recordBytes) }} /> : null}
                    {deviceBytes > 0 ? <i className="vault-seg seg-3" style={{ flexGrow: Math.max(1, deviceBytes) }} /> : null}
                  </div>
                  <div className="vault-meter-legend vault-num">
                    <span>
                      <b className="vault-leg-dot seg-1" />
                      {t("文件与媒体")} {fmt.bytes(mediaBytes)}
                    </span>
                    <span>
                      <b className="vault-leg-dot seg-2" />
                      {t("记录")} {fmt.bytes(recordBytes)}
                    </span>
                    <span>
                      <b className="vault-leg-dot seg-3" />
                      {t("仅此设备")} {fmt.bytes(deviceBytes)}
                    </span>
                  </div>
                </div>
              ) : null}
            </header>

            {isEmpty ? (
              <div className="vault-empty">
                <div className="vault-empty-label">{t("暂无数据")}</div>
                <button type="button" className="vault-btn" onClick={() => fileInputRef.current?.click()}>
                  {t("导入")}
                </button>
              </div>
            ) : (
              <div className="vault-split" data-mobile-in={mobileIn ? "true" : "false"}>
                <aside className="vault-master">
                  <nav className="vault-side" aria-label={t("数据舱")}>
                    <div className="vault-side-sec">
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
                        label={t("文件与媒体")}
                        count={snap.media.items.length}
                        tag=""
                        onClick={() => actions.pickNav("media")}
                      />
                    </div>

                    {snap.groups.length > 0 ? (
                      <div className="vault-side-sec divided">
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
                      <div className="vault-side-sec divided">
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

                    <div className="vault-side-foot divided">
                      <button type="button" className="vault-log-link" onClick={() => go("/settings/log")}>
                        {t("签名记录")} ›
                      </button>
                    </div>
                  </nav>
                </aside>

                <section className="vault-detail">
                  <div className="vault-mobile-head">
                    <button type="button" className="vault-back-btn" onClick={() => actions.backToIndex()}>
                      <ChevronLeft size={15} aria-hidden="true" />
                      <span>{t("数据舱")}</span>
                    </button>
                    <span className="vault-mobile-title">{activeNavTitle}</span>
                    <span className="vault-mobile-spacer" aria-hidden="true" />
                  </div>

                  {activeCityRow && activeCityRow.cachedOthers > 0 ? (
                    <div className="vault-missing-bar vault-cache-bar">
                      <span>{t("含 {n} 条他人公开记录缓存", { n: activeCityRow.cachedOthers })}</span>
                      <button
                        type="button"
                        className="vault-inline-act"
                        disabled={busyClearCity === activeCityRow.did}
                        onClick={() => void onClearCityCache(activeCityRow.did)}
                      >
                        {t("清理缓存")}
                      </button>
                    </div>
                  ) : null}

                  {activeNav === "media" ? (
                    <MediaGrid
                      items={snap.media.items}
                      missingCount={snap.media.missingCount}
                      offline={offline}
                      busy={busyPin}
                      useFile={useFile}
                      onPinMissing={onPinMissing}
                      onOpenEntry={(entryId) => void openEntry(entryId)}
                      t={t}
                    />
                  ) : filteredEntries.length > 0 ? (
                    <div className="vault-list-box">
                      {visibleEntries.map((item) => {
                        const tag = entryBadgeLabel(item, t);
                        const date = shortDate(item.at);
                        return (
                          <button key={item.id} type="button" className="vault-row-btn" onClick={() => void openEntry(item.id)}>
                            <div className="vault-row-top">
                              <div className="vault-row-title-wrap">
                                <span className="vault-row-title">{item.title}</span>
                                {tag ? <span className="vault-tag">{tag}</span> : null}
                                <Unsent pending={item.pending} />
                              </div>
                              {date ? <span className="vault-row-date vault-num">{date}</span> : null}
                            </div>
                            <div className="vault-row-sub">{translateEntrySub(item.sub, t)}</div>
                          </button>
                        );
                      })}
                      {hiddenEntryCount > 0 ? (
                        <button
                          type="button"
                          className="vault-more-btn"
                          onClick={() =>
                            setPageState((prev) => ({
                              nav: activeNav,
                              count: (prev.nav === activeNav ? prev.count : VAULT_PAGE_SIZE) + VAULT_PAGE_SIZE,
                            }))
                          }
                        >
                          {`+ ${t("{n} 项", { n: hiddenEntryCount })}`}
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="vault-pane-empty">{t("暂无数据")}</div>
                  )}
                </section>
              </div>
            )}
          </>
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
    <button type="button" className={active ? "vault-side-item on" : "vault-side-item"} onClick={onClick}>
      <span className="vault-side-left">
        <span className="vault-side-icon">{icon}</span>
        <span className="vault-side-label">{label}</span>
        {tag ? <span className="vault-tag">{tag}</span> : null}
      </span>
      <span className="vault-side-right vault-num">
        <span>{count}</span>
        <ChevronRight size={14} className="vault-side-chev" aria-hidden="true" />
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
  onOpenEntry,
  t,
}: {
  readonly items: readonly VaultMediaItem[];
  readonly missingCount: number;
  readonly offline: boolean;
  readonly busy: boolean;
  readonly useFile: VaultProps["useFile"];
  readonly onPinMissing: () => Promise<void>;
  readonly onOpenEntry: (entryId: string) => void;
  readonly t: T;
}): ReactNode {
  if (items.length === 0) {
    return <div className="vault-pane-empty">{t("暂无文件与媒体")}</div>;
  }

  return (
    <div className="vault-media-wrap">
      {missingCount > 0 ? (
        <div className="vault-missing-bar">
          <span>{t("{n} 个文件尚未下载到此设备", { n: missingCount })}</span>
          <button type="button" className="vault-inline-act" disabled={offline || busy} onClick={() => void onPinMissing()}>
            {t("下载")}
          </button>
        </div>
      ) : null}

      <div className="vault-media-grid">
        {items.map((item) => (
          <MediaCard
            key={item.cid}
            item={item}
            useFile={useFile}
            onOpen={() => onOpenEntry(item.entryId ?? `rec:${item.recordId}`)}
            t={t}
          />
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
  readonly item: VaultMediaItem;
  readonly useFile: VaultProps["useFile"];
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const isImage = item.mime.startsWith("image/");
  const isAudio = item.mime.startsWith("audio/");
  const resolvedUrl = useFile(item.cid, item.mime);
  const url = item.local && isImage && !item.encrypted ? resolvedUrl : undefined;
  const label = item.encrypted ? item.word : `${item.word} · ${item.cid.slice(-6)}.${mediaExt(item.mime)}`;

  return (
    <button type="button" className="vault-media-card" onClick={onOpen}>
      <div className="vault-media-thumb">
        {url ? (
          <img src={url} alt={label} loading="lazy" />
        ) : item.encrypted ? (
          <KeyRound size={20} aria-hidden="true" />
        ) : isAudio ? (
          <FileAudio size={20} aria-hidden="true" />
        ) : isImage ? (
          <ImageIcon size={20} aria-hidden="true" />
        ) : (
          <FileText size={20} aria-hidden="true" />
        )}
      </div>
      <div className="vault-media-meta">
        <div className="vault-media-name">{label}</div>
        <div className="vault-media-foot vault-num">
          <span>{fmt.bytes(item.size)}</span>
          {item.encrypted ? <span className="vault-tag">{t("加密")}</span> : null}
          {!item.local ? <span className="vault-tag">{t("云端")}</span> : null}
          <Unsent pending={item.state === "pending"} />
        </div>
      </div>
    </button>
  );
}
