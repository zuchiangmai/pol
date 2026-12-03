import {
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
import type { MainProps, SlotProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useState } from "react";
import {
  type EmbassyRolesOwner,
  ROLE_BADGE_ABOUT_MAX,
  ROLE_BADGE_TITLE_MAX,
  ROLE_COHORT_ABOUT_MAX,
  ROLE_COHORT_TITLE_MAX,
  ROLE_GRANT_NOTE_MAX,
  type RoleBoard,
  type RoleModel,
} from "../model.ts";
import type { RoleStoreProps } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./role.css";

/** Injected face passed to `@pol-market/role`'s standalone page and Embassy slot. */
export interface RoleFace {
  readonly hooks: {
    readonly board: Source<RoleBoard>;
  };
  readonly saveBadge: RoleModel["saveBadge"];
  readonly removeBadge: RoleModel["removeBadge"];
  readonly grantBadge: RoleModel["grantBadge"];
  readonly revokeBadge: RoleModel["revokeBadge"];
  readonly saveCohort: RoleModel["saveCohort"];
  readonly removeCohort: RoleModel["removeCohort"];
}

/** Props for the standalone `/role` page. */
export type RolePageProps = MainProps<RoleFace, "role"> & RoleStoreProps;
/** Props for the embedded `embassy.roles` slot panel. */
export type EmbassyRolesProps = SlotProps<RoleFace, EmbassyRolesOwner>;

type T = RolePageProps["t"];
type TabKey = "badges" | "cohorts";
type ModalState =
  | { readonly kind: "badge"; readonly edit?: FoldedBadge }
  | { readonly kind: "cohort"; readonly edit?: FoldedCohort }
  | null;

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function termLabel(term: CohortTermId, cohorts: FoldedCohorts | null, t: T): string {
  if (term === "city:member") return t("全部成员");
  if (term === "city:resident") return t("常驻居民");
  if (term === "city:curator") return t("策展人");
  if (term === "city:coordinator") return t("协调者");
  if (term === "city:builder") return t("建设者");
  if (term === "fact:spaces:cooldown") return t("近期未按时签到");
  if (term.startsWith("badge:")) {
    const slug = term.slice(6);
    return cohorts?.badges.find((b) => b.slug === slug)?.title ?? slug;
  }
  if (term.startsWith("fact:poap:")) {
    const id = term.slice(10);
    const hit = cohorts?.poaps.find((p) => p.id === id);
    return hit ? `${t("纪念章")} · ${hit.title}` : t("纪念章");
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
    return t("协调者与策展人");
  }
  return t("指定身份组");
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
  readonly grantBadge: RoleModel["grantBadge"];
  readonly revokeBadge: RoleModel["revokeBadge"];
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
    try {
      await grantBadge({ badge: badge.slug, subject: effectiveDid, ...(note.trim() ? { note: note.trim() } : {}) });
      setNote("");
      toast(t("已发放"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusy(false);
  };

  const doRevoke = async (subject: string): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await revokeBadge(badge.slug, subject);
      toast(t("已移除"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusy(false);
  };

  return (
    <article className="rl-card">
      <div className="rl-card-head">
        <div className="rl-card-title-row">
          <h3 dir="auto">{badge.title}</h3>
          <span className="rl-pill ok">{t("{n} 人持有", { n: badge.holders.length })}</span>
          <Unsent pending={badge.pending} />
        </div>
        {!closed && board.canManage ? (
          <button type="button" className="btn ghost sm" onClick={onEdit}>
            {t("编辑")}
          </button>
        ) : null}
      </div>

      <p className="rl-meta">
        {[badge.about, `${t("发证人")}：${issuerSummary(badge.issuer, board.cohorts, t)}`].filter(Boolean).join(" · ")}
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
              removeLabel={t("移除")}
            />
          ))}
        </div>
      ) : (
        <p className="rl-empty-line">{t("暂未发放给任何成员")}</p>
      )}

      {mayIssue && candidates.length > 0 ? (
        <div className="rl-grant-bar">
          <select aria-label={t("选择居民")} value={effectiveDid} onChange={(e) => setSelectedDid(e.target.value)}>
            {candidates.map((did) => (
              <ResidentOption key={did} did={did} useName={useName} />
            ))}
          </select>
          <input
            type="text"
            value={note}
            maxLength={ROLE_GRANT_NOTE_MAX}
            dir="auto"
            placeholder={t("备注（选填）")}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="button" className="btn sm rl-cta" disabled={busy || !effectiveDid} onClick={() => void doGrant()}>
            {t("发放给居民")}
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
          <span className="rl-pill">{t("命中 {n} 人", { n: matched.length })}</span>
          <Unsent pending={cohort.pending} />
        </div>
        {!closed && board.canManage ? (
          <button type="button" className="btn ghost sm" onClick={onEdit}>
            {t("编辑")}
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
            {spec.baseGroup === "member" ? t("全部成员") : spec.baseGroup === "resident" ? t("常驻居民") : t("协调者与策展人")}
          </span>
        ) : null}
        {spec.requireAll.map((term) => (
          <span key={`all-${term}`} className="rl-rule-pill all">
            {`${t("且")} ${termLabel(term, board.cohorts, t)}`}
          </span>
        ))}
        {spec.requireAny.length > 0 ? (
          <span className="rl-rule-pill any">
            {`${t("任一")}：${spec.requireAny.map((term) => termLabel(term, board.cohorts, t)).join(" / ")}`}
          </span>
        ) : null}
        {spec.excludeAny.map((term) => (
          <span key={`exc-${term}`} className="rl-rule-pill exc">
            {`${t("排除")} ${termLabel(term, board.cohorts, t)}`}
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
              {showAll ? t("收起") : t("还有 {n} 人", { n: matched.length - 8 })}
            </button>
          ) : null}
        </div>
      ) : (
        <p className="rl-empty-line">{t("当前没有符合条件的居民")}</p>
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
  readonly saveBadge: RoleModel["saveBadge"];
  readonly removeBadge: RoleModel["removeBadge"];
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
      setError(t("请填写身份名称"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await saveBadge({
        ...(edit ? { slug: edit.slug } : {}),
        title,
        about,
        ...(issuerSlug ? { issuer: { op: "atom", id: `badge:${issuerSlug}` } } : {}),
      });
      onClose();
      toast(edit ? t("已更新") : t("已创建身份"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  const doRemove = async (): Promise<void> => {
    if (!edit || busy) return;
    setBusy(true);
    setError("");
    try {
      await removeBadge(edit.slug);
      onClose();
      toast(t("已删除"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={edit ? t("编辑专项身份") : t("新建专项身份")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("确认删除")}
              </button>
            ) : (
              <button type="button" className="btn ghost rl-left" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {t("删除")}
              </button>
            )
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="button" className="btn rl-cta" disabled={busy} onClick={() => void submit()}>
            {edit ? t("保存") : t("创建")}
          </button>
        </>
      }
    >
      <div className="rl-form">
        <label className="rl-field">
          <span>{t("身份名称")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_BADGE_TITLE_MAX}
            dir="auto"
            placeholder={t("例如：音频证、播客主理、驻地艺术家")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("用途说明（选填）")}</span>
          <input
            type="text"
            value={about}
            maxLength={ROLE_BADGE_ABOUT_MAX}
            dir="auto"
            placeholder={t("例如：完成录音室设备培训后发放")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        {otherBadges.length > 0 ? (
          <label className="rl-field">
            <span>{t("谁可以发放此身份")}</span>
            <select value={issuerSlug} onChange={(e) => setIssuerSlug(e.target.value)}>
              <option value="">{t("默认：协调者与策展人")}</option>
              {otherBadges.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {t("委托给「{title}」持有人", { title: b.title })}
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
  readonly saveCohort: RoleModel["saveCohort"];
  readonly removeCohort: RoleModel["removeCohort"];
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
      { id: "city:resident", label: t("常驻居民") },
      { id: "city:curator", label: t("策展人") },
      { id: "city:coordinator", label: t("协调者") },
      { id: "city:builder", label: t("建设者") },
    ];
    for (const b of board.cohorts?.badges ?? []) {
      list.push({ id: `badge:${b.slug}`, label: b.title });
    }
    for (const p of board.cohorts?.poaps ?? []) {
      list.push({ id: `fact:poap:${p.id}`, label: `${t("纪念章")} · ${p.title}` });
    }
    for (const c of board.cohorts?.cohortList ?? []) {
      if (c.slug !== edit?.slug) {
        list.push({ id: `cohort:${c.slug}`, label: `${t("人群")} · ${c.title}` });
      }
    }
    return list;
  }, [board.cohorts, edit?.slug, t]);

  const excludeChoices = useMemo(
    () => [...termChoices, { id: "fact:spaces:cooldown" as CohortTermId, label: t("近期未按时签到") }],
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
      setError(t("请填写组合人群名称"));
      return;
    }
    if (!liveExpr) {
      setError(t("请至少选择一个身份条件"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await saveCohort({
        ...(edit ? { slug: edit.slug } : {}),
        title,
        about,
        expr: liveExpr,
      });
      onClose();
      toast(edit ? t("已更新") : t("已创建组合人群"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  const doRemove = async (): Promise<void> => {
    if (!edit || busy) return;
    setBusy(true);
    setError("");
    try {
      await removeCohort(edit.slug);
      onClose();
      toast(t("已删除"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={edit ? t("编辑组合人群") : t("新建组合人群")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          {edit ? (
            confirmRemove ? (
              <button type="button" className="btn rl-danger rl-left" disabled={busy} onClick={() => void doRemove()}>
                {t("确认删除")}
              </button>
            ) : (
              <button type="button" className="btn ghost rl-left" disabled={busy} onClick={() => setConfirmRemove(true)}>
                {t("删除")}
              </button>
            )
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="button" className="btn rl-cta" disabled={busy || !liveExpr} onClick={() => void submit()}>
            {edit ? t("保存") : t("创建")}
          </button>
        </>
      }
    >
      <div className="rl-form">
        <label className="rl-field">
          <span>{t("人群名称")}</span>
          <input
            type="text"
            value={title}
            maxLength={ROLE_COHORT_TITLE_MAX}
            dir="auto"
            placeholder={t("例如：认证播客创作者、活跃居民")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("说明（选填）")}</span>
          <input
            type="text"
            value={about}
            maxLength={ROLE_COHORT_ABOUT_MAX}
            dir="auto"
            placeholder={t("供空间、播客与活动直接选用")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        <label className="rl-field">
          <span>{t("基础范围")}</span>
          <select value={baseGroup} onChange={(e) => setBaseGroup(e.target.value as CohortBuilderSpec["baseGroup"])}>
            <option value="resident">{t("常驻居民")}</option>
            <option value="member">{t("全部成员")}</option>
            <option value="officer">{t("协调者与策展人")}</option>
            <option value="any">{t("不限（按下方条件自由组合）")}</option>
          </select>
        </label>

        <div className="rl-field">
          <span>{t("必须同时满足（且）")}</span>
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
          <span>{t("满足任一即可（或）")}</span>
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
          <span>{t("排除以下人群（不包含）")}</span>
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
            <span>{t("实时预览")}</span>
            <b>{t("命中 {n} 人", { n: liveMatched.length })}</b>
          </div>
          {liveMatched.length > 0 ? (
            <div className="rl-chips">
              {liveMatched.slice(0, 12).map((did) => (
                <NameChip key={did} did={did} useName={useName} />
              ))}
              {liveMatched.length > 12 ? <span className="rl-more-hint">{`+${fmt.number(liveMatched.length - 12)}`}</span> : null}
            </div>
          ) : (
            <p className="rl-empty-line">{t("当前条件未命中任何居民")}</p>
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
  readonly saveBadge: RoleModel["saveBadge"];
  readonly removeBadge: RoleModel["removeBadge"];
  readonly grantBadge: RoleModel["grantBadge"];
  readonly revokeBadge: RoleModel["revokeBadge"];
  readonly saveCohort: RoleModel["saveCohort"];
  readonly removeCohort: RoleModel["removeCohort"];
  readonly toast: RolePageProps["toast"];
  readonly t: T;
}): ReactNode {
  const [tab, setTab] = useState<TabKey>("badges");
  const [modal, setModal] = useState<ModalState>(null);

  const closed = board.city?.closed === true;
  const badges = board.cohorts?.badges ?? [];
  const cohortList = board.cohorts?.cohortList ?? [];

  if (loading) {
    return <SectionSkeleton variant="rows" rows={4} label={t("身份组")} />;
  }

  if (!board.city) {
    return <EmptyState title={t("暂无所在的城")} />;
  }

  return (
    <div className={embedded ? "rl-embed" : "rl-body"}>
      <div className="rl-top">
        <nav className="rl-tabs" aria-label={t("身份组")}>
          <button type="button" className={tab === "badges" ? "rl-tab on" : "rl-tab"} onClick={() => setTab("badges")}>
            <span>{t("专项身份")}</span>
            {badges.length > 0 ? <i className="rl-count">{fmt.number(badges.length)}</i> : null}
          </button>
          <button type="button" className={tab === "cohorts" ? "rl-tab on" : "rl-tab"} onClick={() => setTab("cohorts")}>
            <span>{t("组合人群")}</span>
            {cohortList.length > 0 ? <i className="rl-count">{fmt.number(cohortList.length)}</i> : null}
          </button>
        </nav>

        {!closed && board.canManage ? (
          <div className="rl-top-acts">
            {tab === "badges" ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                {t("新建身份")}
              </button>
            ) : (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("新建组合")}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {tab === "badges" ? (
        badges.length === 0 ? (
          <EmptyState
            title={t("暂无专项身份")}
            description={board.canManage && !closed ? t("创建如「音频证」「播客主理」等身份，供空间、播客和活动共用") : undefined}
            action={
              board.canManage && !closed ? (
                <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "badge" })}>
                  {t("新建身份")}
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
          title={t("暂无组合人群")}
          description={
            board.canManage && !closed ? t("用「且 / 或 / 排除」自由组合居民职务、专项身份与纪念章，供各应用直接选用") : undefined
          }
          action={
            board.canManage && !closed ? (
              <button type="button" className="btn rl-cta" onClick={() => setModal({ kind: "cohort" })}>
                {t("新建组合")}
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

/** Embedded panel mounted inside Embassy under `人 → 身份组` (`embassy.roles`). */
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

/** Standalone `/role` page allowing delegated stewards (non-coordinators) to grant and inspect badges. */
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
  const title = useApps((apps) => apps.find((a) => a.name === "role")?.title ?? t("身份组"));
  const plain = <PageBar title={title} picture={<Picture art="seal" />} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "seal" } }, { fallback: plain });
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
