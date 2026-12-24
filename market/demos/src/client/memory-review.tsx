import { ARTICLE_OPENINGS, type DemosMemoryKind, MEMORY_KINDS } from "../model.ts";
import type { DemosTranslator } from "./shared.ts";

function memoryKindLabel(kind: DemosMemoryKind, t: DemosTranslator): string {
  switch (kind) {
    case "general":
      return t("General");
    case "profile":
      return t("Personal preference");
    case "project":
      return t("Project");
    case "article":
      return t("Article opening");
  }
}

function openingLabel(opening: string, t: DemosTranslator): string {
  switch (opening) {
    case "Open with a speaker example.":
      return t("Open with a speaker example.");
    case "Open with a question.":
      return t("Open with a question.");
    case "Open with the main idea.":
      return t("Open with the main idea.");
    default:
      return opening;
  }
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function memoryReview(input: Record<string, unknown> | undefined, t: DemosTranslator) {
  if (!input) return;
  const kind = MEMORY_KINDS.find((value) => value === input.kind);
  const { action, text, topic, previous, id, version, shared } = input;
  if (shared !== undefined && typeof shared !== "boolean") return;
  if (!kind || (action !== "save" && action !== "forget") || !nonempty(id) || !nonempty(version) || !nonempty(topic)) return;
  const valid = (value: unknown): value is string =>
    nonempty(value) && (kind !== "article" || ARTICLE_OPENINGS.some((opening) => opening === value));
  if (!valid(text) || (previous !== undefined && (action === "forget" || !valid(previous)))) return;
  const remove = action === "forget";
  const display = (value: string) => (kind === "article" ? openingLabel(value, t) : value);
  const changed = previous !== undefined && previous !== text;
  const kindBadge = memoryKindLabel(kind, t);
  return {
    remove,
    title: remove ? t("Remove Memory") : previous ? t("Update Memory") : t("Save Memory"),
    badge: shared === true ? `${t("Shared")} · ${kindBadge}` : kindBadge,
    content: (
      <dl className="dm-review-fields">
        {kind !== "article" && topic !== "General" ? (
          <div>
            <dt>{t("Topic")}</dt>
            <dd dir="auto">{topic}</dd>
          </div>
        ) : null}
        {changed ? (
          <div>
            <dt>{t("Current")}</dt>
            <dd dir="auto">{display(previous)}</dd>
          </div>
        ) : null}
        <div>
          <dt>{changed ? t("Proposed") : t("Memory")}</dt>
          <dd dir="auto">{display(text)}</dd>
        </div>
      </dl>
    ),
  };
}
