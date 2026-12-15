import type { ReactNode } from "react";
import { isPlainRecord } from "../model.ts";
import type { DemosTranslator } from "./shared.ts";

function readableName(key: string): string {
  const name = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./-]+/g, " ")
    .trim();
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function actionName(tool: string, t: DemosTranslator): string {
  switch (tool) {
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

export function fieldNameOf(key: string, t: DemosTranslator): string {
  switch (key) {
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
    case "language":
      return t("Language");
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
    default:
      return readableName(key) || t("Field");
  }
}

export function ReviewValue({
  value,
  t,
  change,
  label,
}: {
  readonly value: unknown;
  readonly t: DemosTranslator;
  readonly label?: string;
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
  if (isPlainRecord(value))
    return Object.keys(value).length ? (
      <dl className="dm-review-fields">
        {Object.entries(value).map(([field, data]) => (
          <div key={field}>
            <dt>{fieldNameOf(field, t)}</dt>
            <dd dir="auto">
              <ReviewValue
                value={data}
                label={fieldNameOf(field, t)}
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
  if (change) {
    if (typeof value === "boolean")
      return <input type="checkbox" aria-label={label} checked={value} onChange={(e) => change(e.target.checked)} />;
    const numeric = typeof value === "number";
    return (
      <input
        className="dm-input"
        type={numeric ? "number" : "text"}
        aria-label={label}
        value={String(value ?? "")}
        onChange={(e) => change(numeric ? Number(e.target.value) : e.target.value)}
      />
    );
  }
  if (typeof value === "boolean") return value ? t("Yes") : t("No");
  return String(value ?? "") || "—";
}
