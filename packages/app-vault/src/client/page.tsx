// The words of `t`: pol-vault.

import { sentence } from "@pol/locale/said";
import { fmt } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import {
  Activity,
  Archive,
  Calendar,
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
import { type ChangeEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { VaultEntryDetail, VaultEntryItem, VaultGroup, VaultGroupIcon, VaultMediaItem } from "../model.ts";
import type { VaultProps, VaultTextDump } from "./nav.tsx";
import { DiskSheet, ExportSheet, ImportSheet, InspectSheet, shortDate } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./vault.css";

export { copyToClipboard, downloadBinary, downloadText } from "./browser.ts";
export { records } from "./records.tsx";

type T = VaultProps["t"];

const VAULT_PAGE_SIZE = 40;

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
    "audio/flac": "flac",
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
  if (g.id === "sys:identity") return t("Identity & Profile");
  if (g.id === "sys:city") return t("City Governance");
  if (g.id === "sys:notes") return t("Notes");
  if (g.id === "space:personal") return t("Local Data");
  if (g.id === "self:box") return t("Account & Preferences");
  if (g.id === "app:workshop" || g.name === "工坊") return t("Workshop");
  if (g.id === "app:push" || g.name === "出品") return t("Publish");
  if (g.id === "app:hall") return t("Settings");
  if (g.id === "app:services") return t("Services");
  if (g.id === "app:vault") return t("Data Vault");
  return g.name;
}

function translateEntrySub(sub: string, t: T): string {
  if (sub === "城") return t("City");
  if (sub.startsWith("城 · ")) return `${t("City")}${sub.slice(1)}`;
  return sub;
}

function groupBadgeLabel(badge: VaultGroup["badge"], t: T): string {
  if (badge === "uninstalled") return t("Not installed");
  if (badge === "device") return t("This device only");
  if (badge === "encrypted") return t("Encrypted");
  return "";
}

function entryBadgeLabel(item: VaultEntryItem, t: T): string {
  if (item.badge === "device") return t("This device only");
  if (item.badge === "encrypted") return t("Encrypted");
  if (item.badge === "foreign") {
    return item.foreignCityName ? t("{city} · This device only", { city: item.foreignCityName }) : t("This device only");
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
    if (activeNav === "all") return t("All");
    if (activeNav === "media") return t("Files & Media");
    const g = snap.groups.find((x) => x.id === activeNav);
    if (g) return translateGroupName(g, t);
    const c = cityNavRows.find((x) => x.id === activeNav);
    return c ? c.name : t("All");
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
    toast(ok ? t("Copied") : t("Couldn’t copy."), !ok);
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
      toast(res.fetched > 0 ? t("Downloaded {n} files", { n: res.fetched }) : t("No files to download"));
    } catch (e) {
      toast(sentence("pol-vault", e instanceof Error ? e.message : String(e)), true);
    } finally {
      setBusyPin(false);
    }
  };

  const onClearCityCache = async (cityDid: string): Promise<void> => {
    setBusyClearCity(cityDid);
    try {
      const removed = await clearCityCache(cityDid);
      toast(removed > 0 ? t("Cleared {n} cached records", { n: removed }) : t("No cache to clear"));
    } catch (e) {
      toast(sentence("pol-vault", e instanceof Error ? e.message : String(e)), true);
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
        title: t("Data Vault"),
        ...(mobileIn && !isEmpty ? { subTitle: activeNavTitle } : {}),
        picture: { art: "pithos" },
        goBack: mobileIn && !isEmpty ? () => actions.backToIndex() : "/settings",
      })}
      {renderFactorySlot("city.line", {})}

      <div className="vault-page">
        <header className="vault-top" data-mobile-hide={mobileIn && !isEmpty ? "true" : "false"}>
          <div className="vault-top-row">
            <div className="vault-summary">
              {snap.settled || !isEmpty ? (
                <span className="vault-summary-main vault-num">
                  {isEmpty
                    ? t("0 items")
                    : `${t("{n, plural, one {# item} other {# items}}", { n: totalItems })} · ${fmt.bytes(totalBytes)}`}
                </span>
              ) : null}
              {snap.me !== "" ? (
                <button type="button" className="vault-did-btn" title={snap.me} aria-label={t("Copy DID")} onClick={() => void onCopyDid()}>
                  {shortDid(snap.me)}
                </button>
              ) : null}
            </div>

            <div className="vault-actions">
              {folder.supported ? (
                <button type="button" className="vault-btn" onClick={() => setDiskOpen(true)}>
                  <i className={diskDotClass} aria-hidden="true" />
                  <span>{t("Local disk")}</span>
                </button>
              ) : null}
              <button type="button" className="vault-btn" onClick={() => fileInputRef.current?.click()}>
                {t("Import")}
              </button>
              <button type="button" className="vault-btn primary" disabled={isEmpty} onClick={() => setExportOpen(true)}>
                {t("Export")}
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
              <div className="vault-meter-track" role="img" aria-label={t("Storage")}>
                {mediaBytes > 0 ? <i className="vault-seg seg-1" style={{ flexGrow: Math.max(1, mediaBytes) }} /> : null}
                {recordBytes > 0 ? <i className="vault-seg seg-2" style={{ flexGrow: Math.max(1, recordBytes) }} /> : null}
                {deviceBytes > 0 ? <i className="vault-seg seg-3" style={{ flexGrow: Math.max(1, deviceBytes) }} /> : null}
              </div>
              <div className="vault-meter-legend vault-num">
                <span>
                  <b className="vault-leg-dot seg-1" />
                  {t("Files & Media")} {fmt.bytes(mediaBytes)}
                </span>
                <span>
                  <b className="vault-leg-dot seg-2" />
                  {t("Records")} {fmt.bytes(recordBytes)}
                </span>
                <span>
                  <b className="vault-leg-dot seg-3" />
                  {t("This device only")} {fmt.bytes(deviceBytes)}
                </span>
              </div>
            </div>
          ) : null}
        </header>

        {!snap.settled && isEmpty ? (
          <SectionSkeleton variant="rows" rows={5} label={t("Data Vault")} />
        ) : isEmpty ? (
          <div className="vault-empty">
            <div className="vault-empty-label">{t("No data yet")}</div>
            <button type="button" className="vault-btn" onClick={() => fileInputRef.current?.click()}>
              {t("Import")}
            </button>
          </div>
        ) : (
          <div className="vault-split" data-mobile-in={mobileIn ? "true" : "false"}>
            <aside className="vault-master">
              <nav className="vault-side" aria-label={t("Data Vault")}>
                <div className="vault-side-sec">
                  <SideRow
                    active={activeNav === "all"}
                    icon={<LayoutGrid size={16} aria-hidden="true" />}
                    label={t("All")}
                    count={totalItems}
                    tag=""
                    onClick={() => actions.pickNav("all")}
                  />
                  <SideRow
                    active={activeNav === "media"}
                    icon={<ImageIcon size={16} aria-hidden="true" />}
                    label={t("Files & Media")}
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
                        tag={c.localOnly ? t("This device only") : ""}
                        onClick={() => actions.pickNav(c.id)}
                      />
                    ))}
                  </div>
                ) : null}

                <div className="vault-side-foot divided">
                  <button type="button" className="vault-log-link" onClick={() => go("/settings/log")}>
                    {t("Signed Records")} ›
                  </button>
                </div>
              </nav>
            </aside>

            <section className="vault-detail">
              {activeCityRow && activeCityRow.cachedOthers > 0 ? (
                <div className="vault-missing-bar vault-cache-bar">
                  <span>{t("Includes {n} cached public records from others", { n: activeCityRow.cachedOthers })}</span>
                  <button
                    type="button"
                    className="vault-inline-act"
                    disabled={busyClearCity === activeCityRow.did}
                    onClick={() => void onClearCityCache(activeCityRow.did)}
                  >
                    {t("Clear Cache")}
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
                      {`+ ${t("{n, plural, one {# item} other {# items}}", { n: hiddenEntryCount })}`}
                    </button>
                  ) : null}
                </div>
              ) : (
                <div className="vault-pane-empty">{t("No data yet")}</div>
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
    return <div className="vault-pane-empty">{t("No Files or Media")}</div>;
  }

  return (
    <div className="vault-media-wrap">
      {missingCount > 0 ? (
        <div className="vault-missing-bar">
          <span>{t("{n} files not downloaded to this device yet", { n: missingCount })}</span>
          <button type="button" className="vault-inline-act" disabled={offline || busy} onClick={() => void onPinMissing()}>
            {t("Download")}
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
          {item.encrypted ? <span className="vault-tag">{t("Encrypted")}</span> : null}
          {!item.local ? <span className="vault-tag">{t("Cloud")}</span> : null}
          <Unsent pending={item.state === "pending"} />
        </div>
      </div>
    </button>
  );
}
