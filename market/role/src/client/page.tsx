import {
  type ActionOutcome,
  type CohortBuilderSpec,
  type CohortExpr,
  type CohortTermId,
  canIssueBadge,
  compileCohortBuilderSpec,
  evalPersonCohort,
  type FoldedBadge,
  type FoldedCohort,
  type FoldedCohorts,
  inspectCohortBuilderSpec,
} from "@pol/app-kit";
import type { EntryProps, MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import type {
  GrantBadgeOutput,
  RemoveBadgeOutput,
  RemoveCohortOutput,
  RevokeBadgeOutput,
  SaveBadgeOutput,
  SaveCohortOutput,
} from "../commands.ts";
import {
  type GrantRoleBadgeInput,
  ROLE_BADGE_ABOUT_MAX,
  ROLE_BADGE_TITLE_MAX,
  ROLE_COHORT_ABOUT_MAX,
  ROLE_COHORT_TITLE_MAX,
  ROLE_GRANT_NOTE_MAX,
  type RoleBoard,
  type SaveRoleBadgeInput,
  type SaveRoleCohortInput,
} from "../model.ts";
import type { RoleStoreProps } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./role.css";

export interface RoleFace {
  readonly hooks: {
    readonly board: Source<RoleBoard>;
  };
  readonly saveBadge: (input: SaveRoleBadgeInput) => Promise<ActionOutcome<SaveBadgeOutput>>;
  readonly removeBadge: (slug: string) => Promise<ActionOutcome<RemoveBadgeOutput>>;
  readonly grantBadge: (input: GrantRoleBadgeInput) => Promise<ActionOutcome<GrantBadgeOutput>>;
  readonly revokeBadge: (badge: string, subject: string) => Promise<ActionOutcome<RevokeBadgeOutput>>;
  readonly saveCohort: (input: SaveRoleCohortInput) => Promise<ActionOutcome<SaveCohortOutput>>;
  readonly removeCohort: (slug: string) => Promise<ActionOutcome<RemoveCohortOutput>>;
}

type RolePageProps = MainProps<RoleFace, "role"> & RoleStoreProps;
type EmbassyRolesProps = EntryProps<"embassy.roles", RoleFace, never, "role">;

type T = RolePageProps["t"];
type TabKey = "badges" | "cohorts";
type ModalState =
  | { readonly kind: "badge"; readonly edit?: FoldedBadge }
  | { readonly kind: "cohort"; readonly edit?: FoldedCohort }
  | null;

function termLabel(term: CohortTermId, cohorts: FoldedCohorts | null, t: T): string {
  if (term === "city:member") return t("All members");
  if (term === "city:resident") return t("Residents");
  if (term === "city:curator") return t("Curator");
  if (term === "city:coordinator") return t("Coordinator");
  if (term === "city:builder") return t("Builders");
  if (term === "fact:spaces:cooldown") return t("Recent no-show cooldown");
  if (term.startsWith("badge:")) {
    const slug = term.slice(6);
    return cohorts?.badges.find((b) => b.slug === slug)?.title ?? slug;
  }
  if (term.startsWith("fact:poap:")) {
    const id = term.slice(10);
    const hit = cohorts?.poaps.find((p) => p.id === id);
    return hit ? `${t("POAP")} · ${hit.title}` : t("POAP");
  }
  if (term.startsWith("cohort:")) {
    const slug = term.slice(7);
    return cohorts?.cohortTitles.get(slug) ?? slug;
  }
  return term;
}

function issuerSummary(issuer: CohortExpr, cohorts: FoldedCohorts | null, t: T): string {
  if (issuer.op === "atom") return termLabel(issuer.id, cohorts, t);
  if (issuer.op === "ref") return cohorts?.cohortTitles.get(issuer.cohort) ?? issuer.cohort;
  if (issuer.op === "any" && issuer.of.every((c) => c.op === "atom" && (c.id === "city:coordinator" || c.id === "city:curator"))) {
    return t("Coordinators & Curators");
  }
  return t("Designated role group");
}

function matchingResidents(expr: CohortExpr | null, cohorts: FoldedCohorts | null, residents: readonly string[]): readonly string[] {
  if (!expr || !cohorts) return [];
  return residents.filter((did) => evalPersonCohort(expr, cohorts, did));
}

function NameChip({
  did,
  useName,
  canRevoke,
  onRevoke,
  removeLabel,
}: {
  readonly did: string;
  readonly useName: RolePageProps["useName"];
  readonly canRevoke?: boolean;
  readonly onRevoke?: () => void;
  readonly removeLabel?: string;
}): ReactNode {
  const name = useName(did);
  return (
    <span className="rl-chip">
      <span>{name}</span>
      {canRevoke && onRevoke ? (
        <button type="button" className="rl-chip-del" aria-label={removeLabel} onClick={onRevoke}>
          ×
        </button>
      ) : null}
    </span>
  );
}

function ResidentOption({ did, useName }: { readonly did: string; readonly useName: RolePageProps["useName"] }): ReactNode {
  const name = useName(did);
  return <option value={did}>{name}</option>;
}

function BadgeRow({
  badge,
  board,
  closed,
  useName,
  onEdit,
  grantBadge,
  revokeBadge,
  toast,
  t,
}: {
  readonly badge: FoldedBadge;
  readonly board: RoleBoard;
  readonly closed: boolean;
  readonly useName: RolePageProps["useName"];
  readonly onEdit: () => void;
  readonly grantBadge: RoleFace["grantBadge"];
  readonly revokeBadge: RoleFace["revokeBadge"];
  readonly toast: RolePageProps["toast"];
  readonly t: T;
}): ReactNode {
  const mayIssue = Boolean(!closed && board.cohorts && canIssueBadge(badge, board.cohorts, board.me));
  const heldSet = new Set(badge.holders.map((h) => h.subject));
  const candidates = board.residents.filter((did) => !heldSet.has(did));
  const [selectedDid, setSelectedDid] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const effectiveDid = selectedDid && candidates.includes(selectedDid) ? selectedDid : (candidates[0] ?? "");

  const doGrant = async (): Promise<void> => {
    if (!effectiveDid || busy) return;
    setBusy(true);
    const res = await grantBadge({ badge: badge.slug, subject: effectiveDid, ...(note.trim() ? { note: note.trim() } : {}) });
    if (res.ok) {
      setNote("");
      toast(t("Granted"));
    } else {
      toast(res.error.messageKey, true);
    }
    setBusy(false);
  };

  const doRevoke = async (subject: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const res = await revokeBadge(badge.slug, subject);
    if (res.ok) {
      toast(t("Removed"));
    } else {
      toast(res.error.messageKey, true);
    }
    setBusy(false);
  };

  return (
    <article className="rl-card">
      <div className="rl-card-head">
        <div className="rl-card-title-row">
          <h3 dir="auto">{badge.title}</h3>
          <span className="rl-pill ok">{t("{n, plural, one {# holder} other {# holders}}", { n: badge.holders.length })}</span>
          <Unsent pending={badge.pending} />
        </div>
        {!closed && board.canManage ? (
          <button type="button" className="btn ghost sm" onClick={onEdit}>
            {t("Edit")}
          </button>
        ) : null}
      </div>

      <p className="rl-meta">
        {[badge.about, `${t("Issuers")}：${issuerSummary(badge.issuer, board.cohorts, t)}`].filter(Boolean).join(" · ")}
      </p>

      {badge.holders.length > 0 ? (
        <div className="rl-chips">
          {badge.holders.map((h) => (
            <NameChip
              key={h.subject}
              did={h.subject}
              useName={useName}
              canRevoke={mayIssue}
              onRevoke={() => void doRevoke(h.subject)}
              removeLabel={t("Remove")}
            />
          ))}
        </div>
      ) : (
        <p className="rl-empty-line">{t("Not granted to anyone yet")}</p>
      )}

      {mayIssue && candidates.length > 0 ? (
        <div className="rl-grant-bar">
          <select aria-label={t("Select resident")} value={effectiveDid} onChange={(e) => setSelectedDid(e.target.value)}>
            {candidates.map((did) => (
              <ResidentOption key={did} did={did} useName={useName} />
            ))}
          </select>
          <input
            type="text"
            value={note}
            maxLength={ROLE_GRANT_NOTE_MAX}
            dir="auto"
            placeholder={t("Note (optional)")}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="button" className="btn sm rl-cta" disabled={busy || !effectiveDid} onClick={() => void doGrant()}>
            {t("Grant to resident")}
          </button>
        </div>
      ) : null}
    </article>
  );
}

function CohortRow({
  cohort,
  board,
  closed,
  useName,
  onEdit,
  t,
}: {
  readonly cohort: FoldedCohort;
  readonly board: RoleBoard;
  readonly closed: boolean;
  readonly useName: RolePageProps["useName"];
  readonly onEdit: () => void;
  readonly t: T;
}): ReactNode {
  const matched = useMemo(
    () => matchingResidents(cohort.expr, board.cohorts, board.residents),
    [cohort.expr, board.cohorts, board.residents],
  );
  const spec = useMemo(() => inspectCohortBuilderSpec(cohort.expr), [cohort.expr]);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? matched : matched.slice(0, 8);

  return (
    <article className="rl-card">
      <div className="rl-card-head">
        <div className="rl-card-title-row">
          <h3 dir="auto">{cohort.title}</h3>
          <span className="rl-pill">{t("{n, plural, one {# match} other {# matches}}", { n: matched.length })}</span>
          <Unsent pending={cohort.pending} />
        </div>
        {!closed && board.canManage ? (
          <button type="button" className="btn ghost sm" onClick={onEdit}>
            {t("Edit")}
          </button>
        ) : null}
      </div>

      {cohort.about ? (
        <p className="rl-meta" dir="auto">
          {cohort.about}
        </p>
      ) : null}

      <div className="rl-rules">
        {spec.baseGroup !== "any" ? (
          <span className="rl-rule-pill">
            {spec.baseGroup === "member" ? t("All members") : spec.baseGroup === "resident" ? t("Residents") : t("Coordinators & Curators")}
          </span>
        ) : null}
        {spec.requireAll.map((term) => (
          <span key={`all-${term}`} className="rl-rule-pill all">
            {`${t("AND")} ${termLabel(term, board.cohorts, t)}`}
          </span>
        ))}
        {spec.requireAny.length > 0 ? (
          <span className="rl-rule-pill any">
            {`${t("ANY")}：${spec.requireAny.map((term) => termLabel(term, board.cohorts, t)).join(" / ")}`}
          </span>
        ) : null}
        {spec.excludeAny.map((term) => (
          <span key={`exc-${term}`} className="rl-rule-pill exc">
            {`${t("EXCLUDE")} ${termLabel(term, board.cohorts, t)}`}
          </span>
        ))}
      </div>

      {matched.length > 0 ? (
        <div className="rl-chips">
          {shown.map((did) => (
            <NameChip key={did} did={did} useName={useName} />
          ))}
          {matched.length > 8 ? (
            <button type="button" className="rl-more-btn" onClick={() => setShowAll((v) => !v)}>
              {showAll ? t("Collapse") : t("+{n} more", { n: matched.length - 8 })}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="rl-empty-line">{t("No residents match yet")}</p>
      )}
    </article>
  );
}

function BadgeEditSheet({
  board,
  edit,
  onClose,
  saveBadge,
  removeBadge,
  toast,
  t,
}: {
  readonly board: RoleBoard;
  readonly edit?: FoldedBadge;
  readonly onClose: () => void;
  readonly saveBadge: RoleFace["saveBadge"];
  readonly removeBadge: RoleFace["removeBadge"];
  readonly toast: RolePageProps["toast"];
  readonly t: T;
}): ReactNode {
  const initialIssuer = edit?.issuer.op === "atom" && edit.issuer.id.startsWith("badge:") ? edit.issuer.id.slice(6) : "";
  const [title, setTitle] = useState(edit?.title ?? "");
  const [about, setAbout] = useState(edit?.about ?? "");
  const [issuerSlug, setIssuerSlug] = useState(initialIssuer);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const otherBadges = (board.cohorts?.badges ?? []).filter((b) => b.slug !== edit?.slug);

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (!title.trim()) {
      setError(t("Please enter a badge title"));
      return;
    }
    setBusy(true);
    setError("");
    const res = await saveBadge({
      ...(edit ? { slug: edit.slug } : {}),
      title,
      about,
      ...(issuerSlug ? { issuer: { op: "atom", id: `badge:${issuerSlug}` } } : {}),
    });
    if (res.ok) {
      onClose();
      toast(edit ? t("Updated") : t("Badge created"));
    } else {
      setError(res.error.messageKey);
    }
    setBusy(false);
  };

  const doRemove = async (): Promise<void> => {
    if (!edit || busy) return;
    setBusy(true);
    setError("");
    const res = await removeBadge(edit.slug);
    if (res.ok) {
      onClose();
      toast(t("Deleted"));
    } else {
      setError(res.error.messageKey);
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={edit ? t("Edit badge") : t("New badge")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("Confirm delete")}
              </button>
            ) : (
              <button type="button" className="btn ghost rl-left" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {t("Delete")}
              </button>
            )
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="button" className="btn rl-cta" disabled={busy} onClick={() => void submit()}>
            {edit ? t("Save") : t("Create")}
          </button>
        </>
      }
    >
      <div className="rl-form">
        <label className="rl-field">
          <span>{t("Badge name")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_BADGE_TITLE_MAX}
            dir="auto"
            placeholder={t("e.g., Audio Pass, Podcast Steward, Artist")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("Purpose (optional)")}</span>
          <input
            type="text"
            value={about}
            maxLength={ROLE_BADGE_ABOUT_MAX}
            dir="auto"
            placeholder={t("e.g., Granted after studio equipment orientation")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        {otherBadges.length > 0 ? (
          <label className="rl-field">
            <span>{t("Who can issue this badge")}</span>
            <select value={issuerSlug} onChange={(e) => setIssuerSlug(e.target.value)}>
              <option value="">{t("Default: Coordinators & Curators")}</option>
              {otherBadges.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {t('Delegate to "{title}" holders', { title: b.title })}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
    </Sheet>
  );
}

function CohortEditSheet({
  board,
  edit,
  useName,
  onClose,
  saveCohort,
  removeCohort,
  toast,
  t,
}: {
  readonly board: RoleBoard;
  readonly edit?: FoldedCohort;
  readonly useName: RolePageProps["useName"];
  readonly onClose: () => void;
  readonly saveCohort: RoleFace["saveCohort"];
  readonly removeCohort: RoleFace["removeCohort"];
  readonly toast: RolePageProps["toast"];
  readonly t: T;
}): ReactNode {
  const initialSpec = useMemo(() => inspectCohortBuilderSpec(edit?.expr), [edit]);
  const [title, setTitle] = useState(edit?.title ?? "");
  const [about, setAbout] = useState(edit?.about ?? "");
  const [baseGroup, setBaseGroup] = useState<CohortBuilderSpec["baseGroup"]>(initialSpec.baseGroup);
  const [requireAll, setRequireAll] = useState<readonly CohortTermId[]>(initialSpec.requireAll);
  const [requireAny, setRequireAny] = useState<readonly CohortTermId[]>(initialSpec.requireAny);
  const [excludeAny, setExcludeAny] = useState<readonly CohortTermId[]>(initialSpec.excludeAny);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const termChoices = useMemo(() => {
    const list: Array<{ readonly id: CohortTermId; readonly label: string }> = [
      { id: "city:resident", label: t("Residents") },
      { id: "city:curator", label: t("Curator") },
      { id: "city:coordinator", label: t("Coordinator") },
      { id: "city:builder", label: t("Builders") },
    ];
    for (const b of board.cohorts?.badges ?? []) {
      list.push({ id: `badge:${b.slug}`, label: b.title });
    }
    for (const p of board.cohorts?.poaps ?? []) {
      list.push({ id: `fact:poap:${p.id}`, label: `${t("POAP")} · ${p.title}` });
    }
    for (const c of board.cohorts?.cohortList ?? []) {
      if (c.slug !== edit?.slug) {
        list.push({ id: `cohort:${c.slug}`, label: `${t("Cohort")} · ${c.title}` });
      }
    }
    return list;
  }, [board.cohorts, edit?.slug, t]);

  const excludeChoices = useMemo(
    () => [...termChoices, { id: "fact:spaces:cooldown" as CohortTermId, label: t("Recent no-show cooldown") }],
    [termChoices, t],
  );

  const toggle = (list: readonly CohortTermId[], id: CohortTermId): readonly CohortTermId[] =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  const liveExpr = useMemo(
    () => compileCohortBuilderSpec({ baseGroup, requireAll, requireAny, excludeAny }),
    [baseGroup, requireAll, requireAny, excludeAny],
  );
  const liveMatched = useMemo(
    () => matchingResidents(liveExpr, board.cohorts, board.residents),
    [liveExpr, board.cohorts, board.residents],
  );

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (!title.trim()) {
      setError(t("Please enter a cohort name"));
      return;
    }
    if (!liveExpr) {
      setError(t("Please select at least one condition"));
      return;
    }
    setBusy(true);
    setError("");
    const res = await saveCohort({
      ...(edit ? { slug: edit.slug } : {}),
      title,
      about,
      expr: liveExpr,
    });
    if (res.ok) {
      onClose();
      toast(edit ? t("Updated") : t("Cohort created"));
    } else {
      setError(res.error.messageKey);
    }
    setBusy(false);
  };

  const doRemove = async (): Promise<void> => {
    if (!edit || busy) return;
    setBusy(true);
    setError("");
    const res = await removeCohort(edit.slug);
    if (res.ok) {
      onClose();
      toast(t("Deleted"));
    } else {
      setError(res.error.messageKey);
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={edit ? t("Edit cohort") : t("New cohort")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("Confirm delete")}
              </button>
            ) : (
              <button type="button" className="btn ghost rl-left" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {t("Delete")}
              </button>
            )
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="button" className="btn rl-cta" disabled={busy || !liveExpr} onClick={() => void submit()}>
            {edit ? t("Save") : t("Create")}
          </button>
        </>
      }
    >
      <div className="rl-form">
        <label className="rl-field">
          <span>{t("Cohort name")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_COHORT_TITLE_MAX}
            dir="auto"
            placeholder={t("e.g., Verified Podcasters, Active Residents")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("Description (optional)")}</span>
          <input
            type="text"
            value={about}
            maxLength={ROLE_COHORT_ABOUT_MAX}
            dir="auto"
            placeholder={t("Reusable across Spaces, Podcast, and Events")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("Base audience")}</span>
          <select value={baseGroup} onChange={(e) => setBaseGroup(e.target.value as CohortBuilderSpec["baseGroup"])}>
            <option value="resident">{t("Residents")}</option>
            <option value="member">{t("All members")}</option>
            <option value="officer">{t("Coordinators & Curators")}</option>
            <option value="any">{t("Any (compose from conditions below)")}</option>
          </select>
        </label>

        <div className="rl-field">
          <span>{t("Must match all (AND)")}</span>
          <div className="rl-pick-grid">
            {termChoices.map((c) => {
              const on = requireAll.includes(c.id);
              return (
                <button
                  key={`all-${c.id}`}
                  type="button"
                  className={on ? "rl-pick-btn on" : "rl-pick-btn"}
                  onClick={() => setRequireAll((prev) => toggle(prev, c.id))}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rl-field">
          <span>{t("Match any of (OR)")}</span>
          <div className="rl-pick-grid">
            {termChoices.map((c) => {
              const on = requireAny.includes(c.id);
              return (
                <button
                  key={`any-${c.id}`}
                  type="button"
                  className={on ? "rl-pick-btn on" : "rl-pick-btn"}
                  onClick={() => setRequireAny((prev) => toggle(prev, c.id))}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rl-field">
          <span>{t("Exclude (NOT)")}</span>
          <div className="rl-pick-grid">
            {excludeChoices.map((c) => {
              const on = excludeAny.includes(c.id);
              return (
                <button
                  key={`exc-${c.id}`}
                  type="button"
                  className={on ? "rl-pick-btn exc on" : "rl-pick-btn"}
                  onClick={() => setExcludeAny((prev) => toggle(prev, c.id))}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="rl-preview-box">
          <div className="rl-preview-head">
            <span>{t("Live preview")}</span>
            <b>{t("{n, plural, one {# match} other {# matches}}", { n: liveMatched.length })}</b>
          </div>
          {liveMatched.length > 0 ? (
            <div className="rl-chips">
              {liveMatched.slice(0, 12).map((did) => (
                <NameChip key={did} did={did} useName={useName} />
              ))}
              {liveMatched.length > 12 ? <span className="rl-more-hint">{`+${fmt.number(liveMatched.length - 12)}`}</span> : null}
            </div>
          ) : (
            <p className="rl-empty-line">{t("No residents match current rules")}</p>
          )}
        </div>
      </div>
    </Sheet>
  );
}

function RoleWorkbench({
  board,
  loading,
  embedded,
  useName,
  saveBadge,
  removeBadge,
  grantBadge,
  revokeBadge,
  saveCohort,
  removeCohort,
  toast,
  t,
}: {
  readonly board: RoleBoard;
  readonly loading: boolean;
  readonly embedded: boolean;
  readonly useName: RolePageProps["useName"];
  readonly saveBadge: RoleFace["saveBadge"];
  readonly removeBadge: RoleFace["removeBadge"];
  readonly grantBadge: RoleFace["grantBadge"];
  readonly revokeBadge: RoleFace["revokeBadge"];
  readonly saveCohort: RoleFace["saveCohort"];
  readonly removeCohort: RoleFace["removeCohort"];
  readonly toast: RolePageProps["toast"];
  readonly t: T;
}): ReactNode {
  const [tab, setTab] = useState<TabKey>("badges");
  const [modal, setModal] = useState<ModalState>(null);

  const closed = board.city?.closed === true;
  const badges = board.cohorts?.badges ?? [];
  const cohortList = board.cohorts?.cohortList ?? [];

  if (loading) {
    return <SectionSkeleton variant="rows" rows={4} label={t("Role Groups")} />;
  }

  if (!board.city) {
    return <EmptyState title={t("No cities yet")} />;
  }

  return (
    <div className={embedded ? "rl-embed" : "rl-body"}>
      <div className="rl-top">
        <nav className="rl-tabs" aria-label={t("Role Groups")}>
          <button type="button" className={tab === "badges" ? "rl-tab on" : "rl-tab"} onClick={() => setTab("badges")}>
            <span>{t("Badges")}</span>
            {badges.length > 0 ? <i className="rl-count">{fmt.number(badges.length)}</i> : null}
          </button>
          <button type="button" className={tab === "cohorts" ? "rl-tab on" : "rl-tab"} onClick={() => setTab("cohorts")}>
            <span>{t("Cohorts")}</span>
            {cohortList.length > 0 ? <i className="rl-count">{fmt.number(cohortList.length)}</i> : null}
          </button>
        </nav>

        {!closed && board.canManage ? (
          <div className="rl-top-acts">
            {tab === "badges" ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                {t("New badge", { $ctx: "badges tab button" })}
              </button>
            ) : (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("New cohort", { $ctx: "cohorts tab button" })}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {tab === "badges" ? (
        badges.length === 0 ? (
          <EmptyState
            title={t("No badges yet")}
            description={
              board.canManage && !closed ? t("Create badges like Audio Pass or Podcast Steward for Spaces, Podcast, and Events") : undefined
            }
            action={
              board.canManage && !closed ? (
                <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                  {t("New badge", { $ctx: "badges tab button" })}
                </button>
              ) : undefined
            }
          />
        ) : (
          <div className="rl-list">
            {badges.map((b) => (
              <BadgeRow
                key={b.slug}
                badge={b}
                board={board}
                closed={closed}
                useName={useName}
                onEdit={() => setModal({ kind: "badge", edit: b })}
                grantBadge={grantBadge}
                revokeBadge={revokeBadge}
                toast={toast}
                t={t}
              />
            ))}
          </div>
        )
      ) : cohortList.length === 0 ? (
        <EmptyState
          title={t("No cohorts yet")}
          description={
            board.canManage && !closed ? t("Compose resident roles, badges, and POAPs with AND / OR / EXCLUDE rules") : undefined
          }
          action={
            board.canManage && !closed ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("New cohort", { $ctx: "cohorts tab button" })}
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="rl-list">
          {cohortList.map((c) => (
            <CohortRow
              key={c.slug}
              cohort={c}
              board={board}
              closed={closed}
              useName={useName}
              onEdit={() => setModal({ kind: "cohort", edit: c })}
              t={t}
            />
          ))}
        </div>
      )}

      {modal?.kind === "badge" && !closed ? (
        <BadgeEditSheet
          board={board}
          {...(modal.edit ? { edit: modal.edit } : {})}
          onClose={() => setModal(null)}
          saveBadge={saveBadge}
          removeBadge={removeBadge}
          toast={toast}
          t={t}
        />
      ) : null}

      {modal?.kind === "cohort" && !closed ? (
        <CohortEditSheet
          board={board}
          {...(modal.edit ? { edit: modal.edit } : {})}
          useName={useName}
          onClose={() => setModal(null)}
          saveCohort={saveCohort}
          removeCohort={removeCohort}
          toast={toast}
          t={t}
        />
      ) : null}
    </div>
  );
}

export function EmbassyRolesPanel(props: EmbassyRolesProps): ReactNode {
  const { useBoard, useCity, useName, saveBadge, removeBadge, grantBadge, revokeBadge, saveCohort, removeCohort, toast, t } = props;
  const board = useBoard((b) => b);
  const cityReady = useCity((c) => c.loaded);
  return (
    <RoleWorkbench
      board={board}
      loading={!cityReady || !board.loaded}
      embedded
      useName={useName}
      saveBadge={saveBadge}
      removeBadge={removeBadge}
      grantBadge={grantBadge}
      revokeBadge={revokeBadge}
      saveCohort={saveCohort}
      removeCohort={removeCohort}
      toast={toast}
      t={t}
    />
  );
}

export function RolePage(props: RolePageProps): ReactNode {
  const {
    useBoard,
    useCity,
    useApps,
    useName,
    renderFactorySlot,
    go,
    saveBadge,
    removeBadge,
    grantBadge,
    revokeBadge,
    saveCohort,
    removeCohort,
    toast,
    t,
  } = props;
  const board = useBoard((b) => b);
  const cityReady = useCity((c) => c.loaded);
  const title = useApps((apps) => apps.find((a) => a.name === "role")?.title ?? t("Role Groups"));
  const plain = <PageBar title={title} picture={<Picture art="stele" />} back={{ label: t("Back to Home"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "stele" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame rl-frame">
      {bar}
      {line}
      <main className="rl-main">
        <RoleWorkbench
          board={board}
          loading={!cityReady || !board.loaded}
          embedded={false}
          useName={useName}
          saveBadge={saveBadge}
          removeBadge={removeBadge}
          grantBadge={grantBadge}
          revokeBadge={revokeBadge}
          saveCohort={saveCohort}
          removeCohort={removeCohort}
          toast={toast}
          t={t}
        />
      </main>
    </div>
  );
}
