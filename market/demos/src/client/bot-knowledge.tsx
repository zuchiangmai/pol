import { useState } from "react";
import type { LearningView, WritingRule } from "../learning-types.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./bot-knowledge.css";

export function BotKnowledge({
  view,
  change,
  busy,
  t,
}: {
  readonly view: LearningView;
  readonly change: DemosFace["learning"];
  readonly busy: boolean;
  readonly t: DemosTranslator;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const names: Record<WritingRule, string> = {
    question: t("Open with a question."),
    idea: t("Open with the main idea."),
    example: t("Open with a speaker example."),
    headings: t("Use headings."),
    "short-paragraphs": t("Use short paragraphs."),
    quotes: t("Use quotations."),
  };
  const rules = [...new Set([...view.rules, ...view.disabled])];
  const sources = view.sources.filter((source) => source.available && source.included && source.title !== source.job);
  const project = view.projects.find((item) => item.id === view.current);
  const toggle = async (rule: WritingRule) => {
    if (!change || busy || saving) return;
    setSaving(true);
    setError("");
    try {
      const reply = await change({
        type: view.disabled.includes(rule) ? "restore" : "disable",
        rule,
        bot: view.bot,
        revision: view.revision,
      });
      if (!reply.ok || !reply.data.saved) setError(t("Settings changed. Check them and try again."));
    } catch {
      setError(t("Couldn’t save changes. Try again."));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="dm-bot-knowledge" aria-label={t("Knowledge")}>
      {project && <strong dir="auto">{project.title}</strong>}
      {!rules.length && !sources.length ? <p>{t("No knowledge yet.")}</p> : null}
      {rules.map((rule) => (
        <label key={rule}>
          <span>{names[rule]}</span>
          <input
            type="checkbox"
            checked={!view.disabled.includes(rule)}
            disabled={busy || saving || !change}
            onChange={() => void toggle(rule)}
          />
        </label>
      ))}
      {error ? <p role="alert">{error}</p> : null}
      {sources.map((source) => (
        <div key={source.job}>
          <span dir="auto">{source.title}</span>
        </div>
      ))}
    </section>
  );
}
