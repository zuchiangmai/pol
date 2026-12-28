import { recapSlidesHref } from "@pol/app-kit";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import { GeneratedField } from "@pol/ui-kit/generative";
import type { ReactNode } from "react";
import type { ApprovalScope } from "../commands.ts";
import { isPlainRecord } from "../model.ts";
import type { DemosHomeTurn } from "../turns.ts";
import { SkillDiffPreview } from "./draft-diff-card.tsx";
import type { DemosTranslator } from "./shared.ts";

export function formatLanguageTag(code: string): string {
  const clean = code.trim();
  if (!clean) return "";
  try {
    return new Intl.DisplayNames([clean], { type: "language" }).of(clean) ?? clean;
  } catch {
    return clean;
  }
}

const INTERNAL_REVIEW_KEYS = new Set(["cid", "bytes", "w", "h", "work", "expectedRev", "expectedOwner", "manuscript"]);

function readableName(key: string): string {
  const name = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./-]+/g, " ")
    .trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function actionName(tool: string, t: DemosTranslator): string {
  switch (tool) {
    case "join":
      return t("Join");
    case "create":
      return t("Create");
    case "book":
      return t("Book");
    case "setCard":
    case "set-card":
      return t("Update Card");
    case "import":
      return t("Import Page");
    case "publish":
      return t("Publish");
    case "deploy":
      return t("Deploy");
    case "publish_city_notice":
      return t("Post to Notices");
    case "publish_city_archive":
      return t("Save to Archive");
    case "propose_draft":
      return t("Save a draft");
    case "pol_skill_save":
    case "skill_save":
      return t("Use this approach next time?");
    case "personal_memory":
      return t("Memory");
    case "routine_save":
      return t("Save a routine");
    case "sandbox_exec":
      return t("Run a command");
    default:
      return readableName(tool) || t("Review this action");
  }
}

interface ActionContext {
  readonly city: string | null;
  readonly cityName: string;
  readonly t: DemosTranslator;
}

