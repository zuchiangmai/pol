import type { CommandInteraction, InteractionField, InteractionSection } from "@pol/app-kit";
import { GeneratedField } from "@pol/ui-kit/generative";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useRef } from "react";
import type { SignupPreview } from "../interaction-loop.ts";
import type { DemosTranslator } from "./shared.ts";

export function audienceLabel(value: unknown, t: DemosTranslator) {
  if (value === "public") return t("Public");
  if (value === "link") return t("Anyone with the link");
  if (value === "polis") return t("Residents only");
  return "";
}

export function signupText(s: SignupPreview, t: DemosTranslator) {
  switch (s.state) {
    case "going":
      return t("Already registered");
    case "pending":
      return t("Awaiting Approval");
    case "full":
      return t("Event full");
    case "ended":
      return t("Event ended");
    case "cancelled":
      return t("Event cancelled");
    case "open":
      return [
        audienceLabel(s.scope, t),
        s.approval ? t("Approval required") : t("Instant signup"),
        s.remaining !== undefined ? t("{n} spots left", { n: s.remaining }) : t("No signup limit"),
      ]
        .filter(Boolean)
        .join(" · ");
  }
}

export function SignupLimit({
  value,
  max,
  fieldLabel,
  update,
  t,
}: {
  value: unknown;
  max: number;
  fieldLabel?: string | undefined;
  update: (n: number | undefined | "") => void;
  t: DemosTranslator;
}) {
  const previous = useRef<number | undefined>(undefined);
  const enabled = value !== undefined;
  const label = t("Limit signups");
  return (
    <div className="dm-limit">
      <div className="dm-rule-toggle">
        {label}
        <Switch
          aria-label={label}
          checked={enabled}
          onCheckedChange={(next) => {
            if (!next && typeof value === "number") previous.current = value;
            update(next ? (previous.current ?? "") : undefined);
          }}
        />
      </div>
      {enabled && (
        <GeneratedField
          className="dm-schema-field"
          field={{ type: "stepper", label: fieldLabel ?? t("Signup limit"), required: true, min: 1, max }}
          value={typeof value === "number" ? value : String(value)}
          invalid={value !== "" && (!Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > max)}
          onChange={(v) => update(v === "" ? "" : Number(v))}
        />
      )}
    </div>
  );
}

type SectionField = { key: string; rule: InteractionField | undefined; valid: boolean; label?: string | undefined };

function summarizeField(field: SectionField, values: Record<string, unknown>, t: DemosTranslator): string {
  const { key, rule } = field;
  if (!rule) return "";
  const val = values[key];
  if (rule.control === "textarea") return typeof val === "string" ? val.trim() : "";
  if (rule.control === "text") {
    if (typeof val !== "string" || !val.trim()) return "";
    return rule.label ? t(rule.label) : (field.label ?? key);
  }
  if (rule.control === "tags" || rule.control === "agenda" || rule.control === "people") {
    const count = Array.isArray(val) ? val.length : 0;
    return count > 0 && rule.summaryCount ? t(rule.summaryCount, { n: count }) : "";
  }
  if (rule.control === "stepper") {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      const tpl = rule.summaryCount ?? (rule.purpose === "limit" ? "Limit {n}" : "{n} planned");
      return t(tpl, { n: val });
    }
    const empty = rule.summaryEmpty ?? (rule.purpose === "limit" ? "No signup limit" : undefined);
    return empty ? t(empty) : "";
  }
  if (rule.control === "boolean") {
    if (val === true) return t(rule.summaryTrue ?? rule.label ?? field.label ?? key);
    return rule.summaryFalse ? t(rule.summaryFalse) : "";
  }
  if (rule.control === "slots") {
    if (typeof val !== "string" || !val || val === (rule.summaryOmitChoice ?? "off")) return "";
    const choiceText = rule.choiceLabels?.[val];
    return choiceText ? t(choiceText) : audienceLabel(val, t) || val;
  }
  return "";
}

export function ActionSections<T extends SectionField>({
  fields,
  sections,
  render,
  values,
  t,
  publish,
}: {
  fields: readonly T[];
  sections?: CommandInteraction["sections"];
  render: (f: T) => ReactNode;
  values: Record<string, unknown>;
  t: DemosTranslator;
  publish: boolean;
}) {
  if (!publish) return <>{fields.map(render)}</>;
  const isFooter = (f: T) => f.rule?.placement === "footer" || (!sections && f.key === "scope" && f.rule?.control === "slots");
  const topEntries = fields.filter((f) => !f.rule?.section && !isFooter(f));
  const footerEntries = fields.filter((f) => !f.rule?.section && isFooter(f));
  const resolvedSections: readonly InteractionSection[] =
    sections ??
    [...new Set(fields.map((f) => f.rule?.section).filter((id): id is string => typeof id === "string"))].map((id) => ({
      id,
      title: id.charAt(0).toUpperCase() + id.slice(1),
    }));
  return (
    <>
      {topEntries.map(render)}
      <div className="dm-form-sections">
        {resolvedSections.map((sec) => {
          const members = fields.filter((f) => f.rule?.section === sec.id);
          if (!members.length) return null;
          const orderedForSummary = sec.summaryFields
            ? [
                ...sec.summaryFields.flatMap((key) => members.filter((m) => m.key === key)),
                ...members.filter((m) => !sec.summaryFields?.includes(m.key)),
              ]
            : members;
          const summary =
            orderedForSummary
              .map((m) => summarizeField(m, values, t))
              .filter(Boolean)
              .join(" · ") || (sec.emptySummary ? t(sec.emptySummary) : "");
          return (
            <details
              key={sec.id}
              data-section={sec.id}
              ref={(node) => {
                if (node && members.some((f) => !f.valid)) node.open = true;
              }}
            >
              <summary>
                <span>{t(sec.title)}</span>
                <span dir="auto">{summary}</span>
              </summary>
              <div className="dm-section-fields">{members.map(render)}</div>
            </details>
          );
        })}
      </div>
      {footerEntries.map(render)}
    </>
  );
}
