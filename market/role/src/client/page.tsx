import {
  type ActionOutcome,
  type CohortBuilderSpec,
  type CohortExpr,
  type CohortTermId,
  canIssueBadge,
  compileCohortBuilderSpec,
  DEFAULT_BADGE_ISSUER,
  evalPersonCohort,
  type FoldedBadge,
  type FoldedCohort,
  type FoldedCohorts,
  inspectCohortBuilderSpec,
  isRolePermission,
  MAX_ROLE_PERMISSION_LENGTH,
  normalizeRolePermission,
  roleIncludesCycle,
  shortName,
} from "@pol/app-kit";
import type { EntryProps, MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type Dispatch, type ReactNode, type SetStateAction, useMemo, useState } from "react";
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
  if (term.startsWith("permission:")) return `${t("Permission")} · ${term.slice(11)}`;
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

function defaultIssuer(issuer: CohortExpr): boolean {
  return (
    issuer.op === "any" &&
    issuer.of.length === 2 &&
    issuer.of.some((term) => term.op === "atom" && term.id === "city:coordinator") &&
    issuer.of.some((term) => term.op === "atom" && term.id === "city:curator")
  );
}

function issuerSummary(issuer: CohortExpr, cohorts: FoldedCohorts | null, t: T): string {
  if (issuer.op === "atom") return termLabel(issuer.id, cohorts, t);
  if (issuer.op === "ref") return cohorts?.cohortTitles.get(issuer.cohort) ?? issuer.cohort;
  if (defaultIssuer(issuer)) {
    return t("Coordinators & Curators");
  }
  return t("Custom rule");
}

function sameChoices(values: readonly string[], original: readonly string[] = []): boolean {
  return values.length === original.length && values.every((value) => original.includes(value));
}

function permissionNames(badges: readonly FoldedBadge[]): string[] {
  return [...new Set(badges.flatMap((badge) => badge.permissions ?? []))].sort();
}

function Choices<Id extends string>({
  options,
  selected,
  change,
  exclude,
}: {
  readonly options: readonly { readonly id: Id; readonly label: string }[];
  readonly selected: readonly Id[];
  readonly change: Dispatch<SetStateAction<readonly Id[]>>;
  readonly exclude?: boolean;
}): ReactNode {
  return (
    <div className="rl-pick-grid">
      {options.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          className={exclude ? "rl-pick-btn exc" : "rl-pick-btn"}
          aria-pressed={selected.includes(id)}
          onClick={() => change((prev) => (prev.includes(id) ? prev.filter((v) => v !== id) : [...prev, id]))}
        >
          {label}
        </button>
      ))}
    </div>
  );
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
  readonly removeLabel?: (name: string) => string;
}): ReactNode {
  const name = useName(did) || shortName(did);
  return (
    <span className="rl-chip">
      <span>{name}</span>
      {canRevoke && onRevoke ? (
        <button type="button" className="rl-chip-del" aria-label={removeLabel?.(name)} onClick={onRevoke}>
          ×
        </button>
      ) : null}
    </span>
  );
}

