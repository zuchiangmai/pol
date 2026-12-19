import { fmt } from "@pol/ui/helpers";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { deriveEchoFollowup, sentimentOfMention } from "../followup.ts";
import { identityKeyOf, normalizeAccountInput, UNLINKED_ACCOUNT_TARGET } from "../identity.ts";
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
  EchoSentiment,
} from "../model.ts";
import { parseUrlLocally } from "../records.ts";
import { Audience, AudienceHistory } from "./audience.tsx";
import { dailySeries } from "./lib/daily.ts";
import { platformName, viewpointText, wall, ymdLabel } from "./lib/ev.ts";
import type { EchoProps, T } from "./page.tsx";
import { PlatformPill } from "./parts.tsx";
import { DayBars, PlatformPicker, platformList } from "./platform-trend.tsx";
import type { EchoMetricTab, EchoRangeKey, EchoTableSort, EchoTopPostSort } from "./store.ts";

const DAY_MS = 86_400_000;
const PAGE_SIZE = 12;

interface ProfileOption {
  readonly id: string;
  readonly title: string;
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

function accountEntityIds(acc: Pick<EchoAccountSummary, "entityIds" | "watchId">): readonly string[] {
  if (acc.entityIds) return acc.entityIds;
  return acc.watchId ? [acc.watchId] : [];
}

function accountEntityLabel(acc: Pick<EchoAccountSummary, "entityTitles" | "ownerTitle" | "watchId" | "entityIds">, t: T): string {
  if (acc.entityTitles && acc.entityTitles.length > 0) return acc.entityTitles.join(" · ");
  if (acc.ownerTitle && (acc.watchId || (acc.entityIds && acc.entityIds.length > 0))) return acc.ownerTitle;
  return t("Unlinked");
}

function accountHasEntities(acc: Pick<EchoAccountSummary, "entityIds" | "watchId">): boolean {
  return accountEntityIds(acc).length > 0;
}

function viewsLabel(items: readonly { readonly pf: string }[], t: T): string {
  if (items.length && items.every((item) => item.pf === "wx")) return t("Reads");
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

function postInteractions(item: EchoContentItem): number {
  return item.likes !== undefined || item.platformReplies !== undefined || item.saves !== undefined
    ? (item.likes ?? 0) + (item.platformReplies ?? 0) + (item.saves ?? 0)
    : item.eng;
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

function useWorkbenchData(useEcho: EchoProps["useEcho"]) {
  return useEcho((s: Echo) => {
    const derived = !s.accounts || !s.contents ? deriveEchoFollowup(s.watchReports, s.reports) : undefined;
    const accounts = s.accounts ?? derived?.accounts ?? [];
    const contents = s.contents ?? derived?.contents ?? [];

    const profiles: ProfileOption[] = [];
    for (const w of s.watchReports.values()) {
      if (w.kind !== "creator") continue;
      const creatorW = w as EchoCreatorWatchView;
      const accCount = accounts.filter((a) => accountEntityIds(a).includes(creatorW.id)).length || creatorW.handles.length;
      profiles.push({
        id: creatorW.id,
        title: creatorW.title,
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
      discoveredAccounts: s.discoveredAccounts ?? [],
    };
  });
}

function EntityForm(props: {
  readonly echoProps: EchoProps;
  readonly existing?: EchoCreatorWatchView;
  readonly onSaved: (watchId: string) => void;
  readonly onDeleted?: () => void;
  readonly onCancel?: () => void;
}): ReactNode {
  const { echoProps, existing, onSaved, onDeleted, onCancel } = props;
  const { useEcho, saveWatch, deleteWatch, listenWatch, toast, t } = echoProps;
  const steward = useEcho((s) => s.steward);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const maxCalls = useEcho((s) => s.service?.caps.run ?? 30);
  const residents = useEcho((s) => s.residents);
  const badgeOptions = useEcho((s) => s.badgeOptions ?? []);
  const existingCityAccounts = useEcho((s) => s.accounts ?? []);

  const initialKeywords = useMemo(() => {
    if (!existing) return "";
    const skip = new Set([existing.title.toLowerCase(), ...existing.handles.map((h) => h.handle.toLowerCase())]);
    return existing.terms.filter((term) => !skip.has(term.toLowerCase())).join(", ");
  }, [existing]);

  const [name, setName] = useState(existing?.title ?? "");
  const [keywordsRaw, setKeywordsRaw] = useState(initialKeywords);
  const [accountRaw, setAccountRaw] = useState("");
  const [handles, setHandles] = useState<readonly EchoCreatorHandle[]>(existing?.handles ?? []);
  const [domains, setDomains] = useState<readonly string[]>(existing?.domains ?? []);
  const [stewards, setStewards] = useState<readonly string[]>(existing?.stewards ?? []);
  const [stewardRoles, setStewardRoles] = useState<readonly string[]>(existing?.stewardRoles ?? []);
  const [stewardPick, setStewardPick] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const pickableExistingAccounts = useMemo(
    () => existingCityAccounts.filter((a) => a.sourceKind !== "post" && !handles.some((h) => identityKeyOf(h.pf, h.handle) === a.key)),
    [existingCityAccounts, handles],
  );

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
    const cleanName = (name.trim() || mergedHandles[0]?.handle || "").trim();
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
        roleLabel: "Organization",
        handles: mergedHandles,
        ...(mergedDomains.length > 0 ? { domains: mergedDomains } : {}),
        ...(steward && stewards.length > 0 ? { stewards } : {}),
        ...(steward && stewardRoles.length > 0 ? { stewardRoles } : {}),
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
            disabled={Boolean(existing && !steward)}
            onChange={(ev) => setName(ev.target.value)}
            placeholder="ZuChiangMai"
            aria-label={t("Name")}
          />
        </label>
      </div>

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

        {pickableExistingAccounts.length > 0 ? (
          <div className="ec-wb-discover-pills">
            {pickableExistingAccounts.map((acc) => (
              <button
                key={acc.key}
                type="button"
                className="ec-chip"
                onClick={() =>
                  setHandles((prev) =>
                    prev.some((x) => identityKeyOf(x.pf, x.handle) === acc.key)
                      ? prev
                      : [
                          ...prev,
                          {
                            pf: acc.pf,
                            handle: acc.handle,
                            ...(acc.url ? { url: acc.url } : {}),
                            ...(acc.sourceKind ? { sourceKind: acc.sourceKind } : {}),
                          },
                        ],
                  )
                }
              >
                + {platformName(acc.pf, t)} · @{acc.handle}
              </button>
            ))}
          </div>
        ) : null}

        {handles.length > 0 ? (
          <div className="ec-wb-staged-list">
            {handles.map((h, idx) => (
              <div key={`${h.pf}:${h.handle}`} className="ec-wb-staged-item">
                <div className="ec-wb-staged-who">
                  <PlatformPill pf={h.pf} />
                  <strong>@{h.handle}</strong>
                </div>
                <div className="ec-wb-staged-ops">
                  <span className="ec-tag">
                    {sourceLabelOf(h.sourceKind ?? (h.pf === "substack" || h.pf === "web" ? "feed" : "public"), t)}
                  </span>
                  {h.sourceKind !== "post" ? (
                    <button
                      type="button"
                      className="ec-btn small"
                      aria-label={t("Remove")}
                      onClick={() => setHandles((prev) => prev.filter((_, i) => i !== idx))}
                    >
                      ✕
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      {steward ? (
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
              <select
                className="ec-select"
                value={stewardPick}
                aria-label={t("Stewards")}
                onChange={(ev) => setStewardPick(ev.target.value)}
              >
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
      ) : null}

      <div className="ec-wb-form-actions">
        {existing && onDeleted && steward ? (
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

export function NewEntitySheet(props: EchoProps): ReactNode {
  const { actions, go, t } = props;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo");
      }}
      title={t("New Entity")}
      closeLabel={t("Close")}
    >
      <EntityForm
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

export function EditEntitySheet(props: EchoProps & { readonly targetId?: string }): ReactNode {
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
      title={t("Edit Entity")}
      closeLabel={t("Close")}
    >
      <EntityForm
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

export function AddAccountSheet(props: EchoProps): ReactNode {
  const { useEcho, useStore, saveAccount, listenWatch, go, toast, t } = props;
  const { profiles, discoveredAccounts } = useWorkbenchData(useEcho);
  const steward = useEcho((s) => s.steward);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const maxCalls = useEcho((s) => s.service?.caps.run ?? 30);
  const scopeId = useStore((s) => s.scopeId);

  const manageableEntities = useMemo(() => profiles.filter((p) => steward || p.canEditProfile), [profiles, steward]);
  const initialEntityIds = useMemo(() => {
    if (scopeId !== "all" && manageableEntities.some((p) => p.id === scopeId)) return [scopeId];
    return !steward && manageableEntities.length === 1 && manageableEntities[0] ? [manageableEntities[0].id] : [];
  }, [manageableEntities, scopeId, steward]);

  const [accountRaw, setAccountRaw] = useState("");
  const [staged, setStaged] = useState<readonly EchoCreatorHandle[]>([]);
  const [selectedEntityIds, setSelectedEntityIds] = useState<readonly string[]>(initialEntityIds);
  const [addingEntity, setAddingEntity] = useState(false);
  const [newEntityTitle, setNewEntityTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const stageHandle = (h: EchoCreatorHandle): void => {
    const key = identityKeyOf(h.pf, h.handle);
    setStaged((prev) => (prev.some((x) => identityKeyOf(x.pf, x.handle) === key) ? prev : [...prev, h]));
  };

  const onAddInput = (): void => {
    const parsed = normalizeAccountInput(accountRaw);
    if (!parsed.handle) return;
    stageHandle(parsed.handle);
    setAccountRaw("");
  };

  const toggleEntity = (id: string): void => {
    setSelectedEntityIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const onSubmit = (ev: FormEvent): void => {
    ev.preventDefault();
    if (busy) return;
    const pending = accountRaw.trim() ? normalizeAccountInput(accountRaw).handle : undefined;
    const allHandles =
      pending && !staged.some((x) => identityKeyOf(x.pf, x.handle) === identityKeyOf(pending.pf, pending.handle))
        ? [...staged, pending]
        : staged;
    if (allHandles.length === 0) return;
    const cleanNewEntity = newEntityTitle.trim();
    if (!steward && selectedEntityIds.length === 0) return;
    setBusy(true);
    void saveAccount({
      accounts: allHandles,
      entityIds: selectedEntityIds,
      ...(steward && cleanNewEntity ? { newEntityTitle: cleanNewEntity } : {}),
    })
      .then(({ entityIds }) => {
        if (svcAvailable) {
          if (entityIds.length > 0) {
            for (const id of entityIds) void listenWatch(id, maxCalls).catch(() => {});
          } else if (steward) {
            void listenWatch(UNLINKED_ACCOUNT_TARGET, maxCalls).catch(() => {});
          }
        }
        setBusy(false);
        go("/echo/accounts");
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  const canSubmit = !busy && (staged.length > 0 || Boolean(accountRaw.trim())) && (steward || selectedEntityIds.length > 0);

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo/accounts");
      }}
      title={t("Add Account")}
      closeLabel={t("Close")}
    >
      <form className="ec-wb-form" onSubmit={onSubmit}>
        <div className="ec-wb-field">
          <span className="ec-wb-label">{t("Account")}</span>
          <div className="ec-wb-url-row">
            <input
              type="text"
              className="ec-input"
              value={accountRaw}
              onChange={(ev) => setAccountRaw(ev.target.value)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") {
                  ev.preventDefault();
                  onAddInput();
                }
              }}
              placeholder={t("Profile link or @handle")}
              aria-label={t("Account")}
            />
            <button type="button" className="ec-btn" onClick={onAddInput}>
              {t("Add")}
            </button>
          </div>

          {discoveredAccounts.length > 0 ? (
            <div className="ec-wb-discover-pills">
              {discoveredAccounts
                .filter((d) => !staged.some((x) => identityKeyOf(x.pf, x.handle) === identityKeyOf(d.pf, d.handle)))
                .map((d) => (
                  <button key={`${d.pf}:${d.handle}`} type="button" className="ec-chip" onClick={() => stageHandle(d)}>
                    + {platformName(d.pf, t)} · @{d.handle}
                  </button>
                ))}
            </div>
          ) : null}

          {staged.length > 0 ? (
            <div className="ec-wb-staged-list">
              {staged.map((h, idx) => (
                <div key={`${h.pf}:${h.handle}`} className="ec-wb-staged-item">
                  <div className="ec-wb-staged-who">
                    <PlatformPill pf={h.pf} />
                    <strong>@{h.handle}</strong>
                  </div>
                  <div className="ec-wb-staged-ops">
                    <span className="ec-tag">
                      {sourceLabelOf(h.sourceKind ?? (h.pf === "substack" || h.pf === "web" ? "feed" : "public"), t)}
                    </span>
                    <button
                      type="button"
                      className="ec-btn small"
                      aria-label={t("Remove")}
                      onClick={() => setStaged((prev) => prev.filter((_, i) => i !== idx))}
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
          <span className="ec-wb-label">{t("Entities")}</span>
          <div className="ec-wb-discover-pills">
            {manageableEntities.map((ent) => (
              <button
                key={ent.id}
                type="button"
                className={`ec-chip${selectedEntityIds.includes(ent.id) ? " on" : ""}`}
                onClick={() => toggleEntity(ent.id)}
              >
                {ent.title}
              </button>
            ))}
            {steward ? (
              <button type="button" className={`ec-chip${addingEntity ? " on" : ""}`} onClick={() => setAddingEntity((prev) => !prev)}>
                + {t("New Entity")}
              </button>
            ) : null}
          </div>
          {steward && addingEntity ? (
            <input
              type="text"
              className="ec-input"
              value={newEntityTitle}
              onChange={(ev) => setNewEntityTitle(ev.target.value)}
              placeholder={t("Entity name")}
              aria-label={t("Entity name")}
            />
          ) : null}
        </div>

        <div className="ec-wb-form-actions">
          <span className="grow" />
          <button type="button" className="ec-btn" onClick={() => go("/echo/accounts")}>
            {t("Cancel")}
          </button>
          <button type="submit" className="ec-btn primary" disabled={!canSubmit}>
            {busy ? t("Saving…") : t("Add Account")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

export function EditAccountSheet(props: EchoProps & { readonly accountKey: string }): ReactNode {
  const { useEcho, setAccountEntities, removeAccount, go, toast, accountKey, t } = props;
  const { profiles, accounts } = useWorkbenchData(useEcho);
  const steward = useEcho((s) => s.steward);
  const decodedKey = decodeURIComponent(accountKey);
  const account = accounts.find((a) => a.key === decodedKey);

  const [selectedIds, setSelectedIds] = useState<readonly string[]>(() => (account ? [...accountEntityIds(account)] : []));
  const [addingEntity, setAddingEntity] = useState(false);
  const [newEntityTitle, setNewEntityTitle] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!account) return null;

  const canRemove = steward && account.sourceKind !== "post" && account.removable !== false;

  const toggleEntity = (id: string): void => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const onRemove = (): void => {
    if (!canRemove || busy) return;
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setBusy(true);
    void removeAccount(account.key)
      .then(() => {
        setBusy(false);
        go("/echo/accounts");
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  const onSubmit = (ev: FormEvent): void => {
    ev.preventDefault();
    if (busy) return;
    const cleanNew = newEntityTitle.trim();
    setBusy(true);
    void setAccountEntities({
      accountKey: account.key,
      entityIds: selectedIds,
      ...(steward && cleanNew ? { newEntityTitle: cleanNew } : {}),
    })
      .then(() => {
        setBusy(false);
        go("/echo/accounts");
      })
      .catch((err: unknown) => {
        setBusy(false);
        toast(err instanceof Error ? err.message : String(err), true);
      });
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) go("/echo/accounts");
      }}
      title={`${platformName(account.pf, t)} · @${account.handle}`}
      closeLabel={t("Close")}
    >
      <form className="ec-wb-form" onSubmit={onSubmit}>
        <div className="ec-wb-staged-who">
          <PlatformPill pf={account.pf} />
          <strong>@{account.handle}</strong>
          <span className="ec-tag">{sourceLabelOf(account.sourceKind, t)}</span>
        </div>

        <div className="ec-wb-field">
          <span className="ec-wb-label">{t("Entities")}</span>
          <div className="ec-wb-discover-pills">
            {profiles.map((ent) => {
              const allowed = steward || ent.canEditProfile;
              return (
                <button
                  key={ent.id}
                  type="button"
                  disabled={!allowed}
                  className={`ec-chip${selectedIds.includes(ent.id) ? " on" : ""}`}
                  onClick={() => toggleEntity(ent.id)}
                >
                  {ent.title}
                </button>
              );
            })}
            {steward ? (
              <button type="button" className={`ec-chip${addingEntity ? " on" : ""}`} onClick={() => setAddingEntity((prev) => !prev)}>
                + {t("New Entity")}
              </button>
            ) : null}
          </div>
          {steward && addingEntity ? (
            <input
              type="text"
              className="ec-input"
              value={newEntityTitle}
              onChange={(ev) => setNewEntityTitle(ev.target.value)}
              placeholder={t("Entity name")}
              aria-label={t("Entity name")}
            />
          ) : null}
        </div>

        <div className="ec-wb-form-actions">
          {canRemove ? (
            <button type="button" className="ec-btn warn" disabled={busy} onClick={onRemove}>
              {confirmRemove ? t("Confirm Remove") : t("Remove Account")}
            </button>
          ) : null}
          <span className="grow" />
          <button type="button" className="ec-btn" onClick={() => go("/echo/accounts")}>
            {t("Cancel")}
          </button>
          <button type="submit" className="ec-btn primary" disabled={busy}>
            {busy ? t("Saving…") : t("Save")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function belongsTo(post: EchoContentItem, account: EchoAccountSummary): boolean {
  return post.accountKey
    ? post.accountKey === account.key
    : post.pf === account.pf && post.account.toLowerCase() === account.handle.toLowerCase();
}

function inRange(posts: readonly EchoContentItem[], range: EchoRangeKey, now: number, includeUndated = false) {
  const start = range === "all" ? 0 : (Math.floor(now / DAY_MS) - (range === "7d" ? 6 : 29)) * DAY_MS;
  return posts.filter((p) => (p.at === undefined ? includeUndated : p.at >= start && p.at <= now));
}

function HeroTrendCard(props: {
  readonly posts: readonly EchoContentItem[];
  readonly accounts: readonly EchoAccountSummary[];
  readonly range: EchoRangeKey;
  readonly now: number;
  readonly activeTab: EchoMetricTab;
  readonly onSelectTab: (tab: EchoMetricTab) => void;
  readonly compactTwoTabs?: boolean;
  readonly keys: EchoProps["keys"];
  readonly t: T;
}): ReactNode {
  const { posts, accounts, range, now, activeTab, onSelectTab, compactTwoTabs, t, keys } = props;
  const [choice, choose] = useState("all");
  const [growth, setGrowth] = useState(false);
  const [detail, setDetail] = useState<{ key: string; list: readonly EchoContentItem[] } | null>(null);
  const platforms = platformList(accounts, posts);
  const account = accounts.find((a) => a.key === choice);
  const pf = account?.pf ?? (platforms.includes(choice) ? choice : "all");
  const selected = account ? [account] : accounts.filter((a) => pf === "all" || a.pf === pf);
  const selection = account?.key ?? pf;
  const shown = useMemo(() => posts.filter((p) => (account ? belongsTo(p, account) : pf === "all" || p.pf === pf)), [posts, account, pf]);
  const recent = useMemo(() => inRange(shown, range, now), [shown, range, now]);
  const increments = growth && activeTab === "views";
  const views = useMemo(() => dailySeries(shown, range, "views", increments, now), [shown, range, increments, now]);
  const bins = useMemo(
    () => (activeTab === "views" ? views : dailySeries(shown, range, activeTab, false, now)),
    [views, activeTab, shown, range, now],
  );
  const peakBin = views.reduce((peak, bin) => ((bin.total ?? -1) > (peak?.total ?? -1) ? bin : peak), views[0]);
  const totalViews = views.reduce<number | undefined>((sum, b) => (b.total === undefined ? sum : (sum ?? 0) + b.total), undefined);
  const viewLabel = increments ? t("New views") : viewsLabel(selected.length ? selected : shown, t);
  const totalPosts = recent.length;
  const totalSaves = sumCount(recent, "saves");
  const platformReplies = sumCount(recent, "platformReplies");
  const accountCount = selected.length;
  const voicedPosts = recent.filter(hasFeedback);
  const sumPos = voicedPosts.reduce((s, c) => s + c.sentiment.positive, 0);
  const sumNeu = voicedPosts.reduce((s, c) => s + c.sentiment.neutral, 0);
  const sumNeg = voicedPosts.reduce((s, c) => s + c.sentiment.negative, 0);
  const sumTot = sumPos + sumNeu + sumNeg;
  const supportPct = sumTot > 0 ? Math.round((sumPos / sumTot) * 100) : 0;
  const criticismPct = sumTot > 0 ? Math.round((sumNeg / sumTot) * 100) : 0;
  const questionPct = sumTot > 0 ? Math.max(0, 100 - supportPct - criticismPct) : 0;
  const item = detail?.list.find((p) => p.key === detail.key);

  return (
    <>
      {!compactTwoTabs && platforms.length > 0 ? (
        <PlatformPicker platforms={platforms} accounts={accounts} pf={pf} selection={selection} choose={choose} t={t} />
      ) : null}
      <div className="ec-wb-chart-card" data-pf={pf === "all" && platforms.length === 1 ? platforms[0] : pf}>
        <div className={`ec-wb-mtabs${compactTwoTabs ? " two" : ""}`}>
          <button type="button" className={`ec-wb-mtab${activeTab === "views" ? " on" : ""}`} onClick={() => onSelectTab("views")}>
            <span className="ec-wb-mtab-lbl">{viewLabel}</span>
            <strong className="ec-wb-mtab-big">{countLabel(totalViews)}</strong>
            {increments ? (
              <span className="ec-wb-mtab-sub">
                {t("{n} days with readings", { n: views.filter((v) => v.total !== undefined).length })}
              </span>
            ) : peakBin && (peakBin.total ?? 0) > 0 ? (
              <span className="ec-wb-mtab-sub">{t("Peak {day}", { day: shortDayOf(peakBin.at) })}</span>
            ) : null}
          </button>

          {!compactTwoTabs ? (
            <button type="button" className={`ec-wb-mtab${activeTab === "saves" ? " on" : ""}`} onClick={() => onSelectTab("saves")}>
              <span className="ec-wb-mtab-lbl">{t("Saves")}</span>
              <strong className="ec-wb-mtab-big">{countLabel(totalSaves)}</strong>
            </button>
          ) : null}

          <button type="button" className={`ec-wb-mtab${activeTab === "feedback" ? " on" : ""}`} onClick={() => onSelectTab("feedback")}>
            <div className="ec-wb-mtab-head">
              <span className="ec-wb-mtab-lbl">{t("Feedback")}</span>
              {sumTot > 0 && criticismPct > 0 ? <span className="ec-tag warn">{t("{pct}% criticism", { pct: criticismPct })}</span> : null}
            </div>
            <strong className="ec-wb-mtab-big">
              {sumTot > 0 ? t("{pct}% support", { pct: supportPct }) : commentLabel(platformReplies, t)}
            </strong>
            <div className="ec-wb-microbar">
              {sumTot > 0 && supportPct > 0 ? <div className="seg-sup" style={{ width: `${supportPct}%` }} /> : null}
              {sumTot > 0 && questionPct > 0 ? <div className="seg-que" style={{ width: `${questionPct}%` }} /> : null}
              {sumTot > 0 && criticismPct > 0 ? <div className="seg-cri" style={{ width: `${criticismPct}%` }} /> : null}
            </div>
          </button>

          {!compactTwoTabs ? (
            <button type="button" className={`ec-wb-mtab${activeTab === "posts" ? " on" : ""}`} onClick={() => onSelectTab("posts")}>
              <div className="ec-wb-mtab-head">
                <span className="ec-wb-mtab-lbl">{t("Published Posts")}</span>
                <span className="ec-tag">{t("{n, plural, one {# account} other {# accounts}}", { n: accountCount })}</span>
              </div>
              <strong className="ec-wb-mtab-big">{fmt.number(totalPosts)}</strong>
              <span className="ec-wb-mtab-sub">{t("{n} per day", { n: (totalPosts / Math.max(1, bins.length)).toFixed(1) })}</span>
            </button>
          ) : null}
        </div>

        <DayBars
          key={JSON.stringify([selection, range, activeTab, increments, bins[0]?.at, bins.at(-1)?.at])}
          bins={bins}
          platforms={pf === "all" ? platforms : [pf]}
          activeTab={activeTab}
          increments={increments}
          setGrowth={setGrowth}
          t={t}
          onOpen={(key, list) => setDetail({ key, list })}
        />
      </div>
      {item && detail ? (
        <PostDetailSheet
          item={item}
          list={detail.list}
          keys={keys}
          onSelectKey={(key) => setDetail({ ...detail, key })}
          onClose={() => setDetail(null)}
          t={t}
        />
      ) : null}
    </>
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
  }, [platformPosts, query, savedThreshold, slice, tableSort]);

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
          {job.channels.map((ch) => {
            const statusLabel = channelStatusText(ch, t);
            return (
              <li key={ch.id} className={`st-${ch.status}`}>
                <span>{platformName(ch.id, t)}</span>
                <span className="ec-muted" title={statusLabel}>
                  {statusLabel}
                </span>
              </li>
            );
          })}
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
    readonly routeKind: "" | "accounts" | "posts";
    readonly accountKey: string;
    readonly closed: boolean;
    readonly loading?: boolean;
  },
): ReactNode {
  const { useEcho, useStore, actions, revisit, listenWatch, addLink, go, toast, routeKind, accountKey, closed, loading = false, t } = props;
  const { profiles, accounts, contents } = useWorkbenchData(useEcho);
  const steward = useEcho((s) => s.steward);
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
  const topPostSort = useStore((s) => s.topPostSort);
  const accountBack = useStore((s) => s.accountBack);

  const [scopeOpen, setScopeOpen] = useState(false);
  const [accountMetric, setAccountMetric] = useState<"views" | "feedback">("views");
  const [overviewPostKey, setOverviewPostKey] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [dismissedAt, setDismissedAt] = useState(0);
  const savedDismissedAt = props.usePref((p) => p.dismissedJobAt ?? 0);
  const jobs = useEcho((s) => s.jobs);
  const [newPostUrl, setNewPostUrl] = useState("");

  const effectiveScope = scopeId !== "all" && profiles.some((p) => p.id === scopeId) ? scopeId : "all";
  const activeProfile = profiles.find((p) => p.id === effectiveScope);

  const scopedAccounts = useMemo(
    () => (effectiveScope === "all" ? accounts : accounts.filter((a) => accountEntityIds(a).includes(effectiveScope))),
    [accounts, effectiveScope],
  );

  const anchorNow = useMemo(() => {
    const now = Date.now();
    let last = 0;
    for (const c of contents) {
      if (c.at !== undefined && c.at <= now) last = Math.max(last, c.at);
      for (const snap of c.snaps) if (snap.at <= now) last = Math.max(last, snap.at);
    }
    return last || now;
  }, [contents]);
  const allContents = useMemo(
    () =>
      contents.filter((c) => effectiveScope === "all" || c.watchId === effectiveScope || Boolean(c.entityIds?.includes(effectiveScope))),
    [contents, effectiveScope],
  );
  const scopedContents = useMemo(() => inRange(allContents, rangeKey, anchorNow, true), [allContents, rangeKey, anchorNow]);
  const periodPosts = useMemo(() => {
    if (rangeKey === "all") return scopedContents;
    const dated = inRange(allContents, rangeKey, anchorNow, false);
    return dated.length > 0 ? dated : scopedContents;
  }, [allContents, scopedContents, rangeKey, anchorNow]);
  const topPosts = useMemo(() => {
    const list = [...periodPosts];
    list.sort((a, b) => {
      if (topPostSort === "views") {
        return (b.views ?? -1) - (a.views ?? -1) || postInteractions(b) - postInteractions(a) || (b.at ?? 0) - (a.at ?? 0);
      }
      if (topPostSort === "engaged") {
        return postInteractions(b) - postInteractions(a) || (b.views ?? -1) - (a.views ?? -1) || (b.at ?? 0) - (a.at ?? 0);
      }
      return (b.at ?? 0) - (a.at ?? 0) || (b.views ?? -1) - (a.views ?? -1) || postInteractions(b) - postInteractions(a);
    });
    return list.slice(0, 5);
  }, [periodPosts, topPostSort]);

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

  const canCreate = !closed && steward;
  const canAddAccount = !closed && (steward || profiles.some((p) => p.canEditProfile));
  const canEditActive = !closed && Boolean(activeProfile?.canEditProfile);
  const hasUnlinkedAccounts = accounts.some((a) => !accountHasEntities(a));
  const baseWatchIds =
    effectiveScope !== "all" ? (activeProfile?.canManage ? [effectiveScope] : []) : profiles.filter((p) => p.canManage).map((p) => p.id);
  const targetWatchIds =
    effectiveScope === "all" && steward && hasUnlinkedAccounts ? [...baseWatchIds, UNLINKED_ACCOUNT_TARGET] : baseWatchIds;
  const canSync = !closed && svcAvailable && targetWatchIds.length > 0;

  const targetJobs = targetWatchIds.map((id) => jobs.get(id)).filter((j): j is EchoJobView => j !== undefined);
  const latestJob = [...targetJobs].sort((a, b) => b.at - a.at)[0];
  const jobLive = targetJobs.some((j) => j.state === "running" || j.state === "judging");
  const syncActive = syncBusy || jobLive;
  const effectiveDismissedAt = Math.max(dismissedAt, savedDismissedAt);
  const shownJob =
    latestJob && (latestJob.state === "running" || latestJob.state === "judging" || latestJob.at > effectiveDismissedAt)
      ? latestJob
      : undefined;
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
      onClose={() => {
        const ts = shownJob?.at ?? Date.now();
        setDismissedAt(ts);
        void props.setPref("dismissedJobAt", ts).catch(() => {});
      }}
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

  const syncOf = (account: EchoAccountSummary) => {
    const h = account.handle.toLowerCase();
    return (
      syncRows?.find((row) => row.target === account.watchId && row.pf === account.pf && row.handle === h) ??
      syncRows?.find((row) => row.pf === account.pf && row.handle === h)
    );
  };
  const audienceOf = (account: EchoAccountSummary) => {
    const h = account.handle.toLowerCase();
    return (
      audienceRows?.find((row) => row.target === account.watchId && row.pf === account.pf && row.handle === h) ??
      audienceRows?.find((row) => row.pf === account.pf && row.handle === h)
    );
  };
  const renderMainPane = (): ReactNode => {
    if (routeKind === "accounts" && activeAccount) {
      const accountPosts = scopedContents.filter((p) => belongsTo(p, activeAccount));
      const sync = syncOf(activeAccount);
      const ownerProfile =
        profiles.find((p) => accountEntityIds(activeAccount).includes(p.id) && p.canAddLink) ??
        profiles.find((p) => p.id === activeAccount.watchId);
      const addPostTarget = ownerProfile?.id ?? (steward ? UNLINKED_ACCOUNT_TARGET : undefined);
      const canAddAccountPost = !closed && Boolean(addPostTarget && (ownerProfile?.canAddLink || steward));

      const onAddOwnPost = (ev: FormEvent): void => {
        ev.preventDefault();
        if (!addPostTarget || !parseUrlLocally(newPostUrl)) return;
        const raw = newPostUrl.trim();
        setNewPostUrl("");
        void addLink(addPostTarget, raw, {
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
            <div className="ec-wb-head-meta">
              <span className="ec-muted">{accountEntityLabel(activeAccount, t)}</span>
              {canAddAccount ? (
                <a className="ec-btn" href={`/echo/link/${encodeURIComponent(activeAccount.key)}`}>
                  {t("Link Entity")}
                </a>
              ) : null}
            </div>
          </div>

          {sync ? <SyncSummary sync={sync} t={t} /> : null}
          <AudienceHistory pf={activeAccount.pf} available={audienceRows !== undefined} audience={audienceOf(activeAccount)} t={t} />
          <HeroTrendCard
            key={activeAccount.key}
            accounts={[activeAccount]}
            posts={allContents.filter((p) => belongsTo(p, activeAccount))}
            range={rangeKey}
            now={anchorNow}
            activeTab={accountMetric}
            onSelectTab={(tb) => setAccountMetric(tb === "feedback" ? "feedback" : "views")}
            compactTwoTabs
            t={t}
            keys={props.keys}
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

    if (routeKind === "accounts") {
      return (
        <div className="ec-wb-pane">
          <div className="ec-wb-head">
            <div className="ec-wb-head-title">
              <h2 className="ec-wb-h1">{t("Accounts")}</h2>
            </div>
            <div className="ec-wb-head-ops">
              {canEditActive && activeProfile ? (
                <a className="ec-btn" href={`/echo/edit/${encodeURIComponent(activeProfile.id)}`}>
                  {t("Edit Entity")}
                </a>
              ) : null}
              {canSync ? (
                <button type="button" className="ec-btn" disabled={syncActive} onClick={onSync}>
                  {syncActive ? t("Syncing…") : t("Sync")}
                </button>
              ) : null}
              {canAddAccount ? (
                <a className="ec-btn primary" href="/echo/add-account">
                  {t("Add Account")}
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
                      <th>{t("Entity")}</th>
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
                    {scopedAccounts.map((acc) => {
                      const hasEnt = accountHasEntities(acc);
                      return (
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
                            <div className="ec-wb-entity-cell">
                              <div className="ec-wb-entity-line">
                                <span className={hasEnt ? undefined : "ec-muted"}>{accountEntityLabel(acc, t)}</span>
                                {canAddAccount ? (
                                  <button
                                    type="button"
                                    className="ec-wb-link-btn"
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      go(`/echo/link/${encodeURIComponent(acc.key)}`);
                                    }}
                                  >
                                    {hasEnt ? t("Edit") : t("Link Entity")}
                                  </button>
                                ) : null}
                              </div>
                              <span className="ec-audience-owner ec-muted" title={t("Source")}>
                                {sourceLabelOf(acc.sourceKind, t)}
                              </span>
                            </div>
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
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="ec-wb-mobile-only">
                {scopedAccounts.map((acc) => {
                  const hasEnt = accountHasEntities(acc);
                  return (
                    <div key={acc.key} className="ec-wb-mobile-card">
                      <button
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
                            {accountEntityLabel(acc, t)} · {t("{n, plural, one {# post} other {# posts}}", { n: acc.postCount })}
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
                      {canAddAccount ? (
                        <div className="ec-wb-mobile-ops">
                          <span className="ec-muted">{accountEntityLabel(acc, t)}</span>
                          <button type="button" className="ec-wb-link-btn" onClick={() => go(`/echo/link/${encodeURIComponent(acc.key)}`)}>
                            {hasEnt ? t("Edit") : t("Link Entity")}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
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

    const topShowSaves = periodPosts.some((p) => p.saves !== undefined);
    const activeOverviewPost =
      overviewPostKey !== null
        ? (topPosts.find((p) => p.key === overviewPostKey) ?? periodPosts.find((p) => p.key === overviewPostKey) ?? null)
        : null;

    const viewAllPosts = (): void => {
      actions.setPostSlice("all");
      actions.setTableSort(topPostSort === "views" ? "views" : "date");
      go("/echo/posts");
    };

    const topAccountMeta = (item: EchoContentItem): string =>
      [item.account ? `@${item.account}` : "", effectiveScope === "all" && item.ownerTitle ? item.ownerTitle : ""]
        .filter(Boolean)
        .join(" · ") || "—";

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
          key={effectiveScope}
          accounts={scopedAccounts}
          posts={allContents}
          range={rangeKey}
          now={anchorNow}
          activeTab={metricTab}
          onSelectTab={actions.setMetricTab}
          t={t}
          keys={props.keys}
        />

        {topPosts.length > 0 ? (
          <>
            <div className="ec-wb-secbar">
              <div className="ec-wb-secbar-head">
                <h2 className="ec-wb-sec-h2">{t("Top Posts")}</h2>
                <div className="ec-seg">
                  {(
                    [
                      ["views", t("Most Viewed")],
                      ["engaged", t("Most Engaged")],
                      ["latest", t("Latest")],
                    ] as const satisfies readonly (readonly [EchoTopPostSort, string])[]
                  ).map(([sk, lbl]) => (
                    <button
                      key={sk}
                      type="button"
                      className={`ec-seg-btn${topPostSort === sk ? " on" : ""}`}
                      onClick={() => actions.setTopPostSort(sk)}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <a
                className="ec-link-subtle"
                href="/echo/posts"
                onClick={(ev) => {
                  ev.preventDefault();
                  viewAllPosts();
                }}
              >
                {t("View all {n} →", { n: fmt.number(scopedContents.length) })}
              </a>
            </div>

            <div className="ec-wb-card">
              <div className="ec-wb-table-wrap ec-wb-desktop-only">
                <table className="ec-wb-table">
                  <thead>
                    <tr>
                      <th>{t("Title")}</th>
                      <th>{t("Account")}</th>
                      <th>{t("Date")}</th>
                      <th className="num">{viewsLabel(topPosts, t)}</th>
                      <th className="num">{t("Likes")}</th>
                      <th className="num">{t("Comments")}</th>
                      {topShowSaves ? <th className="num">{t("Saves")}</th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {topPosts.map((item) => (
                      <tr
                        key={item.key}
                        className="ec-wb-row ec-top-post-row"
                        tabIndex={0}
                        onClick={() => setOverviewPostKey(item.key)}
                        onKeyDown={(ev) => {
                          if (ev.key === "Enter" || ev.key === " ") {
                            ev.preventDefault();
                            setOverviewPostKey(item.key);
                          }
                        }}
                      >
                        <td>
                          <div className="ec-wb-top-title">
                            <PlatformPill pf={item.pf} />
                            <strong className="ec-wb-row-title">{item.title}</strong>
                          </div>
                        </td>
                        <td className="ec-muted">{topAccountMeta(item)}</td>
                        <td className="ec-muted">{shortDayOf(item.at)}</td>
                        <td className="num">
                          <strong>{countLabel(item.views)}</strong>
                        </td>
                        <td className="num">{countLabel(item.likes)}</td>
                        <td className="num">{countLabel(item.platformReplies)}</td>
                        {topShowSaves ? <td className="num">{countLabel(item.saves)}</td> : null}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="ec-wb-mobile-only">
                {topPosts.map((item) => (
                  <button key={item.key} type="button" className="ec-wb-mobile-row" onClick={() => setOverviewPostKey(item.key)}>
                    <div className="ec-wb-mobile-top">
                      <strong>{item.title}</strong>
                      <span className="ec-muted">{shortDayOf(item.at)}</span>
                    </div>
                    <div className="ec-wb-mobile-sub">
                      <span>{[platformName(item.pf, t), topAccountMeta(item)].filter((x) => x && x !== "—").join(" · ")}</span>
                    </div>
                    <PostCounts item={item} t={t} />
                  </button>
                ))}
              </div>
            </div>
          </>
        ) : null}

        {activeOverviewPost ? (
          <PostDetailSheet
            item={activeOverviewPost}
            list={topPosts}
            keys={props.keys}
            onSelectKey={(k) => setOverviewPostKey(k)}
            onClose={() => setOverviewPostKey(null)}
            t={t}
          />
        ) : null}

        <div className="ec-wb-secbar">
          <h2 className="ec-wb-sec-h2">{t("Accounts")}</h2>
          {canAddAccount ? (
            <a className="ec-link-subtle" href="/echo/add-account">
              {t("Add Account")}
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
                      {accountEntityLabel(acc, t)} · {t("{n, plural, one {# post} other {# posts}}", { n: acc.postCount })} ·{" "}
                      {sourceLabelOf(acc.sourceKind, t)}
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
                  ? t("{n, plural, one {# account} other {# accounts}}", { n: activeProfile.accountCount })
                  : `${t("{p, plural, one {# entity} other {# entities}}", { p: profiles.length })} · ${t("{n, plural, one {# account} other {# accounts}}", { n: accounts.length })}`}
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
                    <strong>{p.title}</strong>
                  </span>
                  <span className="ec-muted">{p.accountCount}</span>
                </button>
              ))}
              {canCreate ? (
                <a className="ec-wb-pop-item add" href="/echo/new" onClick={() => setScopeOpen(false)}>
                  {t("New Entity")}
                </a>
              ) : null}
            </div>
          ) : null}
        </div>

        <nav className="ec-wb-nav">
          <a className={`ec-wb-nav-item${routeKind === "" ? " on" : ""}`} href="/echo" data-replace="">
            <span>{t("Overview")}</span>
          </a>
          <a className={`ec-wb-nav-item${routeKind === "accounts" ? " on" : ""}`} href="/echo/accounts" data-replace="">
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