export function ActionCard({
  tool,
  title,
  badge,
  tone,
  status,
  city,
  cityName,
  t,
  children,
}: ActionContext & {
  readonly tool: string;
  readonly title?: string | undefined;
  readonly badge: string;
  readonly tone?: "ok" | "warn";
  readonly status?: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const heading = title ?? actionName(tool, t);
  const publishes = tool === "publish_city_notice" || tool === "publish_city_archive";
  return (
    <section className="dm-action-box" data-control="permission" data-committed={!!tone} data-status={status} aria-label={heading}>
      <div className="dm-action-head">
        <h3 className="dm-action-title">{heading}</h3>
        <span className="dm-badge" data-tone={tone} role={tone ? "status" : undefined}>
          {badge}
        </span>
      </div>
      {publishes && city ? (
        <dl className="dm-review-fields">
          <div>
            <dt>{t("Destination")}</dt>
            <dd dir="auto" title={city}>
              {cityName || city}
            </dd>
          </div>
        </dl>
      ) : null}
      {children}
    </section>
  );
}

type Permission = Extract<DemosHomeTurn, { kind: "permission_card" }>;

function actionStatus(status: Permission["status"], t: DemosTranslator): { badge: string; tone: "ok" | "warn" } {
  switch (status) {
    case "published":
      return { badge: t("Published"), tone: "ok" };
    case "approved":
      return { badge: t("Approved"), tone: "ok" };
    case "saved":
      return { badge: t("Saved"), tone: "ok" };
    case "removed":
      return { badge: t("Removed"), tone: "ok" };
    case "denied":
      return { badge: t("Denied"), tone: "warn" };
    case "sign_failed":
      return { badge: t("Failed"), tone: "warn" };
    case "expired":
      return { badge: t("Not Confirmed"), tone: "warn" };
    default:
      return { badge: t("Not Confirmed"), tone: "warn" };
  }
}

export function ScopedApprovalActions({
  disabled,
  canApprove = true,
  roomId,
  onApprove,
  onDeny,
  t,
}: {
  readonly disabled: boolean;
  readonly canApprove?: boolean | undefined;
  readonly roomId?: string | undefined;
  readonly onApprove: (scope: ApprovalScope) => void;
  readonly onDeny: () => void;
  readonly t: DemosTranslator;
}): ReactNode {
  return (
    <div className="dm-acts" data-approval-actions="">
      <Button type="button" variant="primary" disabled={disabled || !canApprove} onClick={() => onApprove("once")}>
        {t("Approve")}
      </Button>
      <Button type="button" variant="secondary" disabled={disabled || !canApprove} onClick={() => onApprove("assistant")}>
        {t("Always for Assistant")}
      </Button>
      {roomId ? (
        <Button type="button" variant="secondary" disabled={disabled || !canApprove} onClick={() => onApprove("room")}>
          {t("Always in Room")}
        </Button>
      ) : null}
      <Button type="button" variant="ghost" disabled={disabled} onClick={onDeny}>
        {t("Deny")}
      </Button>
    </div>
  );
}

export function ActionReceipt({
  turn,
  city,
  cityName,
  revertingSkill,
  onRevertSkill,
  t,
}: ActionContext & {
  readonly turn: Permission;
  readonly revertingSkill?: boolean | undefined;
  readonly onRevertSkill?: (() => void | Promise<void>) | undefined;
}): ReactNode {
  const { status, record, tool, skillDiff } = turn;
  const ref = status === "published" && city && record?.key ? `${city}~${record.key}` : undefined;
  const notice = tool === "publish_city_notice" && record?.type === "notice/post";
  const archive = tool === "publish_city_archive" && record?.type === "arc/item";
  const fields = { ...(turn.title ? { title: turn.title } : {}), ...(turn.summary ? { text: turn.summary } : {}) };
  return (
    <ActionCard tool={tool ?? ""} status={status} city={city} cityName={cityName} t={t} {...actionStatus(status, t)}>
      {skillDiff ? (
        <SkillDiffPreview
          before={skillDiff.before}
          after={skillDiff.after}
          canRevert={skillDiff.canRestore !== false && Boolean(onRevertSkill)}
          busy={revertingSkill}
          onRevert={onRevertSkill}
          t={t}
        />
      ) : turn.title || turn.summary ? (
        <ReviewValue value={fields} t={t} />
      ) : null}
      {status === "expired" ? <p className="dm-muted">{t("No parked question or approval request was found.")}</p> : null}
      {ref && (notice || archive) ? (
        <div className="dm-acts">
          <ButtonLink href={notice ? `/bulletin?notice=${encodeURIComponent(ref)}` : recapSlidesHref(ref)}>
            {notice ? t("Open Notice") : t("Open Archive")}
          </ButtonLink>
        </div>
      ) : null}
    </ActionCard>
  );
}

export function fieldNameOf(key: string, t: DemosTranslator): string {
  switch (key) {
    case "start":
      return t("Start");
    case "end":
      return t("End");
    case "space":
      return t("Space");
    case "place":
      return t("Location");
    case "event":
      return t("Event Name");
    case "guests":
      return t("Guests");
    case "attendees":
      return t("People");
    case "cap":
      return t("Capacity");
    case "hosts":
      return t("Hosts");
    case "title":
      return t("Title");
    case "text":
      return t("Text");
    case "pinned":
      return t("Pinned");
    case "url":
      return t("Link");
    case "tags":
      return t("Tags");
    case "desc":
    case "description":
      return t("Description");
    case "about":
    case "summary":
      return t("Summary");
    case "schedule":
      return t("Schedule");
    case "timezone":
      return t("Time Zone");
    case "lang":
    case "language":
      return t("Language");
    case "subtitle":
      return t("Subtitle");
    case "handle":
      return t("Handle");
    case "code":
    case "command":
      return t("Command");
    case "name":
      return t("Name");
    case "steps":
      return t("Steps");
    case "room":
      return t("Room");
    case "hours":
      return t("Hours");
    case "prompt":
      return t("Instructions");
    case "enabled":
      return t("Enabled");
    case "kind":
    case "type":
      return t("Type");
    case "key":
      return t("Record");
    case "bio":
      return t("Bio");
    case "links":
      return t("Links");
    case "seat":
      return t("Seat");
    case "format":
      return t("Format");
    case "markdown":
      return t("Content");
    case "filename":
      return t("File Name");
    default:
      return readableName(key) || t("Field");
  }
}

export function ReviewValue({
  value,
  t,
  change,
  label,
  fieldKey,
}: {
  readonly value: unknown;
  readonly t: DemosTranslator;
  readonly label?: string;
  readonly fieldKey?: string;
  readonly change?: ((next: unknown) => void) | undefined;
}): ReactNode {
  if (Array.isArray(value))
    return value.length ? (
      <ol className="dm-review-list">
        {Object.entries(value).map(([slot, item]) => (
          <li key={slot}>
            <ReviewValue
              value={item}
              label={`${label ?? ""} ${Number(slot) + 1}`}
              t={t}
              change={change ? (next) => change(value.map((entry, i) => (i === Number(slot) ? next : entry))) : undefined}
            />
          </li>
        ))}
      </ol>
    ) : (
      "—"
    );
  if (isPlainRecord(value)) {
    const visibleEntries = Object.entries(value).filter(([field]) => !INTERNAL_REVIEW_KEYS.has(field));
    return visibleEntries.length ? (
      <dl className="dm-review-fields">
        {visibleEntries.map(([field, data]) => (
          <div key={field}>
            <dt>{fieldNameOf(field, t)}</dt>
            <dd dir="auto">
              <ReviewValue
                value={data}
                fieldKey={field}
                t={t}
                change={change ? (next) => change({ ...value, [field]: next }) : undefined}
              />
            </dd>
          </div>
        ))}
      </dl>
    ) : (
      "—"
    );
  }
  if (change) {
    if (typeof value === "boolean")
      return <GeneratedField field={{ type: "boolean", label: label ?? "" }} value={value} onChange={(next) => change(next === true)} />;
    const numeric = typeof value === "number";
    return (
      <GeneratedField
        field={{ type: numeric ? "number" : "text", label: label ?? "" }}
        value={String(value ?? "")}
        onChange={(next) => change(numeric ? Number(next) : String(next))}
      />
    );
  }
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  if ((fieldKey === "lang" || fieldKey === "language") && typeof value === "string" && value.trim()) {
    return formatLanguageTag(value);
  }
  return String(value ?? "") || "—";
}
