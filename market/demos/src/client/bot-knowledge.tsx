import type { LearningView } from "../learning-types.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./bot-knowledge.css";

export function BotKnowledge({
  view,
  t,
}: {
  readonly view: LearningView;
  readonly change?: DemosFace["learning"];
  readonly busy?: boolean;
  readonly t: DemosTranslator;
}) {
  const project = view.projects.find((item) => item.id === view.current);
  return (
    <section className="dm-bot-knowledge" aria-label={t("Knowledge")}>
      {project ? (
        <>
          <strong dir="auto">{project.title}</strong>
          {project.brief ? <p dir="auto">{project.brief}</p> : null}
        </>
      ) : (
        <p>{t("No knowledge yet.")}</p>
      )}
    </section>
  );
}
