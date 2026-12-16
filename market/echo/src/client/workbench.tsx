import { fmt } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type FormEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { deriveEchoFollowup, profileKindOfRoleLabel, sentimentOfMention } from "../followup.ts";
import { normalizeAccountInput } from "../identity.ts";
import type {
  Echo,
  EchoAccountSourceKind,
  EchoAccountSummary,
  EchoAccountSync,
  EchoContentItem,
  EchoCreatorHandle,
  EchoCreatorWatchView,
  EchoJobView,
  EchoLiveViewpoint,
  EchoPersonNode,
  EchoProfileKind,
  EchoSentiment,
} from "../model.ts";
import { parseUrlLocally } from "../records.ts";
import { Audience, AudienceHistory } from "./audience.tsx";
import { mdLabel, platformName, viewpointText, wall, ymdLabel } from "./lib/ev.ts";
import type { EchoProps, T } from "./page.tsx";
import { CreatorIdentity, PlatformPill } from "./parts.tsx";
import type { EchoMetricTab, EchoPostSlice, EchoRangeKey, EchoTableSort } from "./store.ts";

const DAY_MS = 86_400_000;
const PAGE_SIZE = 12;

interface DailyBin {
  readonly label: string;
  readonly dayKey: string;
  readonly views: number;
  readonly saves: number;
  readonly support: number;
  readonly questions: number;
  readonly criticism: number;
  readonly posts: readonly EchoContentItem[];
  readonly criticismPosts: number;
}

interface ProfileOption {
  readonly id: string;
  readonly title: string;
  readonly kind: EchoProfileKind;
  readonly accountCount: number;
  readonly canManage: boolean;
  readonly canEditProfile: boolean;
  readonly canAddLink: boolean;
  readonly watch: EchoCreatorWatchView;
}

function splitKeywords(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,，、;；]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ].slice(0, 10);
}

function sourceLabelOf(kind: EchoAccountSourceKind | undefined, t: T): string {
  if (kind === "post") return t("Connected in Post");
  if (kind === "feed") return t("Feed");
  return t("Public Page");
}

function profileKindLabel(kind: EchoProfileKind, t: T): string {
  return kind === "person" ? t("Person") : t("Organization");
}

function viewsLabel(items: readonly { readonly pf: string }[], t: T): string {
  if (!items.some((item) => item.pf === "ins")) return t("Views");
  return items.every((item) => item.pf === "ins") ? t("Plays") : t("Views & plays");
}

function historyLabel(coverage: EchoAccountSync["coverage"], t: T): string {
  switch (coverage) {
    case "pending":
      return t("Not started");
    case "recent":
      return t("Recent posts only");
    case "backfilling":
      return t("Collecting older posts");
    case "complete":
      return t("90 days checked");
    case "partial":
      return t("Partial");
    case "retry":
      return t("Retrying");
    case "paused":
      return t("Paused");
  }
}