function ResidentOption({ did, useName }: { readonly did: string; readonly useName: RolePageProps["useName"] }): ReactNode {
  const name = useName(did) || shortName(did);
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
  const inherited = (badge.members ?? []).filter((did) => !heldSet.has(did));
  const inheritedPermissions = (badge.effectivePermissions ?? []).filter((name) => !badge.permissions?.includes(name));
  const roleTitle = (slug: string) => termLabel(`badge:${slug}`, board.cohorts, t);
  const candidates = board.residents.filter((did) => !heldSet.has(did));
  const [selectedDid, setSelectedDid] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const effectiveDid = candidates.includes(selectedDid) ? selectedDid : "";

  const doGrant = async (): Promise<void> => {
    if (!effectiveDid || busy) return;
    setBusy(true);
    const res = await grantBadge({ badge: badge.slug, subject: effectiveDid, ...(note.trim() ? { note: note.trim() } : {}) });
    if (res.ok) {
      setNote("");
      setSelectedDid("");
      toast(t("Member added"));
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
          <span className="rl-pill ok">{t("{n, plural, one {# member} other {# members}}", { n: heldSet.size + inherited.length })}</span>
          <Unsent pending={badge.pending || badge.holders.some((h) => h.pending)} />
        </div>
        {!closed && board.canManage ? (
          <button type="button" className="btn ghost sm" onClick={onEdit}>
            {t("Edit")}
          </button>
        ) : null}
      </div>

      {badge.about ? (
        <p className="rl-meta" dir="auto">
          {badge.about}
        </p>
      ) : null}
      <dl className="rl-details">
        {badge.includes?.length ? (
          <>
            <dt>{t("Includes")}</dt>
            <dd>{badge.includes.map(roleTitle).join(" · ")}</dd>
          </>
        ) : null}
        {badge.parents?.length ? (
          <>
            <dt>{t("Belongs to")}</dt>
            <dd>{badge.parents.map(roleTitle).join(" · ")}</dd>
          </>
        ) : null}
        {badge.permissions?.length ? (
          <>
            <dt>{t("Permissions")}</dt>
            <dd>{badge.permissions.join(" · ")}</dd>
          </>
        ) : null}
        {inheritedPermissions.length ? (
          <>
            <dt>{t("Inherited permissions")}</dt>
            <dd>{inheritedPermissions.join(" · ")}</dd>
          </>
        ) : null}
        <dt>{t("Assigned by")}</dt>
        <dd>{issuerSummary(badge.issuer, board.cohorts, t)}</dd>
        {badge.holders.length ? (
          <>
            <dt>{t("Direct members")}</dt>
            <dd className="rl-chips">
              {badge.holders.map((h) => (
                <NameChip
                  key={h.subject}
                  did={h.subject}
                  useName={useName}
                  canRevoke={mayIssue}
                  onRevoke={() => void doRevoke(h.subject)}
                  removeLabel={(name) => t("Remove {name}", { name })}
                />
              ))}
            </dd>
          </>
        ) : null}
        {inherited.length ? (
          <>
            <dt>{t("From included roles")}</dt>
            <dd className="rl-chips">
              {inherited.map((did) => (
                <NameChip key={did} did={did} useName={useName} />
              ))}
            </dd>
          </>
        ) : null}
      </dl>

      {mayIssue && candidates.length > 0 ? (
        <div className="rl-grant-bar">
          <select aria-label={t("Select resident")} value={effectiveDid} onChange={(e) => setSelectedDid(e.target.value)}>
            <option value="">{t("Select resident")}</option>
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
            {t("Add Member")}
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
            {`${t("ANY")} ${spec.requireAny.map((term) => termLabel(term, board.cohorts, t)).join(" / ")}`}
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
  const badges = board.cohorts?.badges ?? [];
  const otherBadges = badges.filter((b) => b.slug !== edit?.slug);
  const issuer = edit?.issuer ?? DEFAULT_BADGE_ISSUER;
  const initialIssuer =
    issuer.op === "atom" && otherBadges.some((b) => issuer.id === `badge:${b.slug}`)
      ? issuer.id.slice(6)
      : defaultIssuer(issuer)
        ? ""
        : "current-rule:";
  const [title, setTitle] = useState(edit?.title ?? "");
  const [about, setAbout] = useState(edit?.about ?? "");
  const [issuerSlug, setIssuerSlug] = useState(initialIssuer);
  const originalIncludes = edit?.declaredIncludes ?? edit?.includes;
  const [includes, setIncludes] = useState<readonly string[]>(originalIncludes ?? []);
  const [permissions, setPermissions] = useState<readonly string[]>(edit?.permissions ?? []);
  const [draft, setDraft] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const children = useMemo(
    () => badges.filter((b) => !edit || (b.slug !== edit.slug && !roleIncludesCycle(badges, edit.slug, [b.slug]))),
    [badges, edit],
  );
  const childChoices = children.map((b) => ({ id: b.slug, label: b.title }));
  for (const id of new Set(originalIncludes)) {
    if (!childChoices.some((c) => c.id === id)) {
      childChoices.push({ id, label: `${t("Inactive")} · ${badges.find((b) => b.slug === id)?.title ?? id}` });
    }
  }
  const choices = [...new Set([...permissionNames(badges), ...permissions])];
  const permission = normalizeRolePermission(draft);
  const nextPermissions = permission && !permissions.includes(permission) ? [...permissions, permission] : permissions;
  const permissionError =
    !permission || isRolePermission(permission)
      ? ""
      : permission.length > MAX_ROLE_PERMISSION_LENGTH
        ? t("Use at most {n} characters.", { n: MAX_ROLE_PERMISSION_LENGTH })
        : t("Start with a letter or number. Use letters, numbers, spaces, periods, underscores, slashes or hyphens.");
  const addPermission = () => {
    if (!permission || permissionError !== "") return;
    setPermissions(nextPermissions);
    setDraft("");
  };

  const submit = async (): Promise<void> => {
    if (busy) return;
    if (!title.trim()) {
      setError(t("Enter a role name."));
      return;
    }
    if (permissionError !== "") return;
    setBusy(true);
    setError("");
    const res = await saveBadge({
      ...(edit ? { slug: edit.slug } : {}),
      title,
      ...(about !== edit?.about ? { about } : {}),
      ...(!sameChoices(includes, originalIncludes) ? { includes } : {}),
      ...(!sameChoices(nextPermissions, edit?.permissions) ? { permissions: nextPermissions } : {}),
      ...(issuerSlug === initialIssuer ? {} : { issuer: issuerSlug ? { op: "atom", id: `badge:${issuerSlug}` } : DEFAULT_BADGE_ISSUER }),
    });
    if (res.ok) {
      onClose();
      toast(edit ? t("Updated") : t("Role created"));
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
      title={edit ? t("Edit Role") : t("New Role")}
      closeLabel={t("Close")}
      {...(permissionError || error ? { error: permissionError || error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("Confirm Delete")}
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
          <button type="button" className="btn rl-cta" disabled={busy || permissionError !== ""} onClick={() => void submit()}>
            {edit ? t("Save") : t("Create")}
          </button>
        </>
      }
    >
      <div className="rl-form">
        <label className="rl-field">
          <span>{t("Role name")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_BADGE_TITLE_MAX}
            dir="auto"
            placeholder={t("Podcast Host")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("Description (optional)")}</span>
          <input
            type="text"
            value={about}
            maxLength={ROLE_BADGE_ABOUT_MAX}
            dir="auto"
            placeholder={t("Hosts studio sessions")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        {childChoices.length > 0 ? (
          <div className="rl-field">
            <span>{t("Included roles")}</span>
            <Choices options={childChoices} selected={includes} change={setIncludes} />
          </div>
        ) : null}

        <div className="rl-field">
          <span>{t("Permissions")}</span>
          {choices.length ? (
            <Choices options={choices.map((name) => ({ id: name, label: name }))} selected={permissions} change={setPermissions} />
          ) : null}
          <div className="rl-permission">
            <input
              aria-label={t("Permission name")}
              aria-invalid={Boolean(permissionError)}
              placeholder={t("Permission name")}
              type="text"
              value={draft}
              dir="auto"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  addPermission();
                }
              }}
            />
            <button className="btn" type="button" disabled={!permission || permissionError !== ""} onClick={addPermission}>
              {t("Add")}
            </button>
          </div>
        </div>

        {otherBadges.length > 0 || initialIssuer ? (
          <label className="rl-field">
            <span>{t("Who can assign this role")}</span>
            <select value={issuerSlug} onChange={(e) => setIssuerSlug(e.target.value)}>
              {initialIssuer === "current-rule:" ? <option value={initialIssuer}>{issuerSummary(issuer, board.cohorts, t)}</option> : null}
              <option value="">{t("Coordinators & Curators")}</option>
              {otherBadges.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {b.title}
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
    for (const permission of permissionNames(board.cohorts?.badges ?? [])) {
      const id: CohortTermId = `permission:${permission}`;
      list.push({ id, label: termLabel(id, board.cohorts, t) });
    }
    for (const id of [...initialSpec.requireAll, ...initialSpec.requireAny, ...initialSpec.excludeAny]) {
      if ((id.startsWith("permission:") || id.startsWith("badge:")) && !list.some((term) => term.id === id)) {
        list.push({ id, label: termLabel(id, board.cohorts, t) });
      }
    }
    for (const p of board.cohorts?.poaps ?? []) {
      list.push({ id: `fact:poap:${p.id}`, label: `${t("POAP")} · ${p.title}` });
    }
    for (const c of board.cohorts?.cohortList ?? []) {
      if (c.slug !== edit?.slug) {
        list.push({ id: `cohort:${c.slug}`, label: `${t("Rule")} · ${c.title}` });
      }
    }
    return list;
  }, [board.cohorts, edit?.slug, initialSpec, t]);

  const excludeChoices = useMemo<typeof termChoices>(
    () => [...termChoices, { id: "fact:spaces:cooldown", label: t("Recent no-show cooldown") }],
    [termChoices, t],
  );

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
      setError(t("Enter a rule name."));
      return;
    }
    if (!liveExpr) {
      setError(t("Choose a condition."));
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
      toast(edit ? t("Updated") : t("Rule created"));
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
      title={edit ? t("Edit Rule") : t("New Rule")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("Confirm Delete")}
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
          <span>{t("Rule name")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_COHORT_TITLE_MAX}
            dir="auto"
            placeholder={t("Active Residents")}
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
            placeholder={t("Residents with studio access")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("Base audience")}</span>
          <select
            value={baseGroup}
            onChange={(e) => {
              const next = e.target.value;
              if (next === "resident" || next === "member" || next === "officer" || next === "any") setBaseGroup(next);
            }}
          >
            <option value="resident">{t("Residents")}</option>
            <option value="member">{t("All members")}</option>
            <option value="officer">{t("Coordinators & Curators")}</option>
            <option value="any">{t("Any (compose from conditions below)")}</option>
          </select>
        </label>

        <div className="rl-field">
          <span>{t("Must match all (AND)")}</span>
          <Choices options={termChoices} selected={requireAll} change={setRequireAll} />
        </div>

        <div className="rl-field">
          <span>{t("Match any of (OR)")}</span>
          <Choices options={termChoices} selected={requireAny} change={setRequireAny} />
        </div>

        <div className="rl-field">
          <span>{t("Exclude (NOT)")}</span>
          <Choices options={excludeChoices} selected={excludeAny} change={setExcludeAny} exclude />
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
    return <SectionSkeleton variant="rows" rows={4} label={t("Roles")} />;
  }

  if (!board.city) {
    return <EmptyState title={t("No cities yet")} />;
  }

  return (
    <div className={embedded ? "rl-embed" : "rl-body"}>
      <div className="rl-top">
        <nav className="rl-tabs" aria-label={t("Roles")}>
          <button
            type="button"
            aria-pressed={tab === "badges"}
            className={tab === "badges" ? "rl-tab on" : "rl-tab"}
            onClick={() => setTab("badges")}
          >
            <span>{t("Roles")}</span>
            {badges.length > 0 ? <i className="rl-count">{fmt.number(badges.length)}</i> : null}
          </button>
          <button
            type="button"
            aria-pressed={tab === "cohorts"}
            className={tab === "cohorts" ? "rl-tab on" : "rl-tab"}
            onClick={() => setTab("cohorts")}
          >
            <span>{t("Rules")}</span>
            {cohortList.length > 0 ? <i className="rl-count">{fmt.number(cohortList.length)}</i> : null}
          </button>
        </nav>

        {!closed && board.canManage && (tab === "badges" ? badges.length : cohortList.length) > 0 ? (
          <div className="rl-top-acts">
            {tab === "badges" ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                {t("New Role")}
              </button>
            ) : (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("New Rule")}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {tab === "badges" ? (
        badges.length === 0 ? (
          <EmptyState
            title={t("No roles yet.")}
            action={
              board.canManage && !closed ? (
                <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                  {t("New Role")}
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
          title={t("No rules yet.")}
          action={
            board.canManage && !closed ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("New Rule")}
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
  const title = useApps((apps) => apps.find((a) => a.name === "role")?.title ?? t("Roles"));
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
