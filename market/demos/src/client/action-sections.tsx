import type { InteractionField } from "@pol/app-kit";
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

export function checkinLabel(mode: unknown, t: DemosTranslator) {
  return mode === "host" ? t("Host check-in") : mode === "self" ? t("Self check-in") : t("No check-in");
}
export function SignupLimit({
  value,
  max,
  update,
  t,
}: {
  value: unknown;
  max: number;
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
          field={{ type: "stepper", label: t("Signup limit"), required: true, min: 1, max }}
          value={typeof value === "number" ? value : String(value)}
          invalid={value !== "" && (!Number.isSafeInteger(Number(value)) || Number(value) < 1 || Number(value) > max)}
          onChange={(v) => update(v === "" ? "" : Number(v))}
        />
      )}
    </div>
  );
}
type Field = { key: string; rule: InteractionField | undefined; valid: boolean };
export function ActionSections<T extends Field>({
  fields,
  render,
  values,
  t,
  publish,
}: {
  fields: readonly T[];
  render: (f: T) => ReactNode;
  values: Record<string, unknown>;
  t: DemosTranslator;
  publish: boolean;
}) {
  if (!publish) return <>{fields.map(render)}</>;
  const entries = fields.filter((f) => !f.rule?.section && f.key !== "scope");
  const host = Array.isArray(values.hosts) ? values.hosts.length : 0;
  const tags = Array.isArray(values.tags) ? values.tags.length : 0;
  const agenda = Array.isArray(values.agenda) ? values.agenda.length : 0;
  const groups = [
    [
      "details",
      t("Event Details"),
      [
        typeof values.about === "string" ? values.about.trim() : "",
        values.link ? t("Meeting link") : "",
        tags ? t("{n} tags", { n: tags }) : "",
        agenda ? t("{n} sessions", { n: agenda }) : "",
        host ? t("{n} hosts", { n: host }) : "",
      ]
        .filter(Boolean)
        .join(" · ") || t("Description, agenda, hosts"),
    ],
    [
      "registration",
      t("Sign-up rules"),
      [
        values.plan ? t("{n} planned", { n: values.plan }) : "",
        values.cap ? t("Limit {n}", { n: values.cap }) : t("No signup limit"),
        values.approve ? t("Approval required") : t("Instant signup"),
      ]
        .filter(Boolean)
        .join(" · "),
    ],
    [
      "features",
      t("Check-in and interaction"),
      [
        values.checkin === "host" || values.checkin === "self" ? checkinLabel(values.checkin, t) : "",
        values.live ? t("Live interaction") : "",
      ]
        .filter(Boolean)
        .join(" · ") || t("Off"),
    ],
  ] as const;
  return (
    <>
      {entries.map(render)}
      <div className="dm-form-sections">
        {groups.map(([group, title, summary]) => {
          const members = fields.filter((f) => f.rule?.section === group);
          if (!members.length) return null;
          return (
            <details
              key={group}
              data-section={group}
              ref={(node) => {
                if (node && members.some((f) => !f.valid)) node.open = true;
              }}
            >
              <summary>
                <span>{title}</span>
                <span dir="auto">{summary}</span>
              </summary>
              <div className="dm-section-fields">{members.map(render)}</div>
            </details>
          );
        })}
      </div>
      {fields.filter((f) => f.key === "scope").map(render)}
    </>
  );
}