function SyncSummary({ sync, t }: { readonly sync: EchoAccountSync; readonly t: T }): ReactNode {
  const at = sync.lastSuccess;
  return (
    <dl className="ec-wb-sync-summary">
      <div>
        <dt>{t("Last successful sync")}</dt>
        <dd>
          {at > 0 ? (
            <time dateTime={new Date(at).toISOString()}>
              {fmt.dateTime(at, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
            </time>
          ) : (
            "—"
          )}
        </dd>
      </div>
      <div>
        <dt>{t("Posts synced")}</dt>
        <dd>{at > 0 ? fmt.number(sync.count) : "—"}</dd>
      </div>
      <div>
        <dt>{t("History coverage")}</dt>
        <dd>{historyLabel(sync.coverage, t)}</dd>
      </div>
    </dl>
  );
}

function PostCounts({
  item,
  t,
}: {
  readonly item: Pick<EchoContentItem, "pf" | "views" | "likes" | "platformReplies" | "saves">;
  readonly t: T;
}): ReactNode {
  return (
    <div className="ec-wb-mobile-sub ec-wb-counts">
      <span>
        {item.pf === "ins" ? t("Plays") : t("Views")} {countLabel(item.views)}
      </span>
      <span>
        {t("Likes")} {countLabel(item.likes)}
      </span>
      <span>
        {t("Comments")} {countLabel(item.platformReplies)}
      </span>
      {item.saves !== undefined ? (
        <span>
          {t("Saves")} {countLabel(item.saves)}
        </span>
      ) : null}
    </div>
  );
}

function countLabel(n: number | undefined): string {
  return n === undefined ? "—" : fmt.number(n);
}

function sumCount(posts: readonly EchoContentItem[], metric: "views" | "saves" | "likes" | "platformReplies") {
  let total: number | undefined;
  for (const post of posts) {
    const value = post[metric];
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}

function shortDayOf(at: number | undefined): string {
  if (!at) return "—";
  const w = wall(at, "UTC");
  return `${String(w.mo).padStart(2, "0")}/${String(w.d).padStart(2, "0")}`;
}

function clusterTitleOf(vp: EchoLiveViewpoint, t: T): string {
  if (vp.title === "Positive endorsement") return t("Positive endorsement");
  if (vp.title === "Follow-up & extensions") return t("Follow-up & extensions");
  if (vp.title === "Critiques & friction points") return t("Critiques & friction points");
  return viewpointText(vp.title, t);
}

function clusterThesisOf(vp: EchoLiveViewpoint, t: T): string {
  if (vp.thesis === "Readers highlight concrete takeaways and endorse the core direction.") {
    return t("Readers highlight concrete takeaways and endorse the core direction.");
  }
  if (vp.thesis === "Readers ask practical questions or connect the topic with adjacent ideas.") {
    return t("Readers ask practical questions or connect the topic with adjacent ideas.");
  }
  if (vp.thesis === "Readers point out adoption barriers, trade-offs, or areas to simplify.") {
    return t("Readers point out adoption barriers, trade-offs, or areas to simplify.");
  }
  return viewpointText(vp.thesis, t);
}

function commentLabel(n: number | undefined, t: T): string {
  return n === undefined ? "—" : t("{n, plural, one {# comment} other {# comments}}", { n });
}

function hasFeedback(item: EchoContentItem): boolean {
  return !item.lowSample && item.sentiment.total > 0;
}

function accountHasFeedback(account: EchoAccountSummary): boolean {
  return account.sentiment.total >= 4;
}

function feedbackStatus(item: EchoContentItem | EchoAccountSummary, t: T): string {
  if (item.replyCount > 0) return t("Too few comments");
  if (item.platformReplies === undefined) return "—";
  return item.platformReplies === 0 ? t("No comments") : t("Comment text unavailable");
}

function focusSummaryOf(item: EchoContentItem, t: T): string {
  if (!hasFeedback(item)) return feedbackStatus(item, t);
  const topVp = item.liveSummary.viewpoints.find((v) => v.sentiment === "negative") ?? item.liveSummary.viewpoints[0];
  return topVp ? clusterTitleOf(topVp, t) : t("{pct}% support", { pct: item.sentiment.positivePct });
}

function monotoneSvgPath(pts: readonly (readonly [number, number])[]): string {
  const first = pts[0];
  if (!first) return "";
  if (pts.length === 1) return `M${first[0].toFixed(1)},${first[1].toFixed(1)}`;
  const n = pts.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const cur = pts[i] as readonly [number, number];
    const nxt = pts[i + 1] as readonly [number, number];
    const dxi = nxt[0] - cur[0];
    const dyi = nxt[1] - cur[1];
    dx.push(dxi);
    dy.push(dyi);
    m.push(dyi / (dxi || 1));
  }
  const tg: number[] = [m[0] ?? 0];
  for (let i = 1; i < n - 1; i++) {
    const m0 = m[i - 1] ?? 0;
    const m1 = m[i] ?? 0;
    tg.push(m0 * m1 <= 0 ? 0 : (m0 + m1) / 2);
  }
  tg.push(m[n - 2] ?? 0);
  for (let i = 0; i < n - 1; i++) {
    const mi = m[i] ?? 0;
    if (mi === 0) {
      tg[i] = 0;
      tg[i + 1] = 0;
      continue;
    }
    const a = (tg[i] ?? 0) / mi;
    const b = (tg[i + 1] ?? 0) / mi;
    const h = Math.hypot(a, b);
    if (h > 3) {
      const s = 3 / h;
      tg[i] = s * a * mi;
      tg[i + 1] = s * b * mi;
    }
  }
  let d = `M${first[0].toFixed(1)},${first[1].toFixed(1)}`;
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[i] as readonly [number, number];
    const p1 = pts[i + 1] as readonly [number, number];
    const h = (dx[i] ?? 0) / 3;
    const t0 = tg[i] ?? 0;
    const t1 = tg[i + 1] ?? 0;
    d += ` C${(p0[0] + h).toFixed(1)},${(p0[1] + t0 * h).toFixed(1)} ${(p1[0] - h).toFixed(1)},${(p1[1] - t1 * h).toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)}`;
  }
  return d;
}

function buildDailyBins(posts: readonly EchoContentItem[], rangeKey: EchoRangeKey): readonly DailyBin[] {
  const spanDays = rangeKey === "7d" ? 7 : 30;
  const anchorAt = posts.reduce((mx, p) => Math.max(mx, p.at ?? 0), 0) || Date.now();
  const anchorDay = Math.floor(anchorAt / DAY_MS) * DAY_MS;

  const bins: {
    label: string;
    dayKey: string;
    views: number;
    saves: number;
    support: number;
    questions: number;
    criticism: number;
    posts: EchoContentItem[];
    criticismPosts: number;
  }[] = [];
  const byKey = new Map<string, (typeof bins)[number]>();

  for (let i = spanDays - 1; i >= 0; i--) {
    const ts = anchorDay - i * DAY_MS;
    const dayKey = shortDayOf(ts);
    const label = mdLabel(wall(ts, "UTC"));
    const bin = {
      label,
      dayKey,
      views: 0,
      saves: 0,
      support: 0,
      questions: 0,
      criticism: 0,
      posts: [] as EchoContentItem[],
      criticismPosts: 0,
    };
    bins.push(bin);
    byKey.set(dayKey, bin);
  }

  for (const p of posts) {
    if (p.at === undefined || p.at < anchorDay - (spanDays - 1) * DAY_MS) continue;
    const dk = shortDayOf(p.at);
    const target = byKey.get(dk);
    if (!target) continue;
    target.posts.push(p);
    target.views += p.views ?? 0;
    target.saves += p.saves ?? 0;
    if (!p.lowSample) {
      target.support += p.sentiment.positive;
      target.questions += p.sentiment.neutral;
      target.criticism += p.sentiment.negative;
      if (p.sentiment.negativePct >= 15) target.criticismPosts += 1;
    }
  }

  return bins;
}

function useWorkbenchData(useEcho: EchoProps["useEcho"]) {
  return useEcho((s: Echo) => {
    const derived = !s.accounts || !s.contents ? deriveEchoFollowup(s.watchReports, s.reports) : undefined;
    const accounts = s.accounts ?? derived?.accounts ?? [];
    const contents = s.contents ?? derived?.contents ?? [];

    const profiles: ProfileOption[] = [];
    for (const w of s.watchReports.values()) {
      if (w.kind !== "creator") continue;
      const creatorW = w as EchoCreatorWatchView;
      const accCount = accounts.filter((a) => a.watchId === creatorW.id).length || creatorW.handles.length;
      profiles.push({
        id: creatorW.id,
        title: creatorW.title,
        kind: profileKindOfRoleLabel(creatorW.roleLabel),
        accountCount: accCount,
        canManage: creatorW.canManage,
        canEditProfile: Boolean(creatorW.canEditProfile ?? creatorW.canManage),
        canAddLink: creatorW.canAddLink,
        watch: creatorW,
      });
    }

    return {
      profiles,
      accounts,
      contents,
      people: s.people ?? [],
      discoveredAccounts: s.discoveredAccounts ?? [],
    };
  });
}

function ProfileForm(props: {
  readonly echoProps: EchoProps;
  readonly existing?: EchoCreatorWatchView;
  readonly onSaved: (watchId: string) => void;
  readonly onDeleted?: () => void;
  readonly onCancel?: () => void;
}): ReactNode {
  const { echoProps, existing, onSaved, onDeleted, onCancel } = props;
  const { useEcho, saveWatch, deleteWatch, listenWatch, toast, t } = echoProps;
  const me = useEcho((s) => s.me);
  const steward = useEcho((s) => s.steward);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const maxCalls = useEcho((s) => s.service?.caps.run ?? 30);
  const residents = useEcho((s) => s.residents);
  const badgeOptions = useEcho((s) => s.badgeOptions ?? []);

  const initialKeywords = useMemo(() => {
    if (!existing) return "";
    const skip = new Set([existing.title.toLowerCase(), ...existing.handles.map((h) => h.handle.toLowerCase())]);
    return existing.terms.filter((term) => !skip.has(term.toLowerCase())).join(", ");
  }, [existing]);

  const [name, setName] = useState(existing?.title ?? "");
  const [creatorDid, setCreatorDid] = useState(existing?.did ?? "");
  const [profileKind, setProfileKind] = useState<EchoProfileKind>(
    existing ? profileKindOfRoleLabel(existing.roleLabel) : steward ? "org" : "person",
  );
  const [keywordsRaw, setKeywordsRaw] = useState(initialKeywords);
  const [accountRaw, setAccountRaw] = useState("");
  const [handles, setHandles] = useState<readonly EchoCreatorHandle[]>(existing?.handles ?? []);
  const [domains, setDomains] = useState<readonly string[]>(existing?.domains ?? []);
  const [stewards, setStewards] = useState<readonly string[]>(existing?.stewards ?? []);
  const [stewardRoles, setStewardRoles] = useState<readonly string[]>(existing?.stewardRoles ?? []);
  const [stewardPick, setStewardPick] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const onAddAccount = (): void => {
    const parsed = normalizeAccountInput(accountRaw);
    if (!parsed.handle && !parsed.domain) return;
    if (parsed.handle) {
      const h = parsed.handle;
      setHandles((prev) => (prev.some((x) => x.pf === h.pf && x.handle.toLowerCase() === h.handle.toLowerCase()) ? prev : [...prev, h]));
      if (!name.trim()) setName(h.handle);
    }
    if (parsed.domain) {
      const d = parsed.domain;
      setDomains((prev) => (prev.includes(d) ? prev : [...prev, d]));
    }
    setAccountRaw("");
  };

  const toggleRole = (roleId: string): void => {
    setStewardRoles((prev) => (prev.includes(roleId) ? prev.filter((r) => r !== roleId) : [...prev, roleId]));
  };

  const onAddSteward = (): void => {
    if (!stewardPick || stewards.includes(stewardPick)) return;
    setStewards((prev) => [...prev, stewardPick]);
    setStewardPick("");
  };

  const onDeleteClick = (): void => {
    if (!existing || busy) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setBusy(true);
    void deleteWatch(existing.id)
      .then(() => {
        setBusy(false);
        onDeleted?.();
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  const onSubmit = (ev: FormEvent): void => {
    ev.preventDefault();
    const pending = accountRaw.trim() ? normalizeAccountInput(accountRaw) : {};
    const mergedHandles =
      pending.handle && !handles.some((x) => x.pf === pending.handle?.pf && x.handle.toLowerCase() === pending.handle?.handle.toLowerCase())
        ? [...handles, pending.handle]
        : handles;
    const mergedDomains = pending.domain && !domains.includes(pending.domain) ? [...domains, pending.domain] : domains;
    const did = steward ? creatorDid : profileKind === "person" ? (existing ? (existing.did ?? "") : (me ?? "")) : "";
    const person = residents.find((p) => p.did === did);
    const cleanName = (name.trim() || person?.name || person?.handle || mergedHandles[0]?.handle || "").trim();
    if (!cleanName || busy) return;

    const kw = splitKeywords(keywordsRaw);
    const terms = [...new Set([cleanName, ...kw, ...mergedHandles.filter((h) => !h.handle.startsWith("biz-")).map((h) => h.handle)])].slice(
      0,
      12,
    );
    setBusy(true);
    void saveWatch(
      {
        kind: "creator",
        title: cleanName,
        roleLabel: profileKind === "person" ? "Person" : "Organization",
        ...(did ? { did } : {}),
        handles: mergedHandles,
        ...(mergedDomains.length > 0 ? { domains: mergedDomains } : {}),
        ...(stewards.length > 0 ? { stewards } : {}),
        ...(stewardRoles.length > 0 ? { stewardRoles } : {}),
        terms,
      },
      existing?.id,
    )
      .then((savedId) => {
        if (!existing && svcAvailable) {
          void listenWatch(savedId, maxCalls).catch(() => {});
        }
        setBusy(false);
        onSaved(savedId);
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  const roleChoices = [
    { id: "curator", label: t("Curator") },
    { id: "inviter", label: t("Inviter") },
    ...badgeOptions.map((b) => ({ id: b.id, label: b.title })),
  ];

  return (
    <form className="ec-wb-form" onSubmit={onSubmit}>
      <div className="ec-wb-form-top">
        <label className="ec-wb-field">
          <span className="ec-wb-label">{t("Name")}</span>
          <input
            type="text"
            className="ec-input"
            value={name}
            onChange={(ev) => setName(ev.target.value)}
            placeholder="ZuChiangMai"
            aria-label={t("Name")}
          />
        </label>
        <div className="ec-wb-field">
          <span className="ec-wb-label">{t("Type")}</span>
          <div className="ec-seg">
            <button type="button" className={`ec-seg-btn${profileKind === "org" ? " on" : ""}`} onClick={() => setProfileKind("org")}>
              {t("Organization")}
            </button>
            <button type="button" className={`ec-seg-btn${profileKind === "person" ? " on" : ""}`} onClick={() => setProfileKind("person")}>
              {t("Person")}
            </button>
          </div>
        </div>
      </div>

      {steward ? <CreatorIdentity residents={residents} value={creatorDid} onChange={setCreatorDid} t={t} /> : null}

      <label className="ec-wb-field">
        <span className="ec-wb-label">{t("Keywords")}</span>
        <input
          type="text"
          className="ec-input"
          value={keywordsRaw}
          onChange={(ev) => setKeywordsRaw(ev.target.value)}
          placeholder={t("Topics or domain terms")}
          aria-label={t("Keywords")}
        />
      </label>

      <div className="ec-wb-field">
        <span className="ec-wb-label">{t("Accounts")}</span>
        <div className="ec-wb-url-row">
          <input
            type="text"
            className="ec-input"
            value={accountRaw}
            onChange={(ev) => setAccountRaw(ev.target.value)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter") {
                ev.preventDefault();
                onAddAccount();
              }
            }}
            placeholder={t("Profile link or @handle")}
            aria-label={t("Accounts")}
          />
          <button type="button" className="ec-btn" onClick={onAddAccount}>
            {t("Add")}
          </button>
        </div>

        {handles.length > 0 ? (
          <div className="ec-wb-staged-list">
            {handles.map((h, idx) => (
              <div key={`${h.pf}:${h.handle}`} className="ec-wb-staged-item">
                <div className="ec-wb-staged-who">
                  <PlatformPill pf={h.pf} />
                  <strong>@{h.handle}</strong>
                </div>
                <div className="ec-wb-staged-ops">
                  <span className="ec-tag">{h.pf === "substack" || h.pf === "web" ? t("Feed") : t("Public Page")}</span>
                  <button
                    type="button"
                    className="ec-btn small"
                    aria-label={t("Remove")}
                    onClick={() => setHandles((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    ✕
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <div className="ec-wb-field">
        <span className="ec-wb-label">{t("Stewards")}</span>
        <div className="ec-wb-discover-pills">
          {roleChoices.map((rc) => (
            <button
              key={rc.id}
              type="button"
              className={`ec-chip${stewardRoles.includes(rc.id) ? " on" : ""}`}
              onClick={() => toggleRole(rc.id)}
            >
              {rc.label}
            </button>
          ))}
        </div>
        {residents.length > 0 ? (
          <div className="ec-wb-url-row">
            <select className="ec-select" value={stewardPick} aria-label={t("Stewards")} onChange={(ev) => setStewardPick(ev.target.value)}>
              <option value="">{t("Choose resident")}</option>
              {residents
                .filter((r) => !stewards.includes(r.did))
                .map((r) => (
                  <option key={r.did} value={r.did}>
                    {r.name || (r.handle ? `@${r.handle}` : r.did)}
                  </option>
                ))}
            </select>
            <button type="button" className="ec-btn" disabled={!stewardPick} onClick={onAddSteward}>
              {t("Add")}
            </button>
          </div>
        ) : null}
        {stewards.length > 0 ? (
          <div className="ec-wb-staged-list">
            {stewards.map((did) => {
              const person = residents.find((r) => r.did === did);
              const label = person?.name || (person?.handle ? `@${person.handle}` : did);
              return (
                <div key={did} className="ec-wb-staged-item">
                  <div className="ec-wb-staged-who">
                    <strong>{label}</strong>
                  </div>
                  <div className="ec-wb-staged-ops">
                    <button
                      type="button"
                      className="ec-btn small"
                      aria-label={t("Remove")}
                      onClick={() => setStewards((prev) => prev.filter((d) => d !== did))}
                    >
                      ✕
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
      </div>

      <div className="ec-wb-form-actions">
        {existing && onDeleted ? (
          <button type="button" className="ec-btn warn" disabled={busy} onClick={onDeleteClick}>
            {confirmDelete ? t("Confirm Delete") : t("Delete")}
          </button>
        ) : null}
        <span className="grow" />
        {onCancel ? (
          <button type="button" className="ec-btn" onClick={onCancel}>
            {t("Cancel")}
          </button>
        ) : null}
        <button type="submit" className="ec-btn primary" disabled={busy || (!name.trim() && handles.length === 0 && !accountRaw.trim())}>
          {busy ? t("Saving…") : t("Save")}
        </button>
      </div>
    </form>
  );
}

export function NewProfileSheet(props: EchoProps): ReactNode {
  const { actions, go, t } = props;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo");
      }}
      title={t("New Profile")}
      closeLabel={t("Close")}
    >
      <ProfileForm
        echoProps={props}
        onCancel={() => go("/echo")}
        onSaved={(newId) => {
          actions.setScopeId(newId);
          go("/echo");
        }}
      />
    </Sheet>
  );
}

export function EditProfileSheet(props: EchoProps & { readonly targetId?: string }): ReactNode {
  const { useEcho, useStore, actions, go, targetId, t } = props;
  const scopeId = useStore((s) => s.scopeId);
  const decodedId = targetId ? decodeURIComponent(targetId) : scopeId;
  const existing = useEcho((s): EchoCreatorWatchView | undefined => {
    const w = s.watchReports.get(decodedId);
    if (w?.kind !== "creator") return undefined;
    return (w.canEditProfile ?? w.canManage) ? w : undefined;
  });
  if (!existing) return null;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo");
      }}
      title={t("Edit Profile")}
      closeLabel={t("Close")}
    >
      <ProfileForm
        echoProps={props}
        existing={existing}
        onCancel={() => go("/echo")}
        onSaved={(savedId) => {
          actions.setScopeId(savedId);
          go("/echo");
        }}
        onDeleted={() => {
          actions.setScopeId("all");
          go("/echo");
        }}
      />
    </Sheet>
  );
}

function EmptyProfilesView(props: EchoProps & { readonly closed: boolean }): ReactNode {
  const { useEcho, actions, saveWatch, listenWatch, go, toast, closed, t } = props;
  const cityName = useEcho((s) => s.city?.name ?? "Zuzalu");
  const viewerRole = useEcho((s) => s.viewerRole);
  const steward = useEcho((s) => s.steward);
  const me = useEcho((s) => s.me);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const maxCalls = useEcho((s) => s.service?.caps.run ?? 30);
  const discovered = useEcho((s) => s.discoveredAccounts ?? []);
  const [importing, setImporting] = useState(false);

  const canCreate = !closed && viewerRole !== "visitor";

  const onImportFromPost = (): void => {
    if (importing || discovered.length === 0) return;
    setImporting(true);
    const title = steward ? cityName : (discovered[0]?.handle ?? cityName);
    void saveWatch({
      kind: "creator",
      title,
      roleLabel: steward ? "Organization" : "Person",
      ...(!steward && me ? { did: me } : {}),
      handles: discovered,
      terms: [title, ...discovered.map((d) => d.handle)].slice(0, 10),
    })
      .then((newId) => {
        if (steward && svcAvailable) {
          void listenWatch(newId, maxCalls).catch(() => {});
        }
        setImporting(false);
        actions.setScopeId(newId);
        go("/echo");
      })
      .catch((err: unknown) => {
        setImporting(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  return (
    <div className="ec-wb-empty-wrap">
      <h2 className="ec-wb-empty-h1">{t("No profiles yet.")}</h2>

      {canCreate && discovered.length > 0 ? (
        <section className="ec-wb-discover-card">
          <div className="ec-wb-discover-top">
            <strong>{t("From Post")}</strong>
            <button type="button" className="ec-btn primary" disabled={importing} onClick={onImportFromPost}>
              {importing ? t("Importing…") : t("Import")}
            </button>
          </div>
          <div className="ec-wb-discover-pills">
            {discovered.map((d) => (
              <span key={`${d.pf}:${d.handle}`} className="ec-tag">
                {platformName(d.pf, t)} · @{d.handle}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      {canCreate ? (
        <section className="ec-wb-card ec-wb-card-pad">
          <h2 className="ec-wb-sec-h2">{t("New Profile")}</h2>
          <ProfileForm
            echoProps={props}
            onSaved={(newId) => {
              actions.setScopeId(newId);
              go("/echo");
            }}
          />
        </section>
      ) : null}
    </div>
  );
}

function HeroTrendCard(props: {
  readonly bins: readonly DailyBin[];
  readonly activeTab: EchoMetricTab;
  readonly onSelectTab?: (tab: EchoMetricTab) => void;
  readonly totalViews: number | undefined;
  readonly viewLabel: string;
  readonly totalSaves: number | undefined;
  readonly platformReplies: number | undefined;
  readonly hasFeedback: boolean;
  readonly supportPct: number;
  readonly criticismPct: number;
  readonly questionPct: number;
  readonly totalPosts: number;
  readonly accountCount: number;
  readonly dayFilter: string;
  readonly onSelectDay: (dayKey: string) => void;
  readonly compactTwoTabs?: boolean;
  readonly t: T;
}): ReactNode {
  const {
    bins,
    activeTab,
    onSelectTab,
    totalViews,
    viewLabel,
    totalSaves,
    platformReplies,
    hasFeedback,
    supportPct,
    criticismPct,
    questionPct,
    totalPosts,
    accountCount,
    dayFilter,
    onSelectDay,
    compactTwoTabs = false,
    t,
  } = props;

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const W = 784;
  const H = 172;
  const L = 52;
  const R = 766;
  const TP = 14;
  const BT = 146;
  const plotW = R - L;
  const plotH = BT - TP;
  const n = Math.max(1, bins.length);
  const xOf = (i: number): number => (n <= 1 ? L + plotW / 2 : L + (i / (n - 1)) * plotW);
  const labelEvery = n > 14 ? 3 : 1;

  const peakBin = useMemo(() => [...bins].sort((a, b) => b.views - a.views)[0], [bins]);
  const sumSupport = bins.reduce((s, b) => s + b.support, 0);
  const sumQuestions = bins.reduce((s, b) => s + b.questions, 0);
  const sumCriticism = bins.reduce((s, b) => s + b.criticism, 0);

  const onStageMove = (ev: MouseEvent<HTMLButtonElement>): void => {
    if (bins.length === 0) return;
    const rect = ev.currentTarget.getBoundingClientRect();
    const relX = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const clamped = Math.max(L, Math.min(R, relX));
    const idx = Math.max(0, Math.min(bins.length - 1, Math.round(((clamped - L) / Math.max(1, plotW)) * (bins.length - 1))));
    setHoverIdx(idx);
  };

  const renderSvg = (): ReactNode => {
    if (activeTab === "feedback") {
      const maxUp = Math.max(4, ...bins.map((b) => b.support + b.questions));
      const maxDown = Math.max(2, ...bins.map((b) => b.criticism));
      const zeroY = TP + plotH * 0.7;
      const upH = zeroY - TP - 4;
      const downH = BT - zeroY - 3;
      const barW = Math.max(8, Math.min(24, (plotW / n) * 0.6));
      return (
        <svg className="ec-wb-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Feedback")}>
          <line x1={L} y1={zeroY} x2={R} y2={zeroY} stroke="var(--ui-line)" strokeWidth="1.2" />
          <text x={L - 8} y={TP + 8} textAnchor="end" fontSize="11" fill="var(--ui-ok)">
            +{fmt.number(maxUp)}
          </text>
          <text x={L - 8} y={zeroY + 4} textAnchor="end" fontSize="11" fill="var(--ui-muted)">
            0
          </text>
          <text x={L - 8} y={BT + 2} textAnchor="end" fontSize="11" fill="var(--ui-clay)">
            -{fmt.number(maxDown)}
          </text>
          {bins.map((b, i) => {
            const cx = xOf(i);
            const hSup = (b.support / maxUp) * upH;
            const hQue = (b.questions / maxUp) * upH;
            const hCri = (b.criticism / maxDown) * downH;
            const sel = dayFilter === b.dayKey;
            return (
              <g key={b.dayKey}>
                {sel ? <rect x={cx - barW / 2 - 3} y={TP} width={barW + 6} height={plotH} rx="4" fill="var(--ui-soft)" /> : null}
                {hSup > 0 ? <rect x={cx - barW / 2} y={zeroY - hSup} width={barW} height={hSup} rx="1.5" fill="var(--ui-ok)" /> : null}
                {hQue > 0 ? (
                  <rect x={cx - barW / 2} y={zeroY - hSup - hQue} width={barW} height={hQue} rx="1.5" fill="var(--ui-accent)" />
                ) : null}
                {hCri > 0 ? <rect x={cx - barW / 2} y={zeroY + 1.5} width={barW} height={hCri} rx="1.5" fill="var(--ui-clay)" /> : null}
                {i % labelEvery === 0 || i === n - 1 ? (
                  <text x={cx} y={BT + 18} textAnchor="middle" fontSize="11" fill={sel ? "var(--ui-accent)" : "var(--ui-muted)"}>
                    {b.dayKey}
                  </text>
                ) : null}
              </g>
            );
          })}
          {hoverIdx !== null ? (
            <line x1={xOf(hoverIdx)} y1={TP} x2={xOf(hoverIdx)} y2={BT} stroke="var(--ui-accent)" strokeDasharray="3 2" />
          ) : null}
        </svg>
      );
    }

    if (activeTab === "posts") {
      const maxCnt = Math.max(4, ...bins.map((b) => b.posts.length));
      const barW = Math.max(8, Math.min(22, (plotW / n) * 0.6));
      return (
        <svg className="ec-wb-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={t("Published Posts")}>
          <line x1={L} y1={BT} x2={R} y2={BT} stroke="var(--ui-line)" />
          <text x={L - 8} y={TP + 6} textAnchor="end" fontSize="11" fill="var(--ui-muted)">
            {fmt.number(maxCnt)}
          </text>
          <text x={L - 8} y={BT + 4} textAnchor="end" fontSize="11" fill="var(--ui-muted)">
            0
          </text>
          {bins.map((b, i) => {
            const cx = xOf(i);
            const tot = b.posts.length;
            const cri = b.criticismPosts;
            const reg = Math.max(0, tot - cri);
            const hReg = (reg / maxCnt) * (plotH - 10);
            const hCri = (cri / maxCnt) * (plotH - 10);
            const sel = dayFilter === b.dayKey;
            return (
              <g key={b.dayKey}>
                {hReg > 0 ? (
                  <rect x={cx - barW / 2} y={BT - hReg} width={barW} height={hReg} rx="2" fill="var(--ui-accent)" fillOpacity="0.7" />
                ) : null}
                {hCri > 0 ? <rect x={cx - barW / 2} y={BT - hReg - hCri} width={barW} height={hCri} rx="2" fill="var(--ui-clay)" /> : null}
                {i % labelEvery === 0 || i === n - 1 ? (
                  <text x={cx} y={BT + 18} textAnchor="middle" fontSize="11" fill={sel ? "var(--ui-accent)" : "var(--ui-muted)"}>
                    {b.dayKey}
                  </text>
                ) : null}
              </g>
            );
          })}
          {hoverIdx !== null ? (
            <line x1={xOf(hoverIdx)} y1={TP} x2={xOf(hoverIdx)} y2={BT} stroke="var(--ui-accent)" strokeDasharray="3 2" />
          ) : null}
        </svg>
      );
    }

    const metric = activeTab === "saves" ? "saves" : "views";
    const valOf = (b: DailyBin): number => b[metric];
    const hasData = (b: DailyBin) =>
      b.posts.length === 0 ? (metric === "views" ? totalViews : totalSaves) !== undefined : b.posts.some((p) => p[metric] !== undefined);
    const vals = bins.map(valOf);
    const maxV = Math.max(10, ...vals) * 1.1;
    const sorted = [...vals].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)] || 1;
    const pts = bins.map((b, i) => [xOf(i), BT - (valOf(b) / maxV) * (plotH - 10)] as const);
    const runs: (readonly [number, number])[][] = [[]];
    for (const [i, b] of bins.entries()) {
      const pt = pts[i];
      if (!hasData(b)) runs.push([]);
      else if (pt) runs.at(-1)?.push(pt);
    }
    const paths = runs.flatMap((run) => {
      const firstPt = run[0];
      const lastPt = run.at(-1);
      if (!firstPt || !lastPt) return [];
      const linePath = monotoneSvgPath(run);
      const areaPath = linePath ? `${linePath} L${lastPt[0].toFixed(1)},${BT} L${firstPt[0].toFixed(1)},${BT} Z` : "";

      return [{ linePath, areaPath }];
    });

    return (
      <svg className="ec-wb-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={activeTab === "saves" ? t("Saves") : viewLabel}>
        <line x1={L} y1={TP} x2={R} y2={TP} stroke="var(--ui-line)" strokeDasharray="3 3" />
        <line x1={L} y1={TP + plotH / 2} x2={R} y2={TP + plotH / 2} stroke="var(--ui-line)" strokeDasharray="3 3" />
        <line x1={L} y1={BT} x2={R} y2={BT} stroke="var(--ui-line)" />
        <text x={L - 8} y={TP + 5} textAnchor="end" fontSize="11" fill="var(--ui-muted)">
          {fmt.number(Math.round(maxV))}
        </text>
        <text x={L - 8} y={BT + 4} textAnchor="end" fontSize="11" fill="var(--ui-muted)">
          0
        </text>
        {paths.map(({ areaPath, linePath }) => (
          <g key={linePath}>
            <path d={areaPath} fill="var(--ui-soft)" fillOpacity="0.65" />
            <path d={linePath} fill="none" stroke="var(--ui-accent)" strokeWidth="2.3" />
          </g>
        ))}
        {bins.map((b, i) => {
          const pt = pts[i] ?? [xOf(i), BT];
          const sel = dayFilter === b.dayKey;
          const isPeak = valOf(b) > 0 && valOf(b) > med * 1.7;
          const hasCri = b.criticismPosts > 0;
          const showDot = hasData(b) && (sel || isPeak || hasCri || b.posts.length > 0);
          const stroke = hasCri ? "var(--ui-clay)" : "var(--ui-accent)";
          return (
            <g key={b.dayKey}>
              {showDot ? (
                <circle cx={pt[0]} cy={pt[1]} r={sel ? 5 : 4} fill={sel ? stroke : "var(--ui-raised)"} stroke={stroke} strokeWidth="2.2" />
              ) : null}
              {i % labelEvery === 0 || i === n - 1 ? (
                <text x={pt[0]} y={BT + 18} textAnchor="middle" fontSize="11" fill={sel ? "var(--ui-accent)" : "var(--ui-muted)"}>
                  {b.dayKey}
                </text>
              ) : null}
            </g>
          );
        })}
        {hoverIdx !== null && pts[hoverIdx] && bins[hoverIdx] && hasData(bins[hoverIdx]) ? (
          <>
            <line x1={pts[hoverIdx][0]} y1={TP} x2={pts[hoverIdx][0]} y2={BT} stroke="var(--ui-accent)" strokeDasharray="3 2" />
            <circle cx={pts[hoverIdx][0]} cy={pts[hoverIdx][1]} r="4.5" fill="var(--ui-accent)" stroke="var(--ui-raised)" strokeWidth="2" />
          </>
        ) : null}
      </svg>
    );
  };

  const hoveredBin = hoverIdx !== null ? bins[hoverIdx] : undefined;

  return (
    <div className="ec-wb-chart-card">
      <div className={`ec-wb-mtabs${compactTwoTabs ? " two" : ""}`}>
        <button type="button" className={`ec-wb-mtab${activeTab === "views" ? " on" : ""}`} onClick={() => onSelectTab?.("views")}>
          <span className="ec-wb-mtab-lbl">{viewLabel}</span>
          <strong className="ec-wb-mtab-big">{countLabel(totalViews)}</strong>
          {peakBin && peakBin.views > 0 ? <span className="ec-wb-mtab-sub">{t("Peak {day}", { day: peakBin.dayKey })}</span> : null}
        </button>

        {!compactTwoTabs ? (
          <button type="button" className={`ec-wb-mtab${activeTab === "saves" ? " on" : ""}`} onClick={() => onSelectTab?.("saves")}>
            <span className="ec-wb-mtab-lbl">{t("Saves")}</span>
            <strong className="ec-wb-mtab-big">{countLabel(totalSaves)}</strong>
          </button>
        ) : null}

        <button type="button" className={`ec-wb-mtab${activeTab === "feedback" ? " on" : ""}`} onClick={() => onSelectTab?.("feedback")}>
          <div className="ec-wb-mtab-head">
            <span className="ec-wb-mtab-lbl">{t("Feedback")}</span>
            {hasFeedback && criticismPct > 0 ? <span className="ec-tag warn">{t("{pct}% criticism", { pct: criticismPct })}</span> : null}
          </div>
          <strong className="ec-wb-mtab-big">
            {hasFeedback ? t("{pct}% support", { pct: supportPct }) : commentLabel(platformReplies, t)}
          </strong>
          <div className="ec-wb-microbar">
            {hasFeedback && supportPct > 0 ? <div className="seg-sup" style={{ width: `${supportPct}%` }} /> : null}
            {hasFeedback && questionPct > 0 ? <div className="seg-que" style={{ width: `${questionPct}%` }} /> : null}
            {hasFeedback && criticismPct > 0 ? <div className="seg-cri" style={{ width: `${criticismPct}%` }} /> : null}
          </div>
        </button>

        {!compactTwoTabs ? (
          <button type="button" className={`ec-wb-mtab${activeTab === "posts" ? " on" : ""}`} onClick={() => onSelectTab?.("posts")}>
            <div className="ec-wb-mtab-head">
              <span className="ec-wb-mtab-lbl">{t("Published Posts")}</span>
              <span className="ec-tag">{t("{n, plural, one {# account} other {# accounts}}", { n: accountCount })}</span>
            </div>
            <strong className="ec-wb-mtab-big">{fmt.number(totalPosts)}</strong>
            <span className="ec-wb-mtab-sub">{t("{n} per day", { n: (totalPosts / Math.max(1, bins.length)).toFixed(1) })}</span>
          </button>
        ) : null}
      </div>

      {activeTab === "feedback" ? (
        <div className="ec-wb-chart-legend">
          <span>
            <i className="ec-dot pos" aria-hidden="true" />
            {t("Support {n}", { n: fmt.number(sumSupport) })}
          </span>
          <span>
            <i className="ec-dot neu" aria-hidden="true" />
            {t("Suggestions {n}", { n: fmt.number(sumQuestions) })}
          </span>
          <span>
            <i className="ec-dot neg" aria-hidden="true" />
            {t("Criticism {n}", { n: fmt.number(sumCriticism) })}
          </span>
        </div>
      ) : null}

      <div className="ec-wb-chart-stage">
        <button
          type="button"
          className="ec-wb-chart-btn"
          aria-label={hoveredBin ? hoveredBin.dayKey : t("Date")}
          onMouseMove={onStageMove}
          onMouseLeave={() => setHoverIdx(null)}
          onClick={() => {
            if (hoverIdx !== null && bins[hoverIdx]) onSelectDay(bins[hoverIdx].dayKey);
          }}
        >
          {renderSvg()}
        </button>
        {hoveredBin ? (
          <div className="ec-wb-tip">
            <div className="ec-wb-tip-head">
              <strong>{hoveredBin.dayKey}</strong>
              <span>{t("{n, plural, one {# post} other {# posts}}", { n: hoveredBin.posts.length })}</span>
            </div>
            <div className="ec-wb-tip-row">
              <span>{activeTab === "saves" ? t("Saves") : viewLabel}</span>
              <strong>{countLabel(sumCount(hoveredBin.posts, activeTab === "saves" ? "saves" : "views"))}</strong>
            </div>
            <div className="ec-wb-tip-row">
              <span>{t("Feedback")}</span>
              <strong>
                +{hoveredBin.support} / -{hoveredBin.criticism}
              </strong>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PostDetailSheet(props: {
  readonly item: EchoContentItem;
  readonly list: readonly EchoContentItem[];
  readonly keys: EchoProps["keys"];
  readonly onSelectKey: (key: string) => void;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const { item, list, keys, onSelectKey, onClose, t } = props;
  const idx = list.findIndex((x) => x.key === item.key);
  const hasPrev = idx > 0;
  const hasNext = idx >= 0 && idx < list.length - 1;

  useEffect(() => {
    return keys((ev: KeyboardEvent) => {
      const tag = (ev.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (ev.key === "ArrowDown" || ev.key === "j") {
        if (idx >= 0 && idx + 1 < list.length) {
          ev.preventDefault();
          const nxt = list[idx + 1];
          if (nxt) onSelectKey(nxt.key);
        }
      } else if (ev.key === "ArrowUp" || ev.key === "k") {
        if (idx > 0) {
          ev.preventDefault();
          const prv = list[idx - 1];
          if (prv) onSelectKey(prv.key);
        }
      }
    });
  }, [idx, keys, list, onSelectKey]);

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={item.title}
      description={`${platformName(item.pf, t)}${[item.originalAuthor, item.account]
        .filter(Boolean)
        .map((h) => ` · @${h}`)
        .join("")}${item.at ? ` · ${ymdLabel(item.at)}` : ""}`}
      closeLabel={t("Close")}
      className="ec-sheet-wide"
    >
      <div className="ec-wb-sheet">
        {list.length > 1 ? (
          <div className="ec-wb-stepper">
            <button
              type="button"
              className="ec-btn small"
              disabled={!hasPrev}
              onClick={() => {
                const prv = list[idx - 1];
                if (prv) onSelectKey(prv.key);
              }}
            >
              {t("Previous Post")}
            </button>
            <button
              type="button"
              className="ec-btn small"
              disabled={!hasNext}
              onClick={() => {
                const nxt = list[idx + 1];
                if (nxt) onSelectKey(nxt.key);
              }}
            >
              {t("Next Post")}
            </button>
            <span className="ec-muted">
              {idx + 1} / {list.length}
            </span>
            <span className="grow" />
            <a className="ec-link-subtle" href={item.url} target="_blank" rel="noreferrer">
              {t("Open Post ↗")}
            </a>
          </div>
        ) : (
          <div className="ec-wb-stepper">
            <span className="grow" />
            <a className="ec-link-subtle" href={item.url} target="_blank" rel="noreferrer">
              {t("Open Post ↗")}
            </a>
          </div>
        )}

        <div className="ec-wb-stat-pills">
          <span className="ec-tag">
            {item.pf === "ins" ? t("Plays") : t("Views")} <strong>{countLabel(item.views)}</strong>
          </span>
          <span className="ec-tag">
            {t("Saves")} <strong>{countLabel(item.saves)}</strong>
          </span>
          {item.pf === "ins" || item.likes !== undefined ? (
            <span className="ec-tag">
              {t("Likes")} <strong>{countLabel(item.likes)}</strong>
            </span>
          ) : null}
          {item.pf === "ins" ? (
            <span className="ec-tag">
              {t("Comments")} <strong>{countLabel(item.platformReplies)}</strong>
            </span>
          ) : item.platformReplies !== undefined ? (
            <span className="ec-tag">{commentLabel(item.platformReplies, t)}</span>
          ) : null}
          {item.replyAuthors > 0 ? <span className="ec-tag">{t("{n} people", { n: fmt.number(item.replyAuthors) })}</span> : null}
          {!hasFeedback(item) && (item.replyAuthors > 0 || item.platformReplies) ? (
            <span className="ec-tag">{feedbackStatus(item, t)}</span>
          ) : null}
          {hasFeedback(item) ? (
            <span className={`ec-tag${item.sentiment.negativePct >= 15 ? " warn" : ""}`}>
              {t("Support {sup}% · Criticism {cri}%", {
                sup: item.sentiment.positivePct,
                cri: item.sentiment.negativePct,
              })}
            </span>
          ) : null}
        </div>

        {!item.lowSample && item.liveSummary.viewpoints.length > 0 ? (
          <section className="ec-wb-sheet-sec">
            <h3 className="ec-wb-sec-h3">{t("Viewpoints")}</h3>
            {item.liveSummary.consensus ? (
              <div className="ec-agree-band">
                <span className="ec-agree-mark">{t("Consensus")}</span>
                <p className="ec-agree-text">{item.liveSummary.consensus}</p>
              </div>
            ) : null}
            <div className="ec-wb-vp-stack">
              {item.liveSummary.viewpoints.map((vp) => (
                <article key={vp.id} className={`ec-wb-vp-card ${vp.sentiment}`}>
                  <div className="ec-wb-vp-head">
                    <strong>{clusterTitleOf(vp, t)}</strong>
                    <span className="ec-muted">{t("{n} people · {pct}%", { n: vp.authors, pct: vp.sharePct })}</span>
                  </div>
                  <p className="ec-wb-vp-desc">{clusterThesisOf(vp, t)}</p>
                  {vp.quote ? (
                    <blockquote className="ec-wb-vp-quote">
                      “{vp.quote}”{vp.quoteAuthor ? ` — ${vp.quoteAuthor}` : ""}
                    </blockquote>
                  ) : null}
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {item.replies.length > 0 ? (
          <section className="ec-wb-sheet-sec">
            <h3 className="ec-wb-sec-h3">{t("Comments ({n})", { n: item.replies.length })}</h3>
            <div className="ec-evidence-list">
              {item.replies.slice(0, 10).map((r) => {
                const sent: EchoSentiment = sentimentOfMention(r);
                return (
                  <article key={r.key} className="ec-ev-card">
                    <div className="ec-ev-top">
                      <PlatformPill pf={r.pf} />
                      <span className={`ec-sent-pill ec-sent-${sent}`}>
                        {sent === "positive" ? t("Support") : sent === "negative" ? t("Criticism") : t("Suggestion")}
                      </span>
                      {r.author ? <span className="ec-ev-author">@{r.author}</span> : null}
                      {r.at ? <span className="ec-muted">{ymdLabel(r.at)}</span> : null}
                    </div>
                    {r.quote || r.title ? <p className="ec-ev-quote">{r.quote || r.title}</p> : null}
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}
      </div>
    </Sheet>
  );
}

function PostsStream(props: {
  readonly posts: readonly EchoContentItem[];
  readonly showPlatformCol: boolean;
  readonly echoProps: EchoProps;
}): ReactNode {
  const { posts, showPlatformCol, echoProps } = props;
  const { useStore, actions, keys, t } = echoProps;
  const query = useStore((s) => s.postQuery);
  const postSlice = useStore((s) => s.postSlice);
  const pfFilter = useStore((s) => s.pfFilter);
  const dayFilter = useStore((s) => s.dayFilter);
  const postDensity = useStore((s) => s.postDensity);
  const tableSort = useStore((s) => s.tableSort);
  const page = useStore((s) => s.page);
  const openTopics = useStore((s) => s.openTopics);

  const [activePostKey, setActivePostKey] = useState<string | null>(null);

  const platformPosts = useMemo(
    () => (!showPlatformCol || pfFilter === "all" ? posts : posts.filter((p) => p.pf === pfFilter)),
    [showPlatformCol, pfFilter, posts],
  );
  const scored = platformPosts.filter(hasFeedback);
  const criticismCount = scored.filter((p) => p.sentiment.negativePct >= 15).length;
  const showSaves = platformPosts.some((p) => p.saves !== undefined);
  const slice = (postSlice === "criticism" && !scored.length) || (postSlice === "saved" && !showSaves) ? "all" : postSlice;
  const savedThreshold = useMemo(() => {
    const vals = platformPosts.flatMap((p) => (p.saves === undefined ? [] : [p.saves])).sort((a, b) => b - a);
    return Math.max(1, vals[Math.min(vals.length - 1, Math.floor(vals.length * 0.35))] ?? 1);
  }, [platformPosts]);
  const mostSavedCount = platformPosts.filter((p) => (p.saves ?? 0) >= savedThreshold).length;

  const platforms = useMemo(() => [...new Set(posts.map((p) => p.pf))], [posts]);

  const filtered = useMemo(() => {
    const kw = query.trim().toLowerCase();
    const out = platformPosts.filter((p) => {
      if (dayFilter && shortDayOf(p.at) !== dayFilter) return false;
      if (slice === "criticism" && (!hasFeedback(p) || p.sentiment.negativePct < 15)) return false;
      if (slice === "saved" && (p.saves ?? 0) < savedThreshold) return false;
      if (kw) {
        const vpText = p.liveSummary.viewpoints.map((v) => `${v.title} ${v.quote}`).join(" ");
        const hay = `${p.title} ${p.topicLabel} ${p.account} ${vpText}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (tableSort === "views") return (b.views ?? -1) - (a.views ?? -1);
      if (tableSort === "saves") return (b.saves ?? -1) - (a.saves ?? -1);
      if (tableSort === "criticism") {
        const bCri = b.lowSample ? -1 : b.sentiment.negativePct;
        const aCri = a.lowSample ? -1 : a.sentiment.negativePct;
        return bCri - aCri || b.replyAuthors - a.replyAuthors;
      }
      return (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng;
    });

    return out;
  }, [dayFilter, platformPosts, query, savedThreshold, slice, tableSort]);

  const showSummary = filtered.some(hasFeedback);
  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pageItems = filtered.slice(startIdx, startIdx + PAGE_SIZE);

  const topicGroups = useMemo(() => {
    const map = new Map<
      string,
      {
        readonly key: string;
        readonly title: string;
        readonly items: EchoContentItem[];
        maxCriticism: number | undefined;
      }
    >();
    for (const p of filtered) {
      let g = map.get(p.topicKey);
      if (!g) {
        g = { key: p.topicKey, title: p.topicLabel, items: [], maxCriticism: undefined };
        map.set(p.topicKey, g);
      }
      g.items.push(p);
      if (hasFeedback(p) && (g.maxCriticism === undefined || p.sentiment.negativePct > g.maxCriticism)) {
        g.maxCriticism = p.sentiment.negativePct;
      }
    }
    return [...map.values()];
  }, [filtered]);

  const activeItem = filtered.find((p) => p.key === activePostKey) ?? posts.find((p) => p.key === activePostKey) ?? null;
  const sortMark = (k: EchoTableSort): string => (tableSort === k ? " ↓" : "");

  return (
    <div className="ec-wb-stream">
      <div className="ec-wb-toolbar">
        <div className="ec-wb-toolbar-left">
          <input
            type="search"
            className="ec-input ec-wb-search"
            value={query}
            onChange={(ev) => {
              actions.setPostQuery(ev.target.value);
              actions.setPage(1);
            }}
            placeholder={t("Search posts")}
            aria-label={t("Search posts")}
          />

          <div className="ec-wb-slices">
            {(
              [
                ["all", `${t("All")} (${platformPosts.length})`],
                ["criticism", `${t("With Criticism")} (${criticismCount})`],
                ["saved", `${t("Most Saved")} (${mostSavedCount})`],
              ] as const
            )
              .filter(([k]) => k === "all" || (k === "criticism" ? scored.length > 0 : showSaves))
              .map(([k, lbl]) => (
                <button key={k} type="button" className={`ec-chip${slice === k ? " on" : ""}`} onClick={() => actions.setPostSlice(k)}>
                  {lbl}
                </button>
              ))}
          </div>

          {dayFilter ? (
            <button type="button" className="ec-chip on" onClick={() => actions.setDayFilter(dayFilter)}>
              {dayFilter} ({filtered.length}) ✕
            </button>
          ) : null}
        </div>

        <div className="ec-wb-toolbar-right">
          {showPlatformCol && platforms.length > 1 ? (
            <div className="ec-seg">
              <button
                type="button"
                className={`ec-seg-btn${pfFilter === "all" ? " on" : ""}`}
                onClick={() => {
                  actions.setPfFilter("all");
                  actions.setPage(1);
                }}
              >
                {t("All")}
              </button>
              {platforms.map((pf) => (
                <button
                  key={pf}
                  type="button"
                  className={`ec-seg-btn${pfFilter === pf ? " on" : ""}`}
                  onClick={() => {
                    actions.setPfFilter(pfFilter === pf ? "all" : pf);
                    actions.setPage(1);
                  }}
                >
                  {platformName(pf, t)}
                </button>
              ))}
            </div>
          ) : null}

          {showPlatformCol ? (
            <div className="ec-seg">
              <button
                type="button"
                className={`ec-seg-btn${postDensity === "posts" ? " on" : ""}`}
                onClick={() => actions.setPostDensity("posts")}
              >
                {t("By Post")}
              </button>
              <button
                type="button"
                className={`ec-seg-btn${postDensity === "topics" ? " on" : ""}`}
                onClick={() => actions.setPostDensity("topics")}
              >
                {t("By Topic")}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="ec-wb-card ec-empty-box">
          <p>{posts.length === 0 ? t("No posts yet.") : t("No matching posts.")}</p>
        </div>
      ) : postDensity === "topics" && showPlatformCol ? (
        <div className="ec-wb-card ec-wb-table-wrap">
          <table className="ec-wb-table">
            <thead>
              <tr>
                <th>{t("Topics ({n})", { n: topicGroups.length })}</th>
                <th>{t("Platforms")}</th>
                <th className="num">{viewsLabel(filtered, t)}</th>
                <th className="num">{t("Likes")}</th>
                <th className="num">{t("Comments")}</th>
                {showSaves ? <th className="num">{t("Saves")}</th> : null}
                <th>{t("Feedback")}</th>
              </tr>
            </thead>
            <tbody>
              {topicGroups.map((g, gIdx) => {
                const isOpen = openTopics[g.key] ?? gIdx === 0;
                const pfs = [...new Set(g.items.map((x) => platformName(x.pf, t)))].join(" · ");
                return (
                  <TopicGroupRows
                    key={g.key}
                    group={g}
                    showSaves={showSaves}
                    platformsLabel={pfs}
                    open={isOpen}
                    onToggle={() => actions.toggleTopic(g.key)}
                    onSelectPost={(k) => setActivePostKey(k)}
                    t={t}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="ec-wb-card">
          <div className="ec-wb-table-wrap ec-wb-desktop-only">
            <table className="ec-wb-table">
              <thead>
                <tr>
                  <th>
                    <button
                      type="button"
                      className={`ec-wb-sort${tableSort === "date" ? " on" : ""}`}
                      onClick={() => actions.setTableSort("date")}
                    >
                      {t("Date")}
                      {sortMark("date")}
                    </button>
                  </th>
                  {showPlatformCol ? <th>{t("Platform")}</th> : null}
                  <th>{t("Title")}</th>
                  <th className="num">
                    <button
                      type="button"
                      className={`ec-wb-sort${tableSort === "views" ? " on" : ""}`}
                      onClick={() => actions.setTableSort("views")}
                    >
                      {viewsLabel(filtered, t)}
                      {sortMark("views")}
                    </button>
                  </th>
                  <th className="num">{t("Likes")}</th>
                  <th className="num">{t("Comments")}</th>
                  {showSaves ? (
                    <th className="num">
                      <button
                        type="button"
                        className={`ec-wb-sort${tableSort === "saves" ? " on" : ""}`}
                        onClick={() => actions.setTableSort("saves")}
                      >
                        {t("Saves")}
                        {sortMark("saves")}
                      </button>
                    </th>
                  ) : null}
                  <th>
                    <button
                      type="button"
                      className={`ec-wb-sort${tableSort === "criticism" ? " on" : ""}`}
                      onClick={() => actions.setTableSort("criticism")}
                    >
                      {t("Feedback")}
                      {sortMark("criticism")}
                    </button>
                  </th>
                  {showSummary ? <th>{t("Summary")}</th> : null}
                </tr>
              </thead>
              <tbody>
                {pageItems.map((item) => {
                  return (
                    <tr
                      key={item.key}
                      className="ec-wb-row ec-followup-row"
                      tabIndex={0}
                      onClick={() => setActivePostKey(item.key)}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          setActivePostKey(item.key);
                        }
                      }}
                    >
                      <td className="ec-muted">{shortDayOf(item.at)}</td>
                      {showPlatformCol ? (
                        <td>
                          <PlatformPill pf={item.pf} />
                        </td>
                      ) : null}
                      <td>
                        <strong className="ec-wb-row-title">{item.title}</strong>
                      </td>
                      <td className="num">
                        <strong>{countLabel(item.views)}</strong>
                      </td>
                      <td className="num">{countLabel(item.likes)}</td>
                      <td className="num">{countLabel(item.platformReplies)}</td>
                      {showSaves ? <td className="num">{countLabel(item.saves)}</td> : null}
                      <td className="ec-wb-post-feedback">
                        {!hasFeedback(item) ? (
                          <span className="ec-muted">{feedbackStatus(item, t)}</span>
                        ) : (
                          <div className="ec-wb-feedback-cell">
                            <div className="ec-wb-microbar short">
                              {item.sentiment.positivePct > 0 ? (
                                <div className="seg-sup" style={{ width: `${item.sentiment.positivePct}%` }} />
                              ) : null}
                              {item.sentiment.neutralPct > 0 ? (
                                <div className="seg-que" style={{ width: `${item.sentiment.neutralPct}%` }} />
                              ) : null}
                              {item.sentiment.negativePct > 0 ? (
                                <div className="seg-cri" style={{ width: `${item.sentiment.negativePct}%` }} />
                              ) : null}
                            </div>
                            <span>
                              {t("Support {sup}% · Criticism {cri}%", {
                                sup: item.sentiment.positivePct,
                                cri: item.sentiment.negativePct,
                              })}
                            </span>
                          </div>
                        )}
                      </td>
                      {showSummary ? (
                        <td>
                          {hasFeedback(item) ? (
                            <span className={`ec-wb-focus-tag${item.sentiment.negativePct >= 15 ? " warn" : ""}`}>
                              {focusSummaryOf(item, t)}
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="ec-wb-mobile-only">
            {pageItems.map((item) => (
              <button key={item.key} type="button" className="ec-wb-mobile-row" onClick={() => setActivePostKey(item.key)}>
                <div className="ec-wb-mobile-top">
                  <strong>{item.title}</strong>
                  <span className="ec-muted">{shortDayOf(item.at)}</span>
                </div>
                <div className="ec-wb-mobile-sub">
                  <span>{platformName(item.pf, t)}</span>
                  <span>{focusSummaryOf(item, t)}</span>
                </div>
                <PostCounts item={item} t={t} />
              </button>
            ))}
          </div>

          {filtered.length > PAGE_SIZE ? (
            <div className="ec-wb-pager">
              <span className="ec-muted">
                {t("{from}–{to} of {total}", {
                  from: startIdx + 1,
                  to: Math.min(filtered.length, startIdx + PAGE_SIZE),
                  total: filtered.length,
                })}
              </span>
              <div className="ec-wb-pager-btns">
                <button type="button" className="ec-btn small" disabled={safePage <= 1} onClick={() => actions.setPage(safePage - 1)}>
                  {t("Previous")}
                </button>
                {Array.from({ length: Math.min(5, totalPages) }, (_, idx) => idx + 1).map((pNo) => (
                  <button
                    key={pNo}
                    type="button"
                    className={`ec-btn small${safePage === pNo ? " primary" : ""}`}
                    onClick={() => actions.setPage(pNo)}
                  >
                    {pNo}
                  </button>
                ))}
                <button
                  type="button"
                  className="ec-btn small"
                  disabled={safePage >= totalPages}
                  onClick={() => actions.setPage(safePage + 1)}
                >
                  {t("Next")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {activeItem ? (
        <PostDetailSheet
          item={activeItem}
          list={filtered}
          keys={keys}
          onSelectKey={(k) => setActivePostKey(k)}
          onClose={() => setActivePostKey(null)}
          t={t}
        />
      ) : null}
    </div>
  );
}

function TopicGroupRows(props: {
  readonly group: {
    readonly key: string;
    readonly title: string;
    readonly items: readonly EchoContentItem[];
    readonly maxCriticism: number | undefined;
  };
  readonly platformsLabel: string;
  readonly showSaves: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onSelectPost: (key: string) => void;
  readonly t: T;
}): ReactNode {
  const { group, platformsLabel, showSaves, open, onToggle, onSelectPost, t } = props;
  return (
    <>
      <tr
        className="ec-wb-topic-row"
        tabIndex={0}
        onClick={onToggle}
        onKeyDown={(ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            onToggle();
          }
        }}
      >
        <td>
          <strong>
            {open ? "▾ " : "▸ "}
            {group.title}
          </strong>{" "}
          <span className="ec-tag">{t("{n, plural, one {# post} other {# posts}}", { n: group.items.length })}</span>
        </td>
        <td className="ec-muted">{platformsLabel}</td>
        <td className="num">
          <strong>{countLabel(sumCount(group.items, "views"))}</strong>
        </td>
        <td className="num">{countLabel(sumCount(group.items, "likes"))}</td>
        <td className="num">{countLabel(sumCount(group.items, "platformReplies"))}</td>
        {showSaves ? <td className="num">{countLabel(sumCount(group.items, "saves"))}</td> : null}
        <td>
          {group.maxCriticism === undefined ? (
            <span className="ec-muted">{t("Not enough feedback")}</span>
          ) : (
            <span className={`ec-wb-focus-tag${group.maxCriticism >= 15 ? " warn" : " muted"}`}>
              {t("{pct}% criticism", { pct: group.maxCriticism })}
            </span>
          )}
        </td>
      </tr>
      {open
        ? group.items.map((p) => (
            <tr
              key={p.key}
              className="ec-wb-row ec-wb-subrow"
              tabIndex={0}
              onClick={() => onSelectPost(p.key)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" || ev.key === " ") {
                  ev.preventDefault();
                  onSelectPost(p.key);
                }
              }}
            >
              <td className="ec-wb-subcell">
                <PlatformPill pf={p.pf} /> <span>{p.title}</span>
              </td>
              <td className="ec-muted">{shortDayOf(p.at)}</td>
              <td className="num">{countLabel(p.views)}</td>
              <td className="num">{countLabel(p.likes)}</td>
              <td className="num">{countLabel(p.platformReplies)}</td>
              {showSaves ? <td className="num">{countLabel(p.saves)}</td> : null}
              <td>
                {!hasFeedback(p)
                  ? focusSummaryOf(p, t)
                  : t("Support {sup}% · Criticism {cri}%", {
                      sup: p.sentiment.positivePct,
                      cri: p.sentiment.negativePct,
                    })}
              </td>
            </tr>
          ))
        : null}
    </>
  );
}

const STEP_WHY: Readonly<Record<string, string>> = {
  "no key configured": "No access key",
  "no Instagram account": "No Instagram account",
  "quota cap reached": "Limit reached",
  stopped: "Stopped",
};

function channelStatusText(ch: EchoJobView["channels"][number], t: T): string {
  if (ch.status === "queued") return t("Waiting");
  if (ch.status === "running") return t("Searching");
  if (ch.status === "done") {
    const found = t("{n, plural, one {# result} other {# results}}", { n: ch.found });
    return ch.why === "public profile only" ? [found, t("Public profile only")].join(" · ") : found;
  }
  const why = ch.why ? (STEP_WHY[ch.why] ? t(STEP_WHY[ch.why] as string) : ch.why) : "";
  const head = ch.status === "skipped" ? t("Skipped") : t("Failed");
  return why ? `${head} · ${why}` : head;
}

function SyncPanel(props: {
  readonly job: EchoJobView | undefined;
  readonly starting: boolean;
  readonly title: string;
  readonly canStop: boolean;
  readonly onStop: () => void;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const { job, starting, title, canStop, onStop, onClose, t } = props;
  const live = job !== undefined && (job.state === "running" || job.state === "judging");
  const total = job?.channels.length ?? 0;
  const settled = job ? job.channels.filter((c) => c.status === "done" || c.status === "skipped" || c.status === "failed").length : 0;
  const pct = job === undefined ? 4 : job.state === "running" ? Math.max(6, Math.round((settled / Math.max(1, total)) * 85)) : 100;
  const headline = !job
    ? t("Starting…")
    : job.state === "running"
      ? t("Searching channels")
      : job.state === "judging"
        ? t("Sorting results")
        : job.state === "done"
          ? t("Done")
          : job.state === "stopped"
            ? t("Stopped")
            : t("Failed");
  const empty = job !== undefined && job.state === "done" && job.kept === 0 && job.unsure === 0;
  if (!job && !starting) return null;
  return (
    <section className="ec-wb-card ec-wb-sync" aria-live="polite">
      <div className="ec-wb-sync-top">
        <strong>{title}</strong>
        <span className={`ec-tag${job?.state === "failed" ? " warn" : ""}`}>{headline}</span>
        <span className="ec-wb-sync-ops">
          {live && canStop ? (
            <button type="button" className="ec-btn small" onClick={onStop}>
              {t("Stop")}
            </button>
          ) : null}
          {!live && job ? (
            <button type="button" className="ec-btn small" onClick={onClose}>
              {t("Close")}
            </button>
          ) : null}
        </span>
      </div>
      <div
        className={`ec-wb-sync-bar${live || !job ? " live" : ""}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <i style={{ width: `${pct}%` }} />
      </div>
      {job && job.channels.length > 0 ? (
        <ul className="ec-wb-sync-steps">
          {job.channels.map((ch) => (
            <li key={ch.id} className={`st-${ch.status}`}>
              <span>{platformName(ch.id, t)}</span>
              <span className="ec-muted">{channelStatusText(ch, t)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {job ? (
        <p className="ec-wb-sync-sum ec-muted">
          {t("Found {found} · Kept {kept} · To review {unsure}", { found: job.found, kept: job.kept, unsure: job.unsure })}
          {" · "}
          {t("Requests {calls} of {max}", { calls: job.calls, max: job.max })}
          {job.state === "failed" && job.error ? ` · ${job.error}` : ""}
          {empty ? ` · ${t("Nothing new found.")}` : ""}
        </p>
      ) : null}
    </section>
  );
}

export function EchoWorkbench(
  props: EchoProps & {
    readonly routeKind: "" | "accounts" | "posts" | "people";
    readonly accountKey: string;
    readonly closed: boolean;
    readonly loading?: boolean;
  },
): ReactNode {
  const {
    useEcho,
    useStore,
    actions,
    revisit,
    listenWatch,
    addLink,
    bindIdentity,
    go,
    toast,
    routeKind,
    accountKey,
    closed,
    loading = false,
    t,
  } = props;
  const { profiles, accounts, contents, people } = useWorkbenchData(useEcho);
  const viewerRole = useEcho((s) => s.viewerRole);
  const steward = useEcho((s) => s.steward);
  const residents = useEcho((s) => s.residents);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const maxCalls = useEcho((s) => s.service?.caps.run ?? 30);
  const syncRows = useEcho((s) => s.service?.sync);
  const audienceRows = useEcho((s) => s.service?.audiences);
  const { refreshService } = props;
  useEffect(() => {
    if (routeKind !== "accounts" || !svcAvailable || closed || loading) return;
    let pending = false;
    const refresh = () => {
      if (pending || document.hidden) return;
      pending = true;
      void refreshService()
        .catch(() => {})
        .finally(() => {
          pending = false;
        });
    };
    refresh();
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  }, [routeKind, refreshService, svcAvailable, closed, loading]);

  const scopeId = useStore((s) => s.scopeId);
  const metricTab = useStore((s) => s.metricTab);
  const rangeKey = useStore((s) => s.rangeKey);
  const dayFilter = useStore((s) => s.dayFilter);
  const accountBack = useStore((s) => s.accountBack);

  const [scopeOpen, setScopeOpen] = useState(false);
  const [accountMetric, setAccountMetric] = useState<"views" | "feedback">("views");
  const [syncBusy, setSyncBusy] = useState(false);
  const [dismissedAt, setDismissedAt] = useState(0);
  const jobs = useEcho((s) => s.jobs);
  const [newPostUrl, setNewPostUrl] = useState("");

  const effectiveScope = scopeId !== "all" && profiles.some((p) => p.id === scopeId) ? scopeId : "all";
  const activeProfile = profiles.find((p) => p.id === effectiveScope);

  const scopedAccounts = useMemo(
    () => (effectiveScope === "all" ? accounts : accounts.filter((a) => a.watchId === effectiveScope)),
    [accounts, effectiveScope],
  );

  const scopedPeople = useMemo((): readonly EchoPersonNode[] => {
    if (effectiveScope === "all" || !activeProfile) return people;
    const handleKeys = new Set(activeProfile.watch.handles.map((h) => `${h.pf.toLowerCase()}:${h.handle.toLowerCase()}`));
    const authorSet = new Set(activeProfile.watch.confirmed.map((m) => m.author.trim().replace(/^@/, "").toLowerCase()).filter(Boolean));
    return people.filter(
      (p) =>
        (activeProfile.watch.did !== undefined && p.did === activeProfile.watch.did) ||
        p.identities.some(
          (id) => handleKeys.has(`${id.pf.toLowerCase()}:${id.handle.toLowerCase()}`) || authorSet.has(id.handle.toLowerCase()),
        ),
    );
  }, [activeProfile, effectiveScope, people]);

  const anchorNow = useMemo(() => contents.reduce((mx, c) => Math.max(mx, c.at ?? 0), 0) || Date.now(), [contents]);
  const scopedContents = useMemo(() => {
    const windowMs = rangeKey === "7d" ? 7 * DAY_MS : rangeKey === "30d" ? 30 * DAY_MS : Number.POSITIVE_INFINITY;
    return contents.filter((c) => {
      if (effectiveScope !== "all" && c.watchId !== effectiveScope) return false;
      if (windowMs !== Number.POSITIVE_INFINITY && c.at !== undefined && c.at < anchorNow - windowMs) return false;
      return true;
    });
  }, [anchorNow, contents, effectiveScope, rangeKey]);

  const bins = useMemo(() => buildDailyBins(scopedContents, rangeKey), [rangeKey, scopedContents]);

  if (loading) {
    return (
      <div className="ec-wb-shell">
        <aside className="ec-wb-sidebar no-print" aria-label={t("Switch view")}>
          <SectionSkeleton variant="rows" rows={1} />
          <nav className="ec-wb-nav">
            <a className={`ec-wb-nav-item${routeKind === "" ? " on" : ""}`} href="/echo" data-replace="">
              <span>{t("Overview")}</span>
            </a>
            <a className={`ec-wb-nav-item${routeKind === "accounts" ? " on" : ""}`} href="/echo/accounts" data-replace="">
              <span>{t("Accounts")}</span>
            </a>
            <a className={`ec-wb-nav-item${routeKind === "posts" ? " on" : ""}`} href="/echo/posts" data-replace="">
              <span>{t("Published Posts")}</span>
            </a>
          </nav>
        </aside>
        <main className="ec-wb-stage">
          <SectionSkeleton variant="cards" rows={2} label={t("Overview")} />
        </main>
      </div>
    );
  }

  if (profiles.length === 0 && accounts.length === 0 && contents.length === 0 && routeKind === "") {
    return <EmptyProfilesView {...props} />;
  }

  const totalViews = sumCount(scopedContents, "views");
  const totalSaves = sumCount(scopedContents, "saves");
  const voicedPosts = scopedContents.filter(hasFeedback);
  const sumPos = voicedPosts.reduce((s, c) => s + c.sentiment.positive, 0);
  const sumNeu = voicedPosts.reduce((s, c) => s + c.sentiment.neutral, 0);
  const sumNeg = voicedPosts.reduce((s, c) => s + c.sentiment.negative, 0);
  const sumTot = sumPos + sumNeu + sumNeg;
  const supportPct = sumTot > 0 ? Math.round((sumPos / sumTot) * 100) : 0;
  const criticismPct = sumTot > 0 ? Math.round((sumNeg / sumTot) * 100) : 0;
  const questionPct = sumTot > 0 ? Math.max(0, 100 - supportPct - criticismPct) : 0;

  const canCreate = !closed && viewerRole !== "visitor";
  const canEditActive = !closed && Boolean(activeProfile?.canEditProfile);
  const canBindPeople = !closed && (steward || profiles.some((p) => p.canManage));
  const targetWatchIds =
    effectiveScope !== "all" ? (activeProfile?.canManage ? [effectiveScope] : []) : profiles.filter((p) => p.canManage).map((p) => p.id);
  const canSync = !closed && svcAvailable && targetWatchIds.length > 0;

  const targetJobs = targetWatchIds.map((id) => jobs.get(id)).filter((j): j is EchoJobView => j !== undefined);
  const latestJob = [...targetJobs].sort((a, b) => b.at - a.at)[0];
  const jobLive = targetJobs.some((j) => j.state === "running" || j.state === "judging");
  const syncActive = syncBusy || jobLive;
  const shownJob = latestJob && latestJob.at > dismissedAt ? latestJob : undefined;
  const shownJobCanStop = steward || Boolean(profiles.find((p) => p.id === shownJob?.event)?.canManage);
  const syncPanel = (
    <SyncPanel
      job={shownJob}
      starting={syncBusy && shownJob === undefined}
      title={profiles.find((p) => p.id === shownJob?.event)?.title ?? activeProfile?.title ?? t("All")}
      canStop={shownJobCanStop}
      onStop={() => {
        if (shownJob)
          void props.stop(shownJob.event).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
      }}
      onClose={() => setDismissedAt(shownJob?.at ?? Date.now())}
      t={t}
    />
  );

  const onSync = (): void => {
    if (!canSync || syncActive) return;
    setSyncBusy(true);
    setDismissedAt(0);
    const runs = targetWatchIds.map((id) => {
      const canDiscover = steward || Boolean(profiles.find((p) => p.id === id)?.canManage);
      return Promise.resolve(canDiscover ? listenWatch(id, maxCalls) : revisit(id));
    });
    void Promise.all(runs)
      .then((results) => {
        setSyncBusy(false);
        const refreshed = results.reduce<number>((sum, r) => sum + (typeof r === "number" ? r : 0), 0);
        if (refreshed > 0) {
          toast(t("{n, plural, one {# post refreshed} other {# posts refreshed}}", { n: refreshed }), false);
        }
      })
      .catch((err: unknown) => {
        setSyncBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  const decodedAccKey = accountKey ? decodeURIComponent(accountKey) : "";
  const activeAccount: EchoAccountSummary | undefined = decodedAccKey ? accounts.find((a) => a.key === decodedAccKey) : undefined;

  const syncOf = (account: EchoAccountSummary) =>
    syncRows?.find((row) => row.target === account.watchId && row.pf === account.pf && row.handle === account.handle.toLowerCase());
  const audienceOf = (account: EchoAccountSummary) =>
    audienceRows?.find((row) => row.target === account.watchId && row.pf === account.pf && row.handle === account.handle.toLowerCase());
  const renderMainPane = (): ReactNode => {
    if (routeKind === "accounts" && activeAccount) {
      const accountPosts = scopedContents.filter(
        (c) =>
          c.accountKey === activeAccount.key ||
          (c.pf.toLowerCase() === activeAccount.pf && c.account.toLowerCase() === activeAccount.handle.toLowerCase()),
      );
      const sync = syncOf(activeAccount);
      const accBins = buildDailyBins(accountPosts, rangeKey);
      const accViews = sumCount(accountPosts, "views");
      const accSaves = sumCount(accountPosts, "saves");
      const ownerProfile = profiles.find((p) => p.id === activeAccount.watchId);
      const canAddAccountPost = !closed && Boolean(ownerProfile?.canAddLink && activeAccount.watchId);

      const onAddOwnPost = (ev: FormEvent): void => {
        ev.preventDefault();
        if (!activeAccount.watchId || !parseUrlLocally(newPostUrl)) return;
        const raw = newPostUrl.trim();
        setNewPostUrl("");
        void addLink(activeAccount.watchId, raw, {
          role: "own",
          ...(activeAccount.pf === "ins" ? { accountKey: activeAccount.key } : {}),
        }).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
      };

      return (
        <div className="ec-wb-pane">
          <div className="ec-wb-head">
            <div className="ec-wb-head-title">
              <button type="button" className="ec-btn" onClick={() => go(accountBack === "accounts" ? "/echo/accounts" : "/echo")}>
                ← {accountBack === "accounts" ? t("Accounts") : t("Overview")}
              </button>
              <h2 className="ec-wb-h1">
                {platformName(activeAccount.pf, t)} · @{activeAccount.handle}
              </h2>
              <span className="ec-tag">{sourceLabelOf(activeAccount.sourceKind, t)}</span>
            </div>
            <span className="ec-muted">{activeAccount.ownerTitle}</span>
          </div>

          {sync ? <SyncSummary sync={sync} t={t} /> : null}
          <AudienceHistory pf={activeAccount.pf} available={audienceRows !== undefined} audience={audienceOf(activeAccount)} t={t} />
          <HeroTrendCard
            viewLabel={activeAccount.pf === "ins" ? t("Plays") : t("Views")}
            bins={accBins}
            activeTab={accountMetric}
            onSelectTab={(tb) => setAccountMetric(tb === "feedback" ? "feedback" : "views")}
            totalViews={accViews}
            totalSaves={accSaves}
            platformReplies={sumCount(accountPosts, "platformReplies")}
            hasFeedback={accountHasFeedback(activeAccount)}
            supportPct={activeAccount.sentiment.positivePct}
            criticismPct={activeAccount.sentiment.negativePct}
            questionPct={activeAccount.sentiment.neutralPct}
            totalPosts={accountPosts.length}
            accountCount={1}
            dayFilter={dayFilter}
            onSelectDay={(dk) => actions.setDayFilter(dk)}
            compactTwoTabs
            t={t}
          />

          {activeAccount.pf === "ins" ? (
            <div className="ec-wb-stat-pills">
              <span className="ec-tag">
                {t("Likes")} <strong>{countLabel(sumCount(accountPosts, "likes"))}</strong>
              </span>
              <span className="ec-tag">
                {t("Comments")} <strong>{countLabel(sumCount(accountPosts, "platformReplies"))}</strong>
              </span>
            </div>
          ) : null}
          {canAddAccountPost ? (
            <form className="ec-wb-inline-link" onSubmit={onAddOwnPost}>
              <input
                type="url"
                className="ec-input"
                value={newPostUrl}
                onChange={(ev) => setNewPostUrl(ev.target.value)}
                placeholder={t("Paste published post link")}
                aria-label={t("Paste published post link")}
              />
              <button type="submit" className="ec-btn" disabled={!newPostUrl.trim()}>
                {t("Add Post")}
              </button>
            </form>
          ) : null}

          <PostsStream posts={accountPosts} showPlatformCol={false} echoProps={props} />
        </div>
      );
    }

    if (routeKind === "people") {
      return (
        <div className="ec-wb-pane">
          <div className="ec-wb-head">
            <div className="ec-wb-head-title">
              <h2 className="ec-wb-h1">{t("People")}</h2>
              <div className="ec-seg">
                <button type="button" className="ec-seg-btn" onClick={() => go("/echo/accounts")}>
                  {t("Accounts")}
                </button>
                <button type="button" className="ec-seg-btn on" onClick={() => go("/echo/people")}>
                  {t("People")}
                </button>
              </div>
            </div>
            <div className="ec-wb-head-ops">
              {canEditActive && activeProfile ? (
                <a className="ec-btn" href={`/echo/edit/${encodeURIComponent(activeProfile.id)}`}>
                  {t("Edit")}
                </a>
              ) : null}
              {canSync ? (
                <button type="button" className="ec-btn" disabled={syncActive} onClick={onSync}>
                  {syncActive ? t("Syncing…") : t("Sync")}
                </button>
              ) : null}
              {canCreate ? (
                <a className="ec-btn primary" href="/echo/new">
                  {t("New Profile")}
                </a>
              ) : null}
            </div>
          </div>

          {syncPanel}
          {scopedPeople.length === 0 ? (
            <div className="ec-wb-card ec-empty-box">
              <p>{t("No members yet.")}</p>
            </div>
          ) : (
            <div className="ec-wb-card">
              <div className="ec-wb-table-wrap ec-wb-desktop-only">
                <table className="ec-wb-table">
                  <thead>
                    <tr>
                      <th>{t("Person")}</th>
                      <th>{t("Accounts")}</th>
                      <th className="num">{t("Published Posts")}</th>
                      <th className="num">{t("Comments")}</th>
                      <th className="num">{t("Views")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scopedPeople.map((person) => {
                      const primaryIdentity = person.identities[0];
                      return (
                        <tr key={person.id} className="ec-wb-row">
                          <td>
                            <strong>{person.name}</strong> {person.resident ? <span className="ec-tag">{t("Resident")}</span> : null}
                            {!person.did && canBindPeople && primaryIdentity && residents.length > 0 ? (
                              <div>
                                <select
                                  className="ec-select"
                                  defaultValue=""
                                  aria-label={t("Link resident")}
                                  onChange={(ev) => {
                                    const actorDid = ev.target.value;
                                    if (!actorDid) return;
                                    void bindIdentity({
                                      acct: primaryIdentity.acct ?? `${primaryIdentity.pf}:${primaryIdentity.handle}`,
                                      actorDid,
                                      ...(primaryIdentity.url ? { url: primaryIdentity.url } : {}),
                                    }).catch((err: unknown) => toast(err instanceof Error ? err.message : String(err), true));
                                  }}
                                >
                                  <option value="">{t("Link resident")}</option>
                                  {residents.map((r) => (
                                    <option key={r.did} value={r.did}>
                                      {r.name || (r.handle ? `@${r.handle}` : r.did)}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            ) : null}
                          </td>
                          <td>
                            <div className="ec-wb-discover-pills">
                              {person.identities.map((id) => (
                                <span key={`${id.pf}:${id.handle}`} className="ec-tag" title={id.acct}>
                                  {platformName(id.pf, t)} · @{id.handle}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="num">
                            <strong>{fmt.number(person.ownPostCount)}</strong>
                          </td>
                          <td className="num">{fmt.number(person.replyCount)}</td>
                          <td className="num">{person.views > 0 ? fmt.number(person.views) : "—"}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="ec-wb-mobile-only">
                {scopedPeople.map((person) => (
                  <div key={person.id} className="ec-wb-mobile-row">
                    <div className="ec-wb-mobile-top">
                      <strong>{person.name}</strong>
                      {person.resident ? <span className="ec-tag">{t("Resident")}</span> : null}
                    </div>
                    <div className="ec-wb-mobile-sub">
                      <span>{person.identities.map((id) => `@${id.handle}`).join(" · ")}</span>
                      <span>
                        {t("{n, plural, one {# post} other {# posts}}", { n: person.ownPostCount })} ·{" "}
                        {t("{n, plural, one {# comment} other {# comments}}", { n: person.replyCount })}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }

    if (routeKind === "accounts") {
      return (
        <div className="ec-wb-pane">
          <div className="ec-wb-head">
            <div className="ec-wb-head-title">
              <h2 className="ec-wb-h1">{t("Accounts")}</h2>
              <div className="ec-seg">
                <button type="button" className="ec-seg-btn on" onClick={() => go("/echo/accounts")}>
                  {t("Accounts")}
                </button>
                <button type="button" className="ec-seg-btn" onClick={() => go("/echo/people")}>
                  {t("People")}
                </button>
              </div>
            </div>
            <div className="ec-wb-head-ops">
              {canEditActive && activeProfile ? (
                <a className="ec-btn" href={`/echo/edit/${encodeURIComponent(activeProfile.id)}`}>
                  {t("Edit")}
                </a>
              ) : null}
              {canSync ? (
                <button type="button" className="ec-btn" disabled={syncActive} onClick={onSync}>
                  {syncActive ? t("Syncing…") : t("Sync")}
                </button>
              ) : null}
              {canCreate ? (
                <a className="ec-btn primary" href="/echo/new">
                  {t("New Profile")}
                </a>
              ) : null}
            </div>
          </div>

          {syncPanel}
          {scopedAccounts.length === 0 ? (
            <div className="ec-wb-card ec-empty-box">
              <p>{t("No accounts yet.")}</p>
            </div>
          ) : (
            <div className="ec-wb-card ec-audience-list">
              <div className="ec-wb-table-wrap ec-wb-desktop-only">
                <table className="ec-wb-table">
                  <thead>
                    <tr>
                      <th>{t("Account")}</th>
                      <th>{t("Profile")}</th>
                      <th className="ec-audience-cell">
                        {t("Followers")}
                        <span className="ec-audience-owner">{t("Since last count")}</span>
                      </th>
                      <th className="num">{t("Published Posts")}</th>
                      <th className="num">{viewsLabel(scopedAccounts, t)}</th>
                      <th className="num">{t("Likes")}</th>
                      <th className="num">{t("Comments")}</th>
                      <th className="num">{t("Saves")}</th>
                      <th>{t("Feedback")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scopedAccounts.map((acc) => (
                      <tr
                        key={acc.key}
                        className="ec-wb-row ec-acc-row"
                        tabIndex={0}
                        onClick={() => {
                          actions.setAccountBack("accounts");
                          go(`/echo/accounts/${encodeURIComponent(acc.key)}`);
                        }}
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter" || ev.key === " ") {
                            ev.preventDefault();
                            actions.setAccountBack("accounts");
                            go(`/echo/accounts/${encodeURIComponent(acc.key)}`);
                          }
                        }}
                      >
                        <td>
                          <PlatformPill pf={acc.pf} /> <strong>@{acc.handle}</strong>
                        </td>
                        <td>
                          {acc.ownerTitle} · <span className="ec-muted">{profileKindLabel(acc.profileKind ?? "org", t)}</span>
                          <span className="ec-audience-owner ec-muted" title={t("Source")}>
                            {sourceLabelOf(acc.sourceKind, t)}
                          </span>
                        </td>
                        <td className="ec-audience-cell">
                          <Audience pf={acc.pf} available={audienceRows !== undefined} audience={audienceOf(acc)} t={t} />
                        </td>
                        <td className="num">
                          <strong>{fmt.number(acc.postCount)}</strong>
                        </td>
                        <td className="num">{countLabel(acc.views)}</td>
                        <td className="num">{countLabel(acc.likes)}</td>
                        <td className="num">{countLabel(acc.platformReplies)}</td>
                        <td className="num">{countLabel(acc.saves)}</td>
                        <td>
                          {accountHasFeedback(acc) ? (
                            <span>
                              {t("Support {sup}% · Criticism {cri}%", {
                                sup: acc.sentiment.positivePct,
                                cri: acc.sentiment.negativePct,
                              })}
                            </span>
                          ) : (
                            <span className="ec-muted">{feedbackStatus(acc, t)}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="ec-wb-mobile-only">
                {scopedAccounts.map((acc) => (
                  <button
                    key={acc.key}
                    type="button"
                    className="ec-wb-mobile-row"
                    onClick={() => {
                      actions.setAccountBack("accounts");
                      go(`/echo/accounts/${encodeURIComponent(acc.key)}`);
                    }}
                  >
                    <div className="ec-wb-mobile-top">
                      <strong>
                        {platformName(acc.pf, t)} · @{acc.handle}
                      </strong>
                      <span className="ec-tag">{sourceLabelOf(acc.sourceKind, t)}</span>
                    </div>
                    <div className="ec-wb-mobile-sub">
                      <span>
                        {acc.ownerTitle} · {t("{n, plural, one {# post} other {# posts}}", { n: acc.postCount })}
                      </span>
                      <span>
                        {accountHasFeedback(acc) ? t("{pct}% support", { pct: acc.sentiment.positivePct }) : feedbackStatus(acc, t)}
                      </span>
                    </div>
                    <div className="ec-wb-mobile-sub">
                      <span>
                        {t("Followers")}
                        {audienceOf(acc)?.change !== undefined ? <> · {t("Since last count")}</> : null}
                      </span>
                      <Audience pf={acc.pf} available={audienceRows !== undefined} audience={audienceOf(acc)} t={t} />
                    </div>
                    <PostCounts item={acc} t={t} />
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      );
    }

    if (routeKind === "posts") {
      return (
        <div className="ec-wb-pane">
          <div className="ec-wb-head">
            <h2 className="ec-wb-h1">{t("Published Posts")}</h2>
            <div className="ec-wb-head-ops">
              {canEditActive && activeProfile ? (
                <a className="ec-btn" href={`/echo/edit/${encodeURIComponent(activeProfile.id)}`}>
                  {t("Edit")}
                </a>
              ) : null}
              {canSync ? (
                <button type="button" className="ec-btn" disabled={syncActive} onClick={onSync}>
                  {syncActive ? t("Syncing…") : t("Sync")}
                </button>
              ) : null}
            </div>
          </div>
          {syncPanel}
          <PostsStream posts={scopedContents} showPlatformCol echoProps={props} />
        </div>
      );
    }

    const topSavedPost = scopedContents.filter((c) => (c.saves ?? 0) > 0).sort((a, b) => (b.saves ?? -1) - (a.saves ?? -1))[0];
    const topSuggestionPost = voicedPosts.find((c) => c.liveSummary.viewpoints.some((v) => v.sentiment === "neutral"));
    const criticismPosts = voicedPosts.filter((c) => c.sentiment.negativePct >= 15);
    const topCriticismPost = criticismPosts[0];

    const jumpSlice = (sl: EchoPostSlice): void => {
      actions.setPostSlice(sl);
      go("/echo/posts");
    };

    return (
      <div className="ec-wb-pane">
        <div className="ec-wb-head">
          <h2 className="ec-wb-h1">{t("Overview")}</h2>
          <div className="ec-wb-head-ops">
            <div className="ec-seg">
              {(
                [
                  ["7d", t("7 Days")],
                  ["30d", t("30 Days")],
                  ["all", t("All")],
                ] as const
              ).map(([rk, lbl]) => (
                <button
                  key={rk}
                  type="button"
                  className={`ec-seg-btn${rangeKey === rk ? " on" : ""}`}
                  onClick={() => actions.setRangeKey(rk)}
                >
                  {lbl}
                </button>
              ))}
            </div>
            {canEditActive && activeProfile ? (
              <a className="ec-btn" href={`/echo/edit/${encodeURIComponent(activeProfile.id)}`}>
                {t("Edit")}
              </a>
            ) : null}
            {canSync ? (
              <button type="button" className="ec-btn" disabled={syncActive} onClick={onSync}>
                {syncActive ? t("Syncing…") : t("Sync")}
              </button>
            ) : null}
            {steward && !closed ? (
              <a className="ec-btn" href="/echo/settings">
                {t("Channels")}
              </a>
            ) : null}
          </div>
        </div>

        {syncPanel}

        <HeroTrendCard
          bins={bins}
          activeTab={metricTab}
          onSelectTab={(tb) => actions.setMetricTab(tb)}
          totalViews={totalViews}
          viewLabel={viewsLabel(scopedAccounts, t)}
          totalSaves={totalSaves}
          platformReplies={sumCount(scopedContents, "platformReplies")}
          hasFeedback={sumTot > 0}
          supportPct={supportPct}
          criticismPct={criticismPct}
          questionPct={questionPct}
          totalPosts={scopedContents.length}
          accountCount={scopedAccounts.length}
          dayFilter={dayFilter}
          onSelectDay={(dk) => {
            actions.setDayFilter(dk);
            go("/echo/posts");
          }}
          t={t}
        />

        {scopedContents.length > 0 ? (
          <div className="ec-wb-digest">
            <button type="button" className="ec-wb-digest-cell" onClick={() => jumpSlice("saved")}>
              <div className="ec-wb-digest-top">
                <span className="ec-wb-digest-k sup">{t("Most Saved")}</span>
                <span className="ec-muted">→</span>
              </div>
              <strong className="ec-wb-digest-v">{topSavedPost?.title ?? "—"}</strong>
            </button>
            <button type="button" className="ec-wb-digest-cell" onClick={() => jumpSlice("all")}>
              <div className="ec-wb-digest-top">
                <span className="ec-wb-digest-k que">{t("Suggestions")}</span>
                <span className="ec-muted">→</span>
              </div>
              <strong className="ec-wb-digest-v">
                {topSuggestionPost?.title ?? (voicedPosts.length ? t("None") : t("Not enough feedback"))}
              </strong>
            </button>
            <button type="button" className="ec-wb-digest-cell" disabled={!voicedPosts.length} onClick={() => jumpSlice("criticism")}>
              <div className="ec-wb-digest-top">
                <span className="ec-wb-digest-k cri">{t("Criticisms")}</span>
                {voicedPosts.length ? <span className="ec-tag warn">{criticismPosts.length}</span> : null}
              </div>
              <strong className="ec-wb-digest-v">
                {topCriticismPost?.title ?? (voicedPosts.length ? t("None") : t("Not enough feedback"))}
              </strong>
            </button>
          </div>
        ) : null}

        <div className="ec-wb-secbar">
          <h2 className="ec-wb-sec-h2">{t("Accounts")}</h2>
          {canCreate ? (
            <a className="ec-link-subtle" href="/echo/new">
              {t("New Profile")}
            </a>
          ) : null}
        </div>

        {scopedAccounts.length === 0 ? (
          <div className="ec-wb-card ec-empty-box">
            <p>{t("No accounts yet.")}</p>
          </div>
        ) : (
          <div className="ec-wb-card">
            {scopedAccounts.map((acc) => {
              return (
                <button
                  key={acc.key}
                  type="button"
                  className="ec-wb-acc-row"
                  onClick={() => {
                    actions.setAccountBack("overview");
                    go(`/echo/accounts/${encodeURIComponent(acc.key)}`);
                  }}
                >
                  <div className="ec-wb-acc-who">
                    <div className="ec-wb-acc-line">
                      <PlatformPill pf={acc.pf} />
                      <strong>@{acc.handle}</strong>
                    </div>
                    <span className="ec-muted">
                      {acc.ownerTitle} · {profileKindLabel(acc.profileKind ?? "org", t)} ·{" "}
                      {t("{n, plural, one {# post} other {# posts}}", { n: acc.postCount })} · {sourceLabelOf(acc.sourceKind, t)}
                    </span>
                  </div>

                  <div className="ec-wb-acc-nums">
                    <div>
                      <span className="ec-muted">{acc.pf === "ins" ? t("Plays") : t("Views")}</span>
                      <strong>{countLabel(acc.views)}</strong>
                    </div>
                    <div>
                      <span className="ec-muted">{t("Likes")}</span>
                      <strong>{countLabel(acc.likes)}</strong>
                    </div>
                    <div>
                      <span className="ec-muted">{t("Comments")}</span>
                      <strong>{countLabel(acc.platformReplies)}</strong>
                    </div>
                    {acc.saves !== undefined ? (
                      <div>
                        <span className="ec-muted">{t("Saves")}</span>
                        <strong>{countLabel(acc.saves)}</strong>
                      </div>
                    ) : null}
                  </div>

                  <div className="ec-wb-acc-stance">
                    <div className="ec-wb-acc-stline">
                      <span>
                        {accountHasFeedback(acc)
                          ? t("Support {sup}% · Criticism {cri}%", {
                              sup: acc.sentiment.positivePct,
                              cri: acc.sentiment.negativePct,
                            })
                          : feedbackStatus(acc, t)}
                      </span>
                      {acc.replyCount > 0 ? <span className="ec-muted">{fmt.number(acc.replyCount)}</span> : null}
                    </div>
                    {accountHasFeedback(acc) ? (
                      <div className="ec-wb-microbar">
                        {acc.sentiment.positivePct > 0 ? (
                          <div className="seg-sup" style={{ width: `${acc.sentiment.positivePct}%` }} />
                        ) : null}
                        {acc.sentiment.neutralPct > 0 ? (
                          <div className="seg-que" style={{ width: `${acc.sentiment.neutralPct}%` }} />
                        ) : null}
                        {acc.sentiment.negativePct > 0 ? (
                          <div className="seg-cri" style={{ width: `${acc.sentiment.negativePct}%` }} />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="ec-wb-shell">
      <aside className="ec-wb-sidebar no-print" aria-label={t("Switch view")}>
        <div className="ec-wb-scope-box">
          <button type="button" className="ec-wb-scope-btn" aria-expanded={scopeOpen} onClick={() => setScopeOpen((prev) => !prev)}>
            <div className="ec-wb-scope-txt">
              <strong>{activeProfile ? activeProfile.title : t("All")}</strong>
              <span className="ec-muted">
                {activeProfile
                  ? `${profileKindLabel(activeProfile.kind, t)} · ${t("{n, plural, one {# account} other {# accounts}}", { n: activeProfile.accountCount })}`
                  : `${t("{p, plural, one {# profile} other {# profiles}}", { p: profiles.length })} · ${t("{n, plural, one {# account} other {# accounts}}", { n: accounts.length })}`}
              </span>
            </div>
            <span aria-hidden="true">▾</span>
          </button>

          {scopeOpen ? (
            <div className="ec-wb-popover">
              <button
                type="button"
                className={`ec-wb-pop-item${effectiveScope === "all" ? " on" : ""}`}
                onClick={() => {
                  actions.setScopeId("all");
                  setScopeOpen(false);
                }}
              >
                <strong>{t("All")}</strong>
                <span className="ec-muted">{t("{n, plural, one {# account} other {# accounts}}", { n: accounts.length })}</span>
              </button>
              {profiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`ec-wb-pop-item${effectiveScope === p.id ? " on" : ""}`}
                  onClick={() => {
                    actions.setScopeId(p.id);
                    setScopeOpen(false);
                  }}
                >
                  <span>
                    <strong>{p.title}</strong> · {profileKindLabel(p.kind, t)}
                  </span>
                  <span className="ec-muted">{p.accountCount}</span>
                </button>
              ))}
              {canCreate ? (
                <a className="ec-wb-pop-item add" href="/echo/new" onClick={() => setScopeOpen(false)}>
                  {t("New Profile")}
                </a>
              ) : null}
            </div>
          ) : null}
        </div>

        <nav className="ec-wb-nav">
          <a className={`ec-wb-nav-item${routeKind === "" ? " on" : ""}`} href="/echo" data-replace="">
            <span>{t("Overview")}</span>
          </a>
          <a
            className={`ec-wb-nav-item${routeKind === "accounts" || routeKind === "people" ? " on" : ""}`}
            href="/echo/accounts"
            data-replace=""
          >
            <span>{t("Accounts")}</span>
            <span className="ec-wb-nav-num">{scopedAccounts.length}</span>
          </a>
          <a className={`ec-wb-nav-item${routeKind === "posts" ? " on" : ""}`} href="/echo/posts" data-replace="">
            <span>{t("Published Posts")}</span>
            <span className="ec-wb-nav-num">{scopedContents.length}</span>
          </a>
        </nav>
      </aside>

      <main className="ec-wb-stage">{renderMainPane()}</main>
    </div>
  );
}
